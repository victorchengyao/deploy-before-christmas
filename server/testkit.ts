/**
 * Test utilities: start a real server on a free port and talk to it over
 * real Socket.IO connections, the way phones, the big screen and the
 * operator's laptop do.
 */
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { io, type ManagerOptions, type Socket, type SocketOptions } from 'socket.io-client'
import type { AdminCmd, CmdResult, Cue, PhoneState, ScreenState, Team, Welcome } from '../shared/protocol.ts'
import { startServer, type RunningServer, type ServerOptions } from './app.ts'

export const PASSPHRASE = 'open-sesame'

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Polls `probe` until it returns something other than undefined, null or false. */
export async function until<T>(
  probe: () => T | undefined | null | false,
  what = 'condition',
  ms = 3000,
): Promise<T> {
  const deadline = Date.now() + ms
  for (;;) {
    const value = probe()
    if (value !== undefined && value !== null && value !== false) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(5)
  }
}

type ClientOptions = Partial<ManagerOptions & SocketOptions>

export interface TestPhone {
  id: string
  socket: Socket
  welcome: Welcome | null
  /** Every state message received, oldest first. */
  states: PhoneState[]
  latest(): PhoneState | undefined
  /** Waits until the most recent state satisfies `want`. */
  state(want: (s: PhoneState) => boolean, what?: string): Promise<PhoneState>
  join(team: Team): Promise<PhoneState>
  vote(round: number, choice: number): Promise<boolean>
}

export interface TestViewer {
  socket: Socket
  welcome: Welcome | null
  lives: ScreenState[]
  /** The most recent live update. */
  readonly live: ScreenState
  seen(want: (s: ScreenState) => boolean, what?: string, ms?: number): Promise<ScreenState>
}

export interface TestAdmin extends TestViewer {
  cues: Cue[]
  cmd(cmd: AdminCmd): Promise<CmdResult>
  /** Jumps straight to a cue by id and waits until the server reports being there. */
  goto(cueId: string): Promise<void>
}

/** Anything a client can connect to: the server itself, or a proxy in front of it. */
export interface Target {
  port: number
}

export interface Kit {
  /** Messages the server logged as errors. */
  errors: string[]
  dataDir(): string
  boot(over?: Partial<ServerOptions>): Promise<RunningServer>
  raw(server: Target, auth: Record<string, unknown>, opts?: ClientOptions): Socket
  connected(socket: Socket): Promise<void>
  phone(server: Target, id: string, extra?: { team?: Team; opts?: ClientOptions }): Promise<TestPhone>
  screen(server: RunningServer): Promise<TestViewer>
  admin(server: RunningServer): Promise<TestAdmin>
}

export function kit(t: TestContext): Kit {
  const sockets = new Set<Socket>()
  const servers = new Set<RunningServer>()
  const dirs: string[] = []
  const errors: string[] = []

  t.after(async () => {
    for (const socket of sockets) socket.close()
    for (const server of servers) await server.close({ save: false })
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  })

  function dataDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'dbc-test-'))
    dirs.push(dir)
    return dir
  }

  async function boot(over: Partial<ServerOptions> = {}): Promise<RunningServer> {
    const server = await startServer({
      port: 0,
      dataDir: over.dataDir ?? dataDir(),
      webDir: join(tmpdir(), 'dbc-no-such-directory'),
      adminPassword: PASSPHRASE,
      log: { info() {}, warn() {}, error: (msg) => void errors.push(msg) },
      ...over,
    })
    servers.add(server)
    return server
  }

  function raw(server: Target, auth: Record<string, unknown>, opts: ClientOptions = {}): Socket {
    const socket = io(`http://127.0.0.1:${server.port}`, {
      auth,
      forceNew: true,
      reconnection: false,
      timeout: 3000,
      ...opts,
    })
    sockets.add(socket)
    return socket
  }

  function connected(socket: Socket): Promise<void> {
    if (socket.connected) return Promise.resolve()
    return new Promise((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('connect_error', reject)
    })
  }

  async function phone(
    server: Target,
    id: string,
    extra: { team?: Team; opts?: ClientOptions } = {},
  ): Promise<TestPhone> {
    const auth: Record<string, unknown> = { role: 'phone', deviceId: id }
    if (extra.team) auth.team = extra.team
    // Listeners go on before the connection opens: the server speaks first.
    const socket = raw(server, auth, extra.opts)
    const p: TestPhone = {
      id,
      socket,
      welcome: null,
      states: [],
      latest: () => p.states[p.states.length - 1],
      state: (want, what = `a state for ${id}`) =>
        until(() => {
          const s = p.latest()
          return s !== undefined && want(s) ? s : undefined
        }, what),
      join: (team) => {
        socket.emit('join', { team })
        return p.state((s) => s.you.team === team, `${id} to be on team ${team}`)
      },
      vote: async (round, choice) =>
        (await socket.timeout(2000).emitWithAck('vote', { round, choice })) === true,
    }
    socket.on('welcome', (w: Welcome) => (p.welcome = w))
    socket.on('state', (s: PhoneState) => p.states.push(s))
    await connected(socket)
    await until(() => p.states.length > 0, `the first state for ${id}`)
    return p
  }

  async function viewer(server: Target, auth: Record<string, unknown>): Promise<TestViewer> {
    const socket = raw(server, auth)
    const v: TestViewer = {
      socket,
      welcome: null,
      lives: [],
      get live() {
        return v.lives[v.lives.length - 1]!
      },
      seen: (want, what = 'a live update', ms) =>
        until(() => {
          const s = v.live
          return s !== undefined && want(s) ? s : undefined
        }, what, ms),
    }
    socket.on('welcome', (w: Welcome) => (v.welcome = w))
    socket.on('live', (s: ScreenState) => v.lives.push(s))
    await connected(socket)
    await until(() => v.lives.length > 0 && v.welcome, 'the first live update')
    return v
  }

  async function admin(server: Target): Promise<TestAdmin> {
    const v = await viewer(server, { role: 'admin', key: PASSPHRASE })
    const cues = v.welcome!.cues!
    const a = v as TestAdmin
    a.cues = cues
    a.cmd = (cmd) => v.socket.timeout(2000).emitWithAck('cmd', cmd)
    a.goto = async (cueId) => {
      const index = cues.findIndex((c) => c.id === cueId)
      assert.ok(index >= 0, `no cue ${cueId}`)
      assert.deepEqual(await a.cmd({ type: 'goto', index }), { ok: true })
      await a.seen((s) => s.cue.id === cueId, `the show to reach ${cueId}`)
    }
    return a
  }

  return {
    errors,
    dataDir,
    boot,
    raw,
    connected,
    phone,
    screen: (server) => viewer(server, { role: 'screen' }),
    admin,
  }
}
