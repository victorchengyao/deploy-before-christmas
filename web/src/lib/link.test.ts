import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { connect, createServer, type Socket as TcpSocket } from 'node:net'
import { config as base } from '../../../show.config.ts'
import { kit, sleep, until } from '../../../server/testkit.ts'
import { watchLink } from './link.ts'

// The watcher runs against a real server. A small TCP proxy in between can
// go silent without closing anything, which is what a phone sees when the
// venue Wi-Fi drops it: the connection looks open and nothing arrives.

interface Proxy {
  port: number
  /** Every connection open right now stops carrying data, in both directions, without being closed. */
  freeze(): void
}

async function silentProxy(t: TestContext, targetPort: number): Promise<Proxy> {
  const pairs: [TcpSocket, TcpSocket][] = []
  const server = createServer((client) => {
    const upstream = connect(targetPort, '127.0.0.1')
    client.pipe(upstream)
    upstream.pipe(client)
    client.on('error', () => {})
    upstream.on('error', () => {})
    pairs.push([client, upstream])
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const pair of pairs) for (const socket of pair) socket.destroy()
    server.close()
  })
  return {
    port: (server.address() as { port: number }).port,
    freeze() {
      for (const pair of pairs.splice(0)) {
        for (const socket of pair) {
          socket.unpipe()
          socket.pause()
        }
        t.after(() => pair.forEach((socket) => socket.destroy()))
      }
    },
  }
}

const viaWebSocket = { transports: ['websocket'], reconnection: true, reconnectionDelay: 20, reconnectionDelayMax: 50 }

test('heartbeats keep a watching phone counted as active', async (t) => {
  const k = kit(t)
  const server = await k.boot({ config: { ...base, activeWindowMs: 300 } })
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-link1')
  await p.join('red')
  let connects = 0
  p.socket.on('connect', () => connects++)

  const link = watchLink(p.socket, { beatMs: 40, deadMs: 200, visible: () => true })
  t.after(() => link.stop())

  // Well past the activity window: only heartbeats keep the phone in.
  await sleep(700)
  const seen = admin.lives.length
  await until(() => admin.lives.length > seen, 'a fresh head count', 2000)
  assert.equal(admin.live.active, 1)
  assert.equal(connects, 0, 'a healthy connection is left alone')
})

test('a phone whose page is hidden says so and stops counting as active', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-link2')
  await p.join('green')
  await admin.seen((s) => s.active === 1, 'the phone to count as active')

  let visible = true
  const link = watchLink(p.socket, { beatMs: 40, deadMs: 200, visible: () => visible })
  t.after(() => link.stop())
  visible = false
  await admin.seen((s) => s.active === 0 && s.online === 1, 'the phone to be online but not watching')
})

test('each answered heartbeat reports the server clock', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const p = await k.phone(server, 'device-link3')
  const times: number[] = []
  const started = Date.now()
  const link = watchLink(p.socket, { beatMs: 30, deadMs: 200, visible: () => true, onServerTime: (ms) => times.push(ms) })
  t.after(() => link.stop())
  await until(() => times.length >= 3, 'three answers')
  assert.ok(times.every((ms) => ms >= started && ms <= Date.now()))
})

test('a connection that has gone silent is rebuilt without waiting for the transport to notice', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const proxy = await silentProxy(t, server.port)
  const p = await k.phone(proxy, 'device-link4', { opts: viaWebSocket })
  await p.join('red')
  const events: string[] = []
  p.socket.on('disconnect', () => events.push('disconnect'))
  p.socket.on('connect', () => events.push('connect'))
  const link = watchLink(p.socket, { beatMs: 40, deadMs: 200, visible: () => true })
  t.after(() => link.stop())

  await sleep(150)
  const before = p.states.length
  proxy.freeze()
  const frozenAt = Date.now()

  // Left alone, the transport would need its 20-second ping timeout to notice.
  await until(() => events.join() === 'disconnect,connect', 'the phone to reconnect by itself', 2000)
  assert.ok(Date.now() - frozenAt < 1500, 'well before the transport would have noticed')
  await until(() => p.states.length > before, 'the current state to be sent again')
  assert.equal(p.latest()!.you.team, 'red')
})

test('a heartbeat left unanswered while the phone slept is not held against the connection', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const proxy = await silentProxy(t, server.port)
  const p = await k.phone(proxy, 'device-link5', { opts: viaWebSocket })
  let disconnects = 0
  p.socket.on('disconnect', () => disconnects++)

  // The clock is driven by hand; the timer never fires within the test.
  let clock = 1_000_000
  const link = watchLink(p.socket, { beatMs: 60_000, deadMs: 5000, visible: () => true, now: () => clock })
  t.after(() => link.stop())
  const beatAt = (ms: number) => {
    clock = 1_000_000 + ms
    link.beat()
  }
  proxy.freeze()

  beatAt(60_000) // goes out, and will never be answered
  beatAt(600_000) // nine minutes later: the phone was asleep, so the wait starts over
  assert.equal(disconnects, 0, 'no reconnect just for having slept')
  beatAt(660_000) // a minute on, still nothing heard: now it is dead
  assert.equal(disconnects, 1)
})
