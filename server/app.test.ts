import { test } from 'node:test'
import assert from 'node:assert/strict'
import { config as base, type ShowConfig } from '../show.config.ts'
import { kit, sleep, until } from './testkit.ts'

// These tests run a real server and talk to it over real Socket.IO connections.

// ───────────────────────── joining ─────────────────────────

test('a phone that joins late is told the current cue at once', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  await admin.goto('vote:1:open')

  const late = await k.phone(server, 'late-comer')
  const first = late.states[0]!
  assert.equal(first.cue.id, 'vote:1:open')
  assert.equal(first.you.team, null)
  assert.ok(first.endsAt! > first.now, 'the countdown is still running')

  // It picks a team and plays like everyone else.
  await late.join('green')
  assert.equal(await late.vote(1, 2), true)
  await admin.seen((s) => s.votes[1]!.counts[2] === 1, 'the late vote to be counted')
})

test('a phone that remembers its team is believed by a server that forgot it', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const p = await k.phone(server, 'device-keeps', { team: 'green' })
  assert.equal(p.states[0]!.you.team, 'green')
})

test('a device id that could not have come from the page is turned away', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  for (const deviceId of ['short', 'bot-12345678', 'has spaces in it', 12345678, undefined]) {
    await assert.rejects(k.connected(k.raw(server, { role: 'phone', deviceId })), /bad device id/)
  }
  await assert.rejects(k.connected(k.raw(server, { role: 'janitor' })), /bad role/)
})

// ───────────────────────── reconnecting ─────────────────────────

test('a phone that reconnects keeps its team and its vote', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  await admin.goto('vote:0:open')

  const before = await k.phone(server, 'device-aaaa')
  await before.join('red')
  assert.equal(await before.vote(0, 1), true)
  before.socket.close()
  await admin.seen((s) => s.online === 0, 'the phone to drop off')

  // Nothing is sent along this time, as if the phone's storage had been wiped.
  const after = await k.phone(server, 'device-aaaa')
  const first = after.states[0]!
  assert.equal(first.cue.id, 'vote:0:open')
  assert.equal(first.you.team, 'red')
  assert.equal(first.you.vote, 1)
})

test('a second tab keeps the device in the room when the first one closes', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const one = await k.phone(server, 'device-tabs')
  const two = await k.phone(server, 'device-tabs')
  await one.join('red')
  await admin.seen((s) => s.online === 1 && s.active === 1, 'one device, counted once')

  one.socket.close()
  two.socket.emit('hb', { v: true })
  await sleep(250)
  assert.equal(admin.live.online, 1)
  assert.equal(admin.live.active, 1)
})

test('a phone limited to long-polling can still play', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-poll', { opts: { transports: ['polling'] } })
  await p.join('green')

  await admin.goto('vote:0:open')
  await p.state((s) => s.cue.id === 'vote:0:open', 'the cue change over polling')
  assert.equal(await p.vote(0, 0), true)
  assert.equal(p.socket.io.engine.transport.name, 'polling')
})

test('a heartbeat is answered with the server clock', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const p = await k.phone(server, 'device-beat')
  const sent = Date.now()
  const answer = await p.socket.timeout(1000).emitWithAck('hb', { v: true })
  assert.equal(typeof answer, 'number')
  assert.ok(answer >= sent && answer <= Date.now(), 'the answer is the time on the server')
})

// ───────────────────────── who hears what ─────────────────────────

test('a cue change reaches every phone and the big screen', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const screen = await k.screen(server)
  const phones = await Promise.all(Array.from({ length: 12 }, (_, i) => k.phone(server, `device-${1000 + i}`)))
  const seq = admin.live.seq

  assert.deepEqual(await admin.cmd({ type: 'next', from: 0 }), { ok: true })

  for (const p of phones) {
    const s = await p.state((x) => x.cue.id === 'warmup', `${p.id} to hear about the warm-up`)
    assert.equal(s.seq, seq + 1)
  }
  await screen.seen((s) => s.cue.id === 'warmup', 'the big screen to hear about the warm-up')
})

test('phones are not sent the live counters', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const tapper = await k.phone(server, 'device-taps')
  const bystander = await k.phone(server, 'device-idle')
  await tapper.join('red')
  await bystander.join('green')
  await admin.goto('warmup')
  await bystander.state((s) => s.cue.id === 'warmup')

  const heard: string[] = []
  bystander.socket.onAny((event: string) => void heard.push(event))
  for (let i = 0; i < 5; i++) {
    tapper.socket.emit('tap', { n: 3 })
    await sleep(60)
  }
  await admin.seen((s) => s.warmTaps === 15, 'the taps to be counted')
  assert.deepEqual(heard, [], 'the bystander heard nothing about somebody else tapping')
})

