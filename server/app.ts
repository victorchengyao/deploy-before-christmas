import { createServer } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { Server, type Socket } from 'socket.io'
import { config as showConfig, type ShowConfig } from '../show.config.ts'
import type { AdminCmd, CmdResult, Role, Team, Welcome } from '../shared/protocol.ts'
import { BotCrowd } from './bots.ts'
import { Show, type ShowHooks } from './show.ts'
import { SnapshotFile } from './snapshot.ts'
import { StaticSite } from './static.ts'

/**
 * The whole server: pages, realtime channel, show engine and snapshots,
 * started on one port. `index.ts` is the command-line entry; tests start
 * the same thing on a free port.
 */

export interface Logger {
  info(msg: string): void
  warn(msg: string): void
  error(msg: string, err?: unknown): void
}

export interface ServerOptions {
  /** 0 picks any free port. */
  port: number
  /** Where the state snapshot lives. */
  dataDir: string
  /** The built front end. May be missing during development. */
  webDir: string
  adminPassword: string
  /** Address for the QR code; null means "whatever the big screen was opened at". */
  publicUrl?: string | null
  config?: ShowConfig
  log?: Logger
}

export interface RunningServer {
  readonly port: number
  /** How many front-end files are being served; 0 means the site has not been built. */
  readonly pages: number
  /** Stops everything. Pass `save: false` to skip the final snapshot, as a crash would. */
  close(opts?: { save?: boolean }): Promise<void>
}

const consoleLog: Logger = {
  info: (msg) => console.log(msg),
  warn: (msg) => console.warn(msg),
  error: (msg, err) => (err === undefined ? console.error(msg) : console.error(msg, err)),
}

const TICK_MS = 100
/** Live numbers go to the big screen and admin page at most this often. */
const LIVE_MIN_GAP_MS = 100
/** ...and at least this often, because "who is still watching" changes with time alone. */
const LIVE_MAX_GAP_MS = 1000
const SNAPSHOT_GAP_MS = 1000

const DEVICE_ID = /^[A-Za-z0-9_-]{8,64}$/

