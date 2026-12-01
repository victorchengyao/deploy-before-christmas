import { useEffect, useRef, useState } from 'preact/hooks'
import type { Socket } from 'socket.io-client'
import {
  OPTION_LETTERS,
  type AdminCmd,
  type CmdResult,
  type Cue,
  type ScreenState,
  type Welcome,
} from '../../../shared/protocol.ts'
import { openSocket, serverNow, syncClock } from '../lib/net.ts'
import { createStore, mount, useTicker } from '../lib/store.ts'
import '../lib/theme.css'
import './admin.css'

const KEY = 'dbc.admin'

interface AdminModel {
  /** Passphrase in use, or null while the login form is showing. */
  passphrase: string | null
  denied: boolean
  connected: boolean
  welcome: Welcome | null
  live: ScreenState | null
  notice: string | null
}

const store = createStore<AdminModel>({
  passphrase: null,
  denied: false,
  connected: false,
  welcome: null,
  live: null,
  notice: null,
})

let socket: Socket | null = null
let noticeTimer: ReturnType<typeof setTimeout> | undefined

function notify(text: string): void {
  clearTimeout(noticeTimer)
  store.set({ notice: text })
  noticeTimer = setTimeout(() => store.set({ notice: null }), 3500)
}

function remember(key: string | null): void {
  try {
    if (key === null) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, key)
  } catch {
    // The passphrase simply has to be typed again after a reload.
  }
}

function connect(key: string): void {
  socket?.close()
  store.set({ passphrase: key, denied: false })
  const s = openSocket(() => ({ role: 'admin', key }))
  socket = s
  s.on('connect', () => {
    remember(key)
    store.set({ connected: true })
  })
  s.on('disconnect', () => store.set({ connected: false }))
  s.on('connect_error', (err: Error) => {
    if (err.message !== 'unauthorized') return // network trouble: the socket keeps retrying by itself
    s.close()
    remember(null)
    store.set({ passphrase: null, denied: true, connected: false })
  })
  s.on('welcome', (welcome: Welcome) => store.set({ welcome }))
  s.on('live', (live: ScreenState) => {
    syncClock(live.now)
    store.set({ live })
  })
}

function send(cmd: AdminCmd): void {
  if (!socket?.connected) {
    notify('Not connected. Command not sent.')
    return
  }
  socket.timeout(3000).emit('cmd', cmd, (err: Error | null, res?: CmdResult) => {
    if (err) notify('No answer from the server.')
    else if (!res?.ok) notify(res?.error ?? 'Command rejected.')
  })
}

let lastNext = 0

/** Advances one cue. Bounces within 400 ms are ignored, and the server ignores a press aimed at an old cue. */
function next(): void {
  const live = store.get().live
  if (!live) return
  const now = Date.now()
  if (now - lastNext < 400) return
  lastNext = now
  send({ type: 'next', from: live.cueIndex })
}

// Space is Next, wherever the focus is, except while typing in a field.
function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
}
window.addEventListener(
  'keydown',
  (e) => {
    if (e.code !== 'Space' || isTyping(e.target)) return
    e.preventDefault()
    if (!e.repeat && store.get().live) next()
  },
  true,
)
window.addEventListener(
  'keyup',
  (e) => {
    // Stops Space from also "clicking" whichever button happens to have focus.
    if (e.code === 'Space' && !isTyping(e.target)) e.preventDefault()
  },
  true,
)

// ───────────────────────── login ─────────────────────────

function Login({ denied }: { denied: boolean }) {
  const [value, setValue] = useState('')
  return (
    <form
      class="login"
      onSubmit={(e) => {
        e.preventDefault()
        if (value) connect(value)
      }}
    >
      <h1>Operator</h1>
      <label for="key">Passphrase</label>
      <input
        id="key"
        type="password"
        autocomplete="current-password"
        autofocus
        value={value}
        onInput={(e) => setValue((e.target as HTMLInputElement).value)}
      />
      {denied && <p class="bad">Wrong passphrase.</p>}
      <button type="submit" class="primary">
        Open controls
      </button>
    </form>
  )
}

// ───────────────────────── dashboard ─────────────────────────

function Remaining({ live }: { live: ScreenState }) {
  useTicker(5)
  if (live.endsAt === undefined) return null
  const now = serverNow()
  if (live.startsAt !== undefined && now < live.startsAt) {
    return <span class="timer mono">starts in {Math.ceil((live.startsAt - now) / 1000)}s</span>
  }
  return <span class="timer mono">{Math.max(0, Math.ceil((live.endsAt - now) / 1000))}s left</span>
}