test('only the operator can move the show', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const screen = await k.screen(server)
  const p = await k.phone(server, 'device-pushy')

  p.socket.emit('cmd', { type: 'next', from: 0 })
  screen.socket.emit('cmd', { type: 'next', from: 0 })
  await sleep(200)
  assert.equal(admin.live.cueIndex, 0)
  assert.equal(p.latest()!.cue.id, 'lobby')
})

test('the operator channel needs the passphrase', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  await assert.rejects(k.connected(k.raw(server, { role: 'admin', key: 'guess' })), /unauthorized/)
  await assert.rejects(k.connected(k.raw(server, { role: 'admin' })), /unauthorized/)
  const admin = await k.admin(server)
  assert.ok(admin.cues.length > 0, 'the right passphrase gets the cue list')
  assert.equal((await k.screen(server)).welcome!.cues, undefined, 'the big screen does not')
})

test('a phone that goes quiet drops out of the active count, even when nothing else happens', async (t) => {
  const k = kit(t)
  const server = await k.boot({ config: { ...base, activeWindowMs: 300 } })
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-mute')
  await p.join('red')
  await admin.seen((s) => s.active === 1, 'the phone to count as active')

  // No heartbeat, no tap, no cue change: the operator's numbers must still catch up.
  await admin.seen((s) => s.active === 0 && s.online === 1, 'the phone to stop counting as active', 2500)
})

// ───────────────────────── abuse ─────────────────────────

test('taps beyond fifteen a second are not counted', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-fast')
  await p.join('red')
  await admin.goto('warmup')

  p.socket.emit('tap', { n: 100 })
  await admin.seen((s) => s.warmTaps > 0, 'the taps to arrive')
  await sleep(150)
  assert.equal(admin.live.warmTaps, base.tap.maxPerSec)
})

test('a socket that floods the server is cut off, and the show carries on', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const flooder = await k.phone(server, 'device-flood')
  const polite = await k.phone(server, 'device-calm')

  for (let i = 0; i < 600; i++) flooder.socket.emit('hb', { v: true })
  await until(() => flooder.socket.disconnected, 'the flooding phone to be cut off')

  assert.deepEqual(await admin.cmd({ type: 'next', from: 0 }), { ok: true })
  await polite.state((s) => s.cue.id === 'warmup', 'the polite phone to carry on')
})

test('malformed messages are ignored', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-odd1')

  const nonsense: unknown[][] = [
    ['join'], ['join', null], ['join', { team: 'blue' }], ['join', 'red'],
    ['tap'], ['tap', 'lots'], ['tap', { n: -5 }], ['tap', { n: '9' }], ['tap', null],
    ['vote'], ['vote', null], ['vote', { round: 'x', choice: {} }], ['vote', { round: 0, choice: 7 }],
    ['throw', 1, 2, 3], ['hb'], ['hb', 7], ['time'], ['time', 'not a callback'],
    ['no-such-event', { a: 1 }],
  ]
  for (const [event, ...args] of nonsense) p.socket.emit(event as string, ...args)

  const commands: unknown[] = [
    undefined, null, 'next', 42, [], {}, { type: 'nope' },
    { type: 'next' }, { type: 'next', from: '0' }, { type: 'goto', index: 'two' }, { type: 'goto', index: 1.5 },
    { type: 'winner', round: '__proto__', choice: 1 }, { type: 'winner', round: 0, choice: 'A' },
    { type: 'chargeAdd', pct: 'lots' }, { type: 'bots', count: 'many' },
  ]
  for (const cmd of commands) admin.socket.emit('cmd', cmd)

  // The server is still there and nothing moved.
  assert.equal(typeof (await p.socket.timeout(1000).emitWithAck('time')), 'number')
  assert.deepEqual(await admin.cmd({ type: 'bots', count: 0 }), { ok: true })
  assert.equal(admin.live.cueIndex, 0)
  assert.equal(p.latest()!.you.team, null)
  assert.equal(([] as unknown as { winner?: unknown }).winner, undefined, 'no stray property on every array')
  assert.deepEqual(k.errors, [])
})

// ───────────────────────── restarts ─────────────────────────

test('a restarted server resumes the cue, the teams and the votes', async (t) => {
  const k = kit(t)
  const dataDir = k.dataDir()
  const first = await k.boot({ dataDir })
  const admin = await k.admin(first)
  await admin.goto('vote:2:open')
  const p = await k.phone(first, 'device-bbbb')
  await p.join('green')
  assert.equal(await p.vote(2, 1), true)
  await first.close()

  const second = await k.boot({ dataDir })
  const admin2 = await k.admin(second)
  assert.equal(admin2.live.cue.id, 'vote:2:open')
  assert.deepEqual(admin2.live.votes[2]!.counts, [0, 1, 0])
  assert.equal(admin2.live.online, 0, 'nobody is connected until phones come back')

  const back = await k.phone(second, 'device-bbbb')
  assert.equal(back.states[0]!.cue.id, 'vote:2:open')
  assert.equal(back.states[0]!.you.team, 'green')
  assert.equal(back.states[0]!.you.vote, 1)
})