function isTeam(value: unknown): value is Team {
  return value === 'red' || value === 'green'
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const config = opts.config ?? showConfig
  const log = opts.log ?? consoleLog
  const publicUrl = opts.publicUrl?.trim() || null

  // ───────────────────────── the show ─────────────────────────

  /** What changed since the last flush, so each change is sent once. */
  const pending = {
    phones: new Set<string>(),
    everyone: false,
    cueEntered: false,
    live: false,
    unsaved: false,
  }

  const hooks: ShowHooks = {
    phone: (id) => void pending.phones.add(id),
    everyone: (cueEntered) => {
      pending.everyone = true
      if (cueEntered) pending.cueEntered = true
    },
    dirty: () => {
      pending.live = true
      pending.unsaved = true
    },
  }

  const snapshots = new SnapshotFile(opts.dataDir)
  const saved = snapshots.load()
  const restored = saved ? Show.restore(config, hooks, saved) : null
  const show = restored ?? new Show(config, hooks)
  if (restored) {
    log.info(`[snapshot] resumed at cue ${show.cueIndex + 1}/${show.cues.length}: ${show.cue.label}`)
  } else if (saved) {
    log.warn('[snapshot] found a snapshot that does not fit the current config; starting fresh.')
  }

  const bots = new BotCrowd(show)

  // ───────────────────────── faults ─────────────────────────

  const lastLogged = new Map<string, number>()
  const unlogged = new Map<string, number>()

  /**
   * There is one show and no second take, so a bug in a handler must not
   * take the server down. It is logged (once a second per place at most),
   * every page is told where things really stand, and the show carries on.
   */
  function fault(where: string, err: unknown): void {
    const now = Date.now()
    if (now - (lastLogged.get(where) ?? 0) < 1000) {
      unlogged.set(where, (unlogged.get(where) ?? 0) + 1)
      return
    }
    const more = unlogged.get(where) ?? 0
    log.error(`[fault] ${where} failed` + (more ? ` (and ${more} more times since the last line)` : ''), err)
    lastLogged.set(where, now)
    unlogged.delete(where)
    // The engine may have stopped half-way through a change.
    pending.everyone = true
    pending.live = true
  }

  function safely<A extends unknown[]>(where: string, fn: (...args: A) => void): (...args: A) => void {
    return (...args) => {
      try {
        fn(...args)
      } catch (err) {
        fault(where, err)
      }
    }
  }

  // ───────────────────────── http ─────────────────────────

  const site = new StaticSite(opts.webDir)

  const http = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path === '/healthz') {
      const body = JSON.stringify({ ok: true, cue: show.cue.id, online: show.screenState(Date.now()).online })
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(body)
      return
    }
    if (site.serve(req, res)) return
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end(
      site.size === 0
        ? 'The front end has not been built. Run "pnpm build", or open the Vite dev server on port 5173.\n'
        : 'Not found\n',
    )
  })

  const connections = new Set<import('node:net').Socket>()
  http.on('connection', (conn) => {
    connections.add(conn)
    conn.on('close', () => connections.delete(conn))
  })

  // ───────────────────────── realtime ─────────────────────────

  const io = new Server(http, {
    serveClient: false,
    // Messages are tiny; compression would only cost CPU.
    perMessageDeflate: false,
    httpCompression: false,
    maxHttpBufferSize: 4096,
    pingInterval: 10_000,
    pingTimeout: 10_000,
  })

  interface PhoneConn {
    socket: Socket
    deviceId: string
  }
  const phones = new Map<string, PhoneConn>()

  function passwordMatches(given: unknown): boolean {
    const a = Buffer.from(String(given ?? ''))
    const b = Buffer.from(opts.adminPassword)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  io.use((socket, next) => {
    const auth = (socket.handshake.auth ?? {}) as Record<string, unknown>
    const role = auth.role as Role
    if (role === 'admin') {
      if (!passwordMatches(auth.key)) {
        // A short pause makes guessing the passphrase slow.
        setTimeout(() => next(new Error('unauthorized')), 400)
        return
      }
    } else if (role === 'phone') {
      const id = auth.deviceId
      if (typeof id !== 'string' || !DEVICE_ID.test(id) || id.startsWith('bot-')) {
        next(new Error('bad device id'))
        return
      }
    } else if (role !== 'screen') {
      next(new Error('bad role'))
      return
    }
    socket.data.role = role
    next()
  })

  function welcome(role: Role): Welcome {
    const msg: Welcome = {
      role,
      bugs: config.bugs,
      tapBatchMs: config.tap.batchMs,
      publicUrl,
    }
    if (role === 'admin') msg.cues = show.cues
    return msg
  }

  /** Drops events from a socket that sends far more than any real phone could. */
  function guardFlood(socket: Socket): void {
    let windowStart = 0
    let count = 0
    socket.use((_packet, next) => {
      const now = Date.now()
      if (now - windowStart >= 1000) {
        windowStart = now
        count = 0
      }
      count++
      if (count > 400) {
        socket.disconnect(true)
        return
      }
      if (count > 60) return // silently dropped
      next()
    })
  }

  io.on('connection', (socket) => {
    const role = socket.data.role as Role
    const auth = socket.handshake.auth as Record<string, unknown>
    guardFlood(socket)

    /** Registers a handler that cannot crash the server, and sends out whatever it changed. */
    // Payloads are untrusted, hence `any`: each handler checks what it was sent.
    const on = (event: string, handler: (...args: any[]) => void): void => {
      const guarded = safely(`"${event}" from a ${role}`, handler)
      socket.on(event, (...args: unknown[]) => {
        guarded(...args)
        flushSafely()
      })
    }

    if (role === 'phone') {
      const id = auth.deviceId as string
      if (!show.connect(id, Date.now(), { team: isTeam(auth.team) ? auth.team : null })) {
        socket.disconnect(true)
        return
      }
      phones.set(socket.id, { socket, deviceId: id })
      void socket.join('d:' + id)
      socket.emit('welcome', welcome('phone'))
      socket.emit('state', show.phoneState(id, Date.now()))

      on('join', (msg) => {
        if (isTeam(msg?.team)) show.join(id, msg.team, Date.now())
      })
      on('tap', (msg) => {
        show.tap(id, Number(msg?.n), Date.now())
      })
      on('vote', (msg, ack) => {
        const ok = show.vote(id, Number(msg?.round), Number(msg?.choice), Date.now())
        if (typeof ack === 'function') ack(ok)
      })
      on('throw', () => {
        show.throwBug(id, Date.now())
      })
      // Answered, so a phone can tell a live connection from one that has silently died.
      on('hb', (msg, ack) => {
        show.heartbeat(id, msg?.v !== false, Date.now())
        if (typeof ack === 'function') ack(Date.now())
      })
      on('time', (ack) => {
        if (typeof ack === 'function') ack(Date.now())
      })
      on('disconnect', () => {
        phones.delete(socket.id)
        show.disconnect(id, Date.now())
      })
      return
    }

    // Big screen and admin both receive the live numbers.
    void socket.join('live')
    socket.emit('welcome', welcome(role))
    socket.emit('live', show.screenState(Date.now()))

    if (role === 'admin') {
      on('cmd', (cmd: AdminCmd, ack) => {
        let result: CmdResult
        try {
          result = runCommand(cmd)
        } catch (err) {
          fault('an operator command', err)
          result = { ok: false, error: 'Server error. The show may be between cues: use Back or Skip.' }
        }
        log.info(`[admin] ${JSON.stringify(cmd)} → ${result.ok ? 'ok' : result.error} (now: ${show.cue.id})`)
        if (typeof ack === 'function') ack(result)
      })
    }
  })

  function runCommand(cmd: AdminCmd): CmdResult {
    if (!cmd || typeof cmd !== 'object') return { ok: false, error: 'Malformed command.' }
    if (cmd.type === 'bots') {
      bots.setCount(cmd.count)
      return { ok: true }
    }
    if (cmd.type === 'reset') bots.clear()
    return show.admin(cmd, Date.now())
  }

  // ───────────────────────── delivery ─────────────────────────

  let lastLive = 0
  let lastSave = 0

  /** Sends whatever changed. Phones hear only about cue changes and their own events. */
  function flush(): void {
    const now = Date.now()

    if (pending.everyone) {
      for (const { socket, deviceId } of phones.values()) {
        socket.emit('state', show.phoneState(deviceId, now))
      }
    } else {
      for (const id of pending.phones) {
        io.to('d:' + id).emit('state', show.phoneState(id, now))
      }
    }
    pending.everyone = false
    pending.phones.clear()

    // A cue change goes out at once; counters are throttled.
    const liveDue = pending.live ? now - lastLive >= LIVE_MIN_GAP_MS : now - lastLive >= LIVE_MAX_GAP_MS
    if (pending.cueEntered || liveDue) {
      io.to('live').emit('live', show.screenState(now))
      pending.live = false
      lastLive = now
    }

    if (pending.cueEntered || (pending.unsaved && now - lastSave >= SNAPSHOT_GAP_MS)) {
      snapshots.save(show.serialize())
      pending.unsaved = false
      lastSave = now
    }
    pending.cueEntered = false
  }

  const flushSafely = safely('delivery', flush)
  const stepBots = safely('the virtual audience', (now: number) => bots.step(now))
  const tickShow = safely('the clock tick', (now: number) => show.tick(now))

  // ───────────────────────── lifecycle ─────────────────────────

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port, () => {
      http.off('error', reject)
      resolve()
    })
  })

  http.on('error', (err) => log.error('[http] server error', err))

  const ticker = setInterval(() => {
    const now = Date.now()
    stepBots(now)
    tickShow(now)
    flushSafely()
  }, TICK_MS)

  const address = http.address()
  const port = typeof address === 'object' && address ? address.port : opts.port
  let closed = false

  return {
    port,
    pages: site.size,
    async close({ save = true } = {}) {
      if (closed) return
      closed = true
      clearInterval(ticker)
      await new Promise<void>((resolve) => {
        void io.close(() => resolve())
        // Phones reconnect by themselves; a polite goodbye to each one is not worth waiting for.
        for (const conn of connections) conn.destroy()
      })
      await snapshots.idle()
      if (save) snapshots.finish(show.serialize())
    },
  }
}
