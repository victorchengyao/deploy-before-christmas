import type { PhoneState, Team, Welcome } from '../../../shared/protocol.ts'
import { deviceId, storedTeam, storeTeam } from '../lib/device.ts'
import { watchLink } from '../lib/link.ts'
import { openSocket, syncClock } from '../lib/net.ts'
import { createStore } from '../lib/store.ts'
import { keepAwake } from '../lib/wake.ts'

/**
 * The phone's link to the show. The server decides what is on screen;
 * this module only relays its state and reports what the thumb did.
 */

export interface PhoneModel {
  connected: boolean
  welcome: Welcome | null
  state: PhoneState | null
}

export const store = createStore<PhoneModel>({ connected: false, welcome: null, state: null })

const socket = openSocket(() => ({ role: 'phone', deviceId: deviceId(), team: storedTeam() }))

socket.on('connect', () => store.set({ connected: true }))
socket.on('disconnect', (reason) => {
  store.set({ connected: false })
  // After being dropped by the server the client does not come back by itself.
  if (reason === 'io server disconnect') setTimeout(() => socket.connect(), 1000 + Math.random() * 2000)
})

socket.on('welcome', (welcome: Welcome) => {
  batchMs = welcome.tapBatchMs
  store.set({ welcome })
})

socket.on('state', (state: PhoneState) => {
  syncClock(state.now)
  if (state.you.team) storeTeam(state.you.team)
  store.set({ state })
})

// ───────────────────────── presence ─────────────────────────

/** Heartbeats: they tell the server who is watching, and catch a connection that died without saying so. */
const link = watchLink(socket, { visible: () => !document.hidden, onServerTime: syncClock })

/** Called when the page returns to the foreground: phones often come back with a dead connection. */
function checkLink(): void {
  if (!socket.connected) {
    socket.connect()
    return
  }
  link.beat()
  socket.timeout(2500).emit('time', (err: Error | null) => {
    if (!err) return
    socket.disconnect()
    socket.connect()
  })
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) link.beat()
  else checkLink()
})
window.addEventListener('pageshow', (e) => {
  if (e.persisted) checkLink()
})
window.addEventListener('online', checkLink)

/** "websocket" or "polling", for the diagnostics line. */
export function transportName(): string {
  return socket.connected ? socket.io.engine.transport.name : 'offline'
}

// The first real tap is the browser's permission to keep the screen on.
for (const type of ['pointerup', 'click'] as const) {
  document.addEventListener(type, keepAwake, { passive: true })
}

// ───────────────────────── actions ─────────────────────────

export function chooseTeam(team: Team): void {
  storeTeam(team)
  const state = store.get().state
  // Shown at once; the server's answer follows and has the last word.
  if (state && (state.you.team === null || state.cue.phase === 'lobby')) {
    store.set({ state: { ...state, you: { ...state.you, team } } })
  }
  socket.emit('join', { team })
}

let queued = 0
let batchMs = 250

/** Counts a tap. Taps are reported in small batches, not one message each. */
export function tap(): void {
  queued++
}

function sendTaps(): void {
  if (queued > 0) {
    // Taps made while offline are dropped rather than replayed in a burst later.
    if (socket.connected) socket.emit('tap', { n: queued })
    queued = 0
  }
  setTimeout(sendTaps, batchMs)
}
sendTaps()

export function vote(round: number, choice: number, done: (accepted: boolean) => void): void {
  if (!socket.connected) {
    done(false)
    return
  }
  socket.timeout(4000).emit('vote', { round, choice }, (err: Error | null, accepted?: boolean) => {
    done(!err && accepted === true)
  })
}

export function throwBug(): void {
  // Never queued: a throw that arrives seconds late would hit a different bug.
  if (socket.connected) socket.emit('throw')
}

export function buzz(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    // Not supported (every iPhone). The screen does the shouting instead.
  }
}