test('a server that dies without warning loses at most the last second', async (t) => {
  const k = kit(t)
  const dataDir = k.dataDir()
  const first = await k.boot({ dataDir })
  const admin = await k.admin(first)
  const p = await k.phone(first, 'device-cccc')
  await p.join('red')
  await sleep(1300) // long enough for the periodic save
  await admin.goto('escape')
  await sleep(100) // a cue change is saved at once
  await first.close({ save: false })

  const second = await k.boot({ dataDir })
  const back = await k.phone(second, 'device-cccc')
  assert.equal(back.states[0]!.cue.id, 'escape')
  assert.equal(back.states[0]!.you.team, 'red')
})

test('phones find their way back to a restarted server by themselves', async (t) => {
  const k = kit(t)
  const dataDir = k.dataDir()
  const first = await k.boot({ dataDir })
  const admin = await k.admin(first)
  await admin.goto('interlude')
  const p = await k.phone(first, 'device-ffff', {
    opts: { reconnection: true, reconnectionDelay: 20, reconnectionDelayMax: 50 },
  })
  await p.join('green')
  const heardBefore = p.states.length
  await first.close()
  await until(() => p.socket.disconnected, 'the phone to notice the server is gone')

  await k.boot({ dataDir, port: first.port })
  await until(() => p.states.length > heardBefore, 'the phone to be told where the show is', 5000)
  assert.equal(p.latest()!.cue.id, 'interlude')
  assert.equal(p.latest()!.you.team, 'green')
})

test('the virtual audience arrives and leaves on command', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const admin = await k.admin(server)
  assert.deepEqual(await admin.cmd({ type: 'bots', count: 20 }), { ok: true })
  await admin.seen((s) => s.bots === 20 && s.online === 20, 'twenty virtual phones')
  assert.deepEqual(await admin.cmd({ type: 'reset' }), { ok: true })
  await admin.seen((s) => s.bots === 0 && s.online === 0, 'an empty room')
})

// ───────────────────────── faults ─────────────────────────

/** A config that starts throwing from inside the engine once `broken()` is true. */
function sabotaged(broken: () => boolean): ShowConfig {
  const trip = <T,>(value: T): T => {
    if (broken()) throw new Error('sabotage')
    return value
  }
  return {
    ...base,
    vote: {
      get seconds() {
        return trip(base.vote.seconds)
      },
    },
    potato: {
      ...base.potato,
      countInMs: 0,
      get freezeMs() {
        return trip(base.potato.freezeMs)
      },
    },
  }
}

test('a fault while running a command is reported to the operator, and the show carries on', async (t) => {
  const k = kit(t)
  let broken = false
  const server = await k.boot({ config: sabotaged(() => broken) })
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-dddd')
  await admin.goto('warmup')

  broken = true
  const result = await admin.cmd({ type: 'next', from: admin.live.cueIndex })
  assert.equal(result.ok, false)
  assert.match(result.error!, /server error/i)
  assert.equal(k.errors.length, 1)

  // Once the cause is gone, the operator can steer away and phones follow.
  broken = false
  await admin.goto('lobby')
  await p.state((s) => s.cue.id === 'lobby' && s.seq > 2, 'the phone to be back in the lobby')
})

test('a fault in the clock tick does not stop the server', async (t) => {
  const k = kit(t)
  let broken = false
  const server = await k.boot({ config: sabotaged(() => broken) })
  const admin = await k.admin(server)
  const p = await k.phone(server, 'device-eeee')
  await p.join('red')
  await admin.goto('potato:0:run')

  broken = true // from here every tick throws
  await sleep(700)
  assert.ok(k.errors.length >= 1, 'the fault is logged')
  assert.ok(k.errors.length <= 2, `the log is not flooded (${k.errors.length} lines in 0.7 s)`)

  await admin.goto('interlude')
  await p.state((s) => s.cue.id === 'interlude', 'the phone to follow the operator out of the broken cue')
})

// ───────────────────────── plain http ─────────────────────────

test('the health check reports where the show is', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  const res = await fetch(`http://127.0.0.1:${server.port}/healthz`)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, cue: 'lobby', online: 0 })
})

test('a port that is already taken is reported, not swallowed', async (t) => {
  const k = kit(t)
  const server = await k.boot()
  await assert.rejects(k.boot({ port: server.port }), /EADDRINUSE/)
})
