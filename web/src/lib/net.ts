import { io, type Socket } from 'socket.io-client'

/**
 * Opens the realtime channel to the server this page came from.
 *
 * Socket.IO starts on plain HTTP long-polling, which works everywhere, and
 * upgrades to WebSocket when the network allows it. If the upgrade fails the
 * connection simply stays on polling.
 */
export function openSocket(auth: () => Record<string, unknown>): Socket {
  return io({
    auth: (cb) => cb(auth()),
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000,
    randomizationFactor: 0.5,
    timeout: 8000,
  })
}

/**
 * Estimate of (server clock − this device's clock).
 *
 * Each message carries the server time it was sent at. On arrival that stamp
 * is already old by the network delay, so every sample is an underestimate
 * and the largest one seen is the best.
 */
let offset = Number.NEGATIVE_INFINITY

export function syncClock(serverTime: number): void {
  offset = Math.max(offset, serverTime - Date.now())
}

export function serverNow(): number {
  return Date.now() + (Number.isFinite(offset) ? offset : 0)
}