function Details({ live, welcome }: { live: ScreenState; welcome: Welcome }) {
  const { cue } = live
  if (cue.phase === 'warmup') {
    return <p class="detail mono">{live.warmTaps.toLocaleString('en-US')} taps received</p>
  }
  if (cue.phase === 'vote') {
    const round = cue.round!
    const votes = live.votes[round]!
    const bug = welcome.bugs[round]!
    return (
      <div class="detail">
        <p class="mono err">{bug.error}</p>
        <div class="tally">
          {bug.options.map((text, i) => (
            <div key={i} class={`tally-row ${votes.winner === i ? 'winner' : ''}`}>
              <b class="mono">{OPTION_LETTERS[i]}</b>
              <span>{text}</span>
              <b class="mono">{votes.counts[i]}</b>
              <button onClick={() => send({ type: 'winner', round, choice: i })}>Force {OPTION_LETTERS[i]}</button>
            </div>
          ))}
        </div>
        <p class="small">
          {votes.winner === null
            ? 'Winner is decided when voting closes.'
            : `Winner: ${OPTION_LETTERS[votes.winner]}${cue.sub === 'open' ? ' (forced, shown at the reveal)' : ''}`}
        </p>
      </div>
    )
  }
  if (cue.phase === 'potato') {
    const p = live.potato
    return (
      <div class="detail">
        <p class="mono">
          {p ? `${p.hops.length} bug${p.hops.length === 1 ? '' : 's'} · ${p.passes} passes` : 'no round data'}
          {p && !p.running ? ` · ${p.caught} caught` : ''}
        </p>
        {cue.sub === 'run' && (
          <button class="warn" onClick={() => send({ type: 'endPotato' })}>
            End the bug hunt now
          </button>
        )}
      </div>
    )
  }
  if (cue.id === 'lights:charge') {
    const c = live.charge
    return (
      <div class="detail">
        <div class="meter">
          <i style={{ width: `${c.pct * 100}%` }} />
        </div>
        <p class="mono">
          {Math.floor(c.pct * 100)}% · red {c.red} · green {c.green} · target {c.target}
        </p>
        <div class="row">
          <button onClick={() => send({ type: 'chargeAdd', pct: 10 })}>Add 10%</button>
          <button class="warn" onClick={() => send({ type: 'chargeFill' })}>
            Fill to 100% and deploy
          </button>
        </div>
      </div>
    )
  }
  return null
}

function ResetButton() {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const timer = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(timer)
  }, [armed])
  return armed ? (
    <button
      class="danger armed"
      onClick={() => {
        setArmed(false)
        send({ type: 'reset' })
      }}
    >
      Really wipe everything? Click again
    </button>
  ) : (
    <button class="danger" onClick={() => setArmed(true)}>
      Reset everything
    </button>
  )
}

function CueList({ cues, index }: { cues: Cue[]; index: number }) {
  const current = useRef<HTMLLIElement>(null)
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <ol class="cues">
      {cues.map((cue, i) => (
        <li
          key={cue.id}
          ref={i === index ? current : undefined}
          class={i === index ? 'now' : i < index ? 'past' : ''}
          onDblClick={() => send({ type: 'goto', index: i })}
          title="Double-click to jump here"
        >
          <span class="num mono">{i + 1}</span>
          <span class="label">{cue.label}</span>
        </li>
      ))}
    </ol>
  )
}

function Dashboard({ live, welcome, connected }: { live: ScreenState; welcome: Welcome; connected: boolean }) {
  const cues = welcome.cues ?? []
  const cue = cues[live.cueIndex]
  const upNext = cues[live.cueIndex + 1]
  const real = live.online - live.bots

  return (
    <div class="dash">
      <header class={`top ${connected ? '' : 'offline'}`}>
        <span class="link mono">{connected ? '● LIVE' : '● DISCONNECTED: commands will not reach the show'}</span>
        <span class="stat">
          Online <b class="mono">{live.online}</b>
          <small>
            {' '}
            ({real} real · {live.bots} virtual · {live.active} active)
          </small>
        </span>
        <span class="stat red">
          Red <b class="mono">{live.teams.red}</b>
        </span>
        <span class="stat green">
          Green <b class="mono">{live.teams.green}</b>
        </span>
      </header>

      <aside class="left">
        <CueList cues={cues} index={live.cueIndex} />
        <p class="small">Double-click a cue to jump straight to it.</p>
      </aside>

      <section class="right">
        <div class="now-card">
          <div class="now-head">
            <span class="small mono">
              NOW · {live.cueIndex + 1}/{cues.length}
            </span>
            <Remaining live={live} />
          </div>
          <h2>{cue?.label ?? live.cue.id}</h2>
          {cue?.hint && <p class="hint">{cue.hint}</p>}
          <Details live={live} welcome={welcome} />
        </div>

        <button class="next" disabled={!upNext} onClick={next}>
          <span class="next-word">NEXT</span>
          <span class="next-to">{upNext ? upNext.label : 'End of show'}</span>
          <kbd>Space</kbd>
        </button>
        {upNext?.hint && <p class="hint next-hint">Then: {upNext.hint}</p>}

        <div class="row">
          <button disabled={live.cueIndex === 0} onClick={() => send({ type: 'back', from: live.cueIndex })}>
            ◂ Back one cue
          </button>
          <button disabled={!upNext} onClick={() => send({ type: 'skip', from: live.cueIndex })}>
            Skip this segment ▸▸
          </button>
        </div>

        <fieldset class="tools">
          <legend>Rehearsal · virtual audience</legend>
          <div class="row">
            {[0, 20, 80, 150, 300].map((n) => (
              <button key={n} class={live.bots === n ? 'on' : ''} onClick={() => send({ type: 'bots', count: n })}>
                {n === 0 ? 'None' : n}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset class="tools">
          <legend>Danger</legend>
          <ResetButton />
          <p class="small">Back to the lobby, counters cleared, virtual audience removed. Do this before the real show.</p>
        </fieldset>
      </section>
    </div>
  )
}

function App({ passphrase, denied, connected, welcome, live, notice }: AdminModel) {
  return (
    <>
      {!passphrase ? (
        <Login denied={denied} />
      ) : !live || !welcome ? (
        <div class="boot mono">Connecting…</div>
      ) : (
        <Dashboard live={live} welcome={welcome} connected={connected} />
      )}
      {notice && <div class="notice">{notice}</div>}
    </>
  )
}

mount(store, App, document.getElementById('app')!)

try {
  const saved = localStorage.getItem(KEY)
  if (saved) connect(saved)
} catch {
  // No storage: the login form is shown.
}
