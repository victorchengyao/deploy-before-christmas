import type { Socket } from 'socket.io-client'

/**
 * Keeps an eye on a connection that may die without saying so.
 *
 * When venue Wi-Fi drops a phone, the socket still looks open and simply
 * stops delivering. Left to itself the transport needs about twenty seconds
 * to notice, which is longer than a whole vote. So a small heartbeat goes
 * out every couple of seconds; the server answers each one, and if one stays
 * unanswered for `deadMs` with nothing else heard either, the connection is
 * torn down and opened again.
 *
 * The same heartbeat tells the server whether the page is in the foreground.
 */

export interface LinkOptions {
  /** How often a heartbeat goes out. */
  beatMs?: number
  /** Silence for this long after a heartbeat means the connection is dead. */
  deadMs?: number
  /** Whether the page is in the foreground right now. */
  visible: () => boolean
  /** Called with the server's clock each time a heartbeat is answered. */
  onServerTime?: (serverNow: number) => void
  now?: () => number
}

export interface Link {
  /** Sends a heartbeat now and judges the previous one. Also runs by itself every `beatMs`. */
  beat(): void
  stop(): void
}

export function watchLink(socket: Socket, opts: LinkOptions): Link {
  const beatMs = opts.beatMs ?? 2000
  const deadMs = opts.deadMs ?? 5000
  const now = opts.now ?? Date.now

  /** When the oldest heartbeat still waiting for any sign of life was sent. */
  let waitingSince: number | null = null
  let lastBeat = now()

  const heard = (): void => {
    waitingSince = null
  }
  socket.onAny(heard)
  socket.on('connect', heard)

  function beat(): void {
    const t = now()
    const gap = t - lastBeat
    lastBeat = t
    if (!socket.connected) {
      waitingSince = null
      return
    }
    // Timers stop while a phone sleeps or the page sits in the background.
    // An answer may be waiting unread, so the measurement starts over.
    if (gap > beatMs * 2) waitingSince = null

    if (waitingSince !== null && t - waitingSince >= deadMs) {
      waitingSince = null
      socket.disconnect()
      socket.connect()
      return
    }
    if (waitingSince === null) waitingSince = t
    socket.emit('hb', { v: opts.visible() }, (serverNow: unknown) => {
      heard()
      if (typeof serverNow === 'number') opts.onServerTime?.(serverNow)
    })
  }

  const timer = setInterval(beat, beatMs)
  return {
    beat,
    stop() {
      clearInterval(timer)
      socket.offAny(heard)
      socket.off('connect', heard)
    },
  }
}
