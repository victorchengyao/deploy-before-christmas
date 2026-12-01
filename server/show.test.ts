import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Show } from './show.ts'
import { config as base, type ShowConfig } from '../show.config.ts'

// A long activity window keeps phones "active" without heartbeats in most tests.
const cfg: ShowConfig = { ...base, activeWindowMs: 600_000 }

function make(over: Partial<ShowConfig> = {}) {
  const log = { phones: [] as string[], everyone: 0, entered: 0, dirty: 0 }
  let seed = 42
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const hooks = {
    phone: (id: string) => void log.phones.push(id),
    everyone: (entered: boolean) => {
      log.everyone++
      if (entered) log.entered++
    },
    dirty: () => void log.dirty++,
  }
  const full = { ...cfg, ...over }
  const show = new Show(full, hooks, rand)
  return { show, log, hooks, rand, cfg: full }
}

function crowd(show: Show, n: number, now = 0): string[] {
  const ids: string[] = []
  for (let i = 0; i < n; i++) {
    const id = `p${i}`
    show.connect(id, now)
    show.join(id, i % 2 === 0 ? 'red' : 'green', now)
    ids.push(id)
  }
  return ids
}

function go(show: Show, id: string, now: number) {
  const index = show.cues.findIndex((c) => c.id === id)
  assert.ok(index >= 0, `no cue ${id}`)
  assert.ok(show.admin({ type: 'goto', index }, now).ok)
}

const cueId = (show: Show) => show.cues[show.cueIndex]!.id
const holding = (show: Show, ids: string[], now: number) =>
  ids.filter((id) => show.phoneState(id, now).you.holding)

// ───────────────────────── teams ─────────────────────────

test('a phone can switch team while the lobby is open', () => {
  const { show } = make()
  show.connect('a', 0)
  show.join('a', 'red', 0)
  show.join('a', 'green', 1)
  assert.equal(show.phoneState('a', 2).you.team, 'green')
})

test('teams lock once the show leaves the lobby', () => {
  const { show } = make()
  show.connect('a', 0)
  show.join('a', 'red', 0)
  go(show, 'warmup', 1)
  show.join('a', 'green', 2)
  assert.equal(show.phoneState('a', 3).you.team, 'red')
})

test('a latecomer without a team can still pick one mid-show', () => {
  const { show } = make()
  go(show, 'warmup', 0)
  show.connect('late', 1)
  show.join('late', 'green', 2)
  assert.equal(show.phoneState('late', 3).you.team, 'green')
})

test('a phone that reconnects to a server with no memory of it keeps its stored team', () => {
  const { show } = make()
  go(show, 'interlude', 0)
  show.connect('a', 1, { team: 'red' })
  assert.equal(show.phoneState('a', 2).you.team, 'red')
})

test('head counts only include connected phones', () => {
  const { show } = make()
  crowd(show, 4)
  show.disconnect('p0', 1)
  const s = show.screenState(2)
  assert.equal(s.online, 3)
  assert.deepEqual(s.teams, { red: 1, green: 2 })
})

test('a phone open in two tabs stays online until both close', () => {
  const { show } = make()
  show.connect('a', 0)
  show.connect('a', 0)
  show.disconnect('a', 1)
  assert.equal(show.screenState(2).online, 1)
  show.disconnect('a', 3)
  assert.equal(show.screenState(4).online, 0)
})

// ───────────────────────── operator ─────────────────────────

test('next advances one cue and tells every phone', () => {
  const { show, log } = make()
  assert.ok(show.admin({ type: 'next', from: 0 }, 0).ok)
  assert.equal(cueId(show), 'warmup')
  assert.equal(log.entered, 1)
})

test('a second next press carrying the old cue number is ignored', () => {
  const { show } = make()
  show.admin({ type: 'next', from: 0 }, 0)
  const again = show.admin({ type: 'next', from: 0 }, 0)
  assert.equal(again.ok, false)
  assert.equal(cueId(show), 'warmup')
})

test('next on the last cue stays put', () => {
  const { show } = make()
  go(show, 'deployed', 0)
  const r = show.admin({ type: 'next', from: show.cueIndex }, 1)
  assert.equal(r.ok, false)
  assert.equal(cueId(show), 'deployed')
})

test('back returns to the previous cue', () => {
  const { show } = make()
  go(show, 'escape', 0)
  show.admin({ type: 'back', from: show.cueIndex }, 1)
  assert.equal(cueId(show), 'vote:3:passed')
})

test('skip jumps to the start of the next segment and leaves the skipped bug fixed', () => {
  const { show } = make()
  go(show, 'vote:1:open', 0)
  show.admin({ type: 'skip', from: show.cueIndex }, 1)
  assert.equal(cueId(show), 'vote:2:open')
  const v = show.screenState(2).votes[1]!
  assert.equal(v.passed, true)
  assert.notEqual(v.winner, null)
})

test('the sequence number grows with every cue entered', () => {
  const { show } = make()
  const before = show.phoneState('x', 0).seq
  show.admin({ type: 'next', from: 0 }, 0)
  show.admin({ type: 'next', from: 1 }, 0)
  assert.equal(show.phoneState('x', 0).seq, before + 2)
})

// ───────────────────────── voting ─────────────────────────

test('each device has one vote per round and can change it', () => {
  const { show } = make()
  crowd(show, 3)
  go(show, 'vote:0:open', 0)
  assert.ok(show.vote('p0', 0, 0, 100))
  assert.ok(show.vote('p0', 0, 1, 200))
  assert.deepEqual(show.screenState(300).votes[0]!.counts, [0, 1, 0])
  assert.equal(show.phoneState('p0', 300).you.vote, 1)
})

test('an open vote tells phones when its clock started and when it ends', () => {
  const { show } = make()
  crowd(show, 1)
  go(show, 'vote:0:open', 5000)
  const s = show.phoneState('p0', 5001)
  assert.equal(s.startsAt, 5000)
  assert.equal(s.endsAt, 15_000)
})

test('voting closes by itself after ten seconds', () => {
  const { show } = make()
  crowd(show, 3)
  go(show, 'vote:0:open', 1000)
  show.vote('p0', 0, 2, 1500)
  show.tick(10_999)
  assert.equal(cueId(show), 'vote:0:open')
  show.tick(11_000)
  assert.equal(cueId(show), 'vote:0:reveal')
  assert.equal(show.screenState(11_000).votes[0]!.winner, 2)
})

test('votes after the deadline are not counted', () => {
  const { show } = make()
  crowd(show, 2)
  go(show, 'vote:0:open', 0)
  show.tick(10_000)
  assert.equal(show.vote('p0', 0, 1, 10_001), false)
  assert.deepEqual(show.screenState(10_002).votes[0]!.counts, [0, 0, 0])
})

test('a vote for another round or a non-existent option is rejected', () => {
  const { show } = make()
  crowd(show, 1)
  go(show, 'vote:0:open', 0)
  assert.equal(show.vote('p0', 1, 0, 1), false)
  assert.equal(show.vote('p0', 0, 3, 1), false)
  assert.equal(show.vote('p0', 0, -1, 1), false)
  assert.equal(show.vote('p0', 0, 1.5, 1), false)
  assert.deepEqual(show.screenState(2).votes[0]!.counts, [0, 0, 0])
})

test('phones learn the winner at the reveal, not before', () => {
  const { show } = make()
  crowd(show, 2)
  go(show, 'vote:0:open', 0)
  show.vote('p0', 0, 1, 1)
  assert.equal(show.phoneState('p1', 2).winner, undefined)
  show.admin({ type: 'next', from: show.cueIndex }, 3)
  assert.equal(show.phoneState('p1', 4).winner, 1)
})

test('the operator can overrule the vote before the reveal', () => {
  const { show } = make()
  crowd(show, 3)
  go(show, 'vote:0:open', 0)
  show.vote('p0', 0, 0, 1)
  show.vote('p1', 0, 0, 2)
  show.admin({ type: 'winner', round: 0, choice: 2 }, 3)
  show.tick(10_000)
  assert.equal(show.screenState(10_001).votes[0]!.winner, 2)
})

test('the operator can overrule the vote after the reveal, and phones are told', () => {
  const { show, log } = make()
  crowd(show, 2)
  go(show, 'vote:0:open', 0)
  show.vote('p0', 0, 0, 1)
  show.tick(10_000)
  const told = log.everyone
  show.admin({ type: 'winner', round: 0, choice: 1 }, 10_500)
  assert.equal(show.phoneState('p0', 10_501).winner, 1)
  assert.equal(log.everyone, told + 1)
})

test('going back to an open vote starts that round from zero', () => {
  const { show } = make()
  crowd(show, 2)
  go(show, 'vote:0:open', 0)
  show.vote('p0', 0, 1, 1)
  show.admin({ type: 'next', from: show.cueIndex }, 2)
  show.admin({ type: 'back', from: show.cueIndex }, 3)
  assert.equal(cueId(show), 'vote:0:open')
  assert.deepEqual(show.screenState(4).votes[0]!.counts, [0, 0, 0])
  assert.equal(show.phoneState('p0', 4).you.vote, null)
  assert.equal(show.screenState(4).endsAt, 3 + 10_000)
})

test('a bug counts as passed exactly while the show is at or beyond its passed cue', () => {
  const { show } = make()
  go(show, 'vote:0:reveal', 0)
  assert.equal(show.screenState(1).votes[0]!.passed, false)
  show.admin({ type: 'next', from: show.cueIndex }, 1)
  assert.equal(show.screenState(2).votes[0]!.passed, true)
  show.admin({ type: 'back', from: show.cueIndex }, 2)
  assert.equal(show.screenState(3).votes[0]!.passed, false)
})

// ───────────────────────── taps ─────────────────────────

test('warm-up taps are counted for the room and for the device', () => {
  const { show } = make()
  crowd(show, 2)
  go(show, 'warmup', 0)
  assert.equal(show.tap('p0', 5, 10), 5)
  assert.equal(show.screenState(20).warmTaps, 5)
  assert.equal(show.phoneState('p0', 20).you.taps, 5)
})

test('taps beyond fifteen a second from one device are dropped', () => {
  const { show } = make()
  crowd(show, 1)
  go(show, 'warmup', 0)
  assert.equal(show.tap('p0', 40, 100), 15)
  assert.equal(show.tap('p0', 5, 900), 0)
  assert.equal(show.tap('p0', 5, 1100), 5)
})

test('taps outside the tapping segments are ignored', () => {
  const { show } = make()
  crowd(show, 1)
  assert.equal(show.tap('p0', 5, 0), 0)
  go(show, 'interlude', 1)
  assert.equal(show.tap('p0', 5, 2000), 0)
})

test('taps from an unknown device are ignored', () => {
  const { show } = make()
  go(show, 'warmup', 0)
  assert.equal(show.tap('ghost', 5, 1), 0)
})

// ───────────────────────── bug hunt ─────────────────────────

test('no bug is handed out during the count-in', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(2900)
  assert.deepEqual(holding(show, ids, 2900), [])
  show.tick(3000)
  assert.equal(holding(show, ids, 3000).length, 1)
})

test('the round clock starts after the count-in', () => {
  const { show } = make()
  crowd(show, 2)
  go(show, 'potato:0:run', 0)
  const s = show.screenState(1)
  assert.equal(s.startsAt, 3000)
  assert.equal(s.endsAt, 28_000)
})

test('a throw moves the bug to a different active phone and tells both', () => {
  const { show, log } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [from] = holding(show, ids, 3000)
  log.phones.length = 0
  assert.ok(show.throwBug(from!, 4000))
  const now = holding(show, ids, 4000)
  assert.equal(now.length, 1)
  assert.notEqual(now[0], from)
  assert.equal(show.screenState(4000).potato!.passes, 1)
  assert.ok(log.phones.includes(from!))
  assert.ok(log.phones.includes(now[0]!))
})

test('only the holder can throw', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [h] = holding(show, ids, 3000)
  const bystander = ids.find((id) => id !== h)!
  assert.equal(show.throwBug(bystander, 3500), false)
  assert.deepEqual(holding(show, ids, 3500), [h])
})

test('hidden and disconnected phones never receive the bug', () => {
  const { show } = make()
  const ids = crowd(show, 6)
  show.heartbeat('p1', false, 1)
  show.heartbeat('p2', false, 1)
  show.disconnect('p3', 1)
  show.disconnect('p4', 1)
  go(show, 'potato:0:run', 2)
  show.tick(3002)
  for (let t = 3100; t < 5100; t += 100) {
    const [h] = holding(show, ids, t)
    assert.ok(h === 'p0' || h === 'p5', `bug landed on ${h}`)
    show.throwBug(h!, t)
  }
})

test('a phone without a team never receives the bug', () => {
  const { show } = make()
  show.connect('undecided', 0)
  show.connect('a', 0)
  show.join('a', 'red', 0)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  assert.equal(show.phoneState('a', 3000).you.holding, true)
  assert.equal(show.phoneState('undecided', 3000).you.holding, false)
})

test('a phone that has gone quiet is skipped', () => {
  const { show } = make({ activeWindowMs: 6000 })
  const ids = crowd(show, 3)
  go(show, 'potato:0:run', 7000)
  show.heartbeat('p0', true, 9000)
  show.heartbeat('p1', true, 9000)
  show.tick(10_000)
  const [h] = holding(show, ids, 10_000)
  assert.ok(h === 'p0' || h === 'p1', `bug landed on ${h}`)
})

test('a holder who does nothing for four seconds loses the bug', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [h] = holding(show, ids, 3000)
  show.tick(6999)
  assert.deepEqual(holding(show, ids, 6999), [h])
  show.tick(7000)
  const after = holding(show, ids, 7000)
  assert.equal(after.length, 1)
  assert.notEqual(after[0], h)
})

test('the bug stops hopping by itself in the last three seconds', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [first] = holding(show, ids, 3000)
  show.throwBug(first!, 21_500)
  const [last] = holding(show, ids, 21_500)
  show.tick(25_500) // four idle seconds, but inside the final three
  assert.deepEqual(holding(show, ids, 25_500), [last])
  show.tick(27_999)
  assert.deepEqual(holding(show, ids, 27_999), [last])
})

test('a holder who disconnects loses the bug even in the last three seconds', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [first] = holding(show, ids, 3000)
  show.throwBug(first!, 21_500)
  const [h] = holding(show, ids, 21_500)
  show.disconnect(h!, 26_000)
  show.tick(26_100)
  const after = holding(show, ids, 26_100)
  assert.equal(after.length, 1)
  assert.notEqual(after[0], h)
})

test('whoever holds the bug at zero is caught and everyone else is safe', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [h] = holding(show, ids, 3000)
  show.tick(28_000)
  assert.equal(cueId(show), 'potato:0:done')
  for (const id of ids) {
    const you = show.phoneState(id, 28_001).you
    assert.equal(you.caught, id === h)
    assert.equal(you.holding, false)
  }
  assert.equal(show.screenState(28_001).potato!.caught, 1)
})

test('a throw that arrives after zero does not save the holder', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [h] = holding(show, ids, 3000)
  show.tick(28_000)
  assert.equal(show.throwBug(h!, 28_050), false)
  assert.equal(show.phoneState(h!, 28_051).you.caught, true)
})

test('the operator can end the round early', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const [h] = holding(show, ids, 3000)
  assert.ok(show.admin({ type: 'endPotato' }, 5000).ok)
  assert.equal(cueId(show), 'potato:0:done')
  assert.equal(show.phoneState(h!, 5001).you.caught, true)
})

test('pressing next mid-round ends it the same way', () => {
  const { show } = make()
  crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  show.admin({ type: 'next', from: show.cueIndex }, 5000)
  assert.equal(cueId(show), 'potato:0:done')
  assert.equal(show.screenState(5001).potato!.caught, 1)
})

test('skipping the bug hunt catches nobody', () => {
  const { show } = make()
  const ids = crowd(show, 5)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  show.admin({ type: 'skip', from: show.cueIndex }, 5000)
  assert.equal(cueId(show), 'potato:1:run')
  go(show, 'potato:0:done', 5001)
  assert.ok(ids.every((id) => !show.phoneState(id, 5002).you.caught))
})

test('round two releases three bugs onto three different phones', () => {
  const { show } = make()
  const ids = crowd(show, 8)
  go(show, 'potato:1:run', 0)
  show.tick(3000)
  assert.equal(holding(show, ids, 3000).length, 3)
  assert.equal(show.screenState(3000).endsAt, 23_000)
})

test('a bug is never thrown onto a phone that already holds one', () => {
  const { show } = make()
  const ids = crowd(show, 4)
  go(show, 'potato:1:run', 0)
  show.tick(3000)
  for (let t = 3100; t < 6000; t += 100) {
    const hs = holding(show, ids, t)
    assert.equal(hs.length, 3)
    show.throwBug(hs[(t / 100) % 3]!, t)
  }
})

test('with nobody else to take it, the bug stays where it is', () => {
  const { show } = make()
  crowd(show, 1)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  assert.equal(show.throwBug('p0', 3500), false)
  assert.equal(show.phoneState('p0', 3501).you.holding, true)
})

test('a bug with no one to land on waits for the first active phone', () => {
  const { show } = make()
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  show.connect('a', 3500)
  show.join('a', 'red', 3500)
  show.tick(3600)
  assert.equal(show.phoneState('a', 3600).you.holding, true)
})

// ───────────────────────── lights and charge ─────────────────────────

test('the charge target scales with the active crowd', () => {
  const { show } = make()
  crowd(show, 10)
  go(show, 'lights:charge', 0)
  assert.equal(show.screenState(1).charge.target, 10 * 4 * 20)
})

test('a small crowd still gets the minimum target', () => {
  const { show } = make()
  crowd(show, 1)
  go(show, 'lights:charge', 0)
  assert.equal(show.screenState(1).charge.target, 150)
})

const quick = { charge: { targetSeconds: 5, tapsPerPersonPerSec: 10, minTarget: 0 } }

test("charge taps are credited to the tapper's team", () => {
  const { show } = make(quick)
  crowd(show, 2)
  go(show, 'lights:charge', 0)
  show.tap('p0', 10, 100) // red
  show.tap('p1', 5, 100) // green
  const c = show.screenState(200).charge
  assert.equal(c.target, 100)
  assert.equal(c.red, 10)
  assert.equal(c.green, 5)
  assert.equal(c.pct, 0.15)
})

test('the show deploys by itself when the charge reaches 100%', () => {
  const { show } = make(quick)
  crowd(show, 2)
  go(show, 'lights:charge', 0)
  for (const t of [0, 1000, 2000]) {
    show.tap('p0', 15, t)
    show.tap('p1', 15, t)
  }
  assert.equal(cueId(show), 'lights:charge')
  show.tap('p0', 15, 3000)
  assert.equal(cueId(show), 'deployed')
  assert.equal(show.screenState(3001).charge.pct, 1)
})

test('the operator can add ten percent', () => {
  const { show } = make(quick)
  crowd(show, 2)
  go(show, 'lights:charge', 0)
  show.admin({ type: 'chargeAdd', pct: 10 }, 1)
  assert.equal(show.screenState(2).charge.pct, 0.1)
})

test('the operator can fill the charge, which deploys', () => {
  const { show } = make(quick)
  crowd(show, 2)
  go(show, 'lights:charge', 0)
  show.admin({ type: 'chargeFill' }, 1)
  assert.equal(cueId(show), 'deployed')
  assert.equal(show.screenState(2).charge.pct, 1)
})

test('pressing next while charging fills and deploys', () => {
  const { show } = make(quick)
  crowd(show, 2)
  go(show, 'lights:charge', 0)
  show.admin({ type: 'next', from: show.cueIndex }, 1)
  assert.equal(cueId(show), 'deployed')
  assert.equal(show.screenState(2).charge.pct, 1)
})

test('charge buttons do nothing outside the charge cue', () => {
  const { show } = make()
  go(show, 'lights:green', 0)
  assert.equal(show.admin({ type: 'chargeFill' }, 1).ok, false)
  assert.equal(cueId(show), 'lights:green')
})

// ───────────────────────── restart and reset ─────────────────────────

test('a restarted server resumes at the same cue with the same data', () => {
  const { show, hooks, rand, cfg } = make()
  crowd(show, 4)
  go(show, 'vote:1:open', 1000)
  show.vote('p0', 1, 2, 1500)
  const snap = JSON.parse(JSON.stringify(show.serialize()))
  const back = Show.restore(cfg, hooks, snap, rand)
  assert.ok(back)
  assert.equal(cueId(back), 'vote:1:open')
  assert.equal(back.screenState(2000).endsAt, 11_000)
  assert.deepEqual(back.screenState(2000).votes[1]!.counts, [0, 0, 1])
  assert.equal(back.screenState(2000).online, 0)
  back.connect('p0', 2100)
  assert.equal(back.phoneState('p0', 2200).you.team, 'red')
  assert.equal(back.phoneState('p0', 2200).you.vote, 2)
  assert.equal(back.phoneState('p0', 2200).seq, show.phoneState('p0', 2200).seq)
})

test('a deadline that passed while the server was down fires on the first tick', () => {
  const { show, hooks, rand, cfg } = make()
  crowd(show, 2)
  go(show, 'vote:0:open', 0)
  const back = Show.restore(cfg, hooks, JSON.parse(JSON.stringify(show.serialize())), rand)!
  back.tick(60_000)
  assert.equal(cueId(back), 'vote:0:reveal')
})

test('a bug held when the server went down moves to someone who has reconnected', () => {
  const { show, hooks, rand, cfg } = make()
  const ids = crowd(show, 3)
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  const back = Show.restore(cfg, hooks, JSON.parse(JSON.stringify(show.serialize())), rand)!
  back.connect('p1', 4000)
  back.tick(4100)
  assert.deepEqual(holding(back, ids, 4100), ['p1'])
})

test('virtual audience members are not restored', () => {
  const { show, hooks, rand, cfg } = make()
  show.connect('bot-1', 0, { bot: true, team: 'red' })
  crowd(show, 1)
  const back = Show.restore(cfg, hooks, JSON.parse(JSON.stringify(show.serialize())), rand)!
  back.connect('bot-1', 1)
  assert.equal(back.phoneState('bot-1', 2).you.team, null)
})

test('a snapshot from a differently shaped show is refused', () => {
  const { show, hooks, rand, cfg } = make()
  const snap = JSON.parse(JSON.stringify(show.serialize()))
  const shorter = { ...cfg, bugs: cfg.bugs.slice(0, 2) }
  assert.equal(Show.restore(shorter, hooks, snap, rand), null)
  assert.equal(Show.restore(cfg, hooks, { nonsense: true }, rand), null)
})

test('reset returns to the lobby with clean counters, keeping connected phones in their teams', () => {
  const { show } = make()
  crowd(show, 3)
  show.connect('bot-1', 0, { bot: true, team: 'green' })
  show.disconnect('p2', 1)
  go(show, 'warmup', 2)
  show.tap('p0', 5, 3)
  go(show, 'vote:0:open', 4)
  show.vote('p0', 0, 1, 5)
  assert.ok(show.admin({ type: 'reset' }, 6).ok)
  const s = show.screenState(7)
  assert.equal(cueId(show), 'lobby')
  assert.equal(s.warmTaps, 0)
  assert.equal(s.totalTaps, 0)
  assert.deepEqual(s.votes[0]!.counts, [0, 0, 0])
  assert.equal(s.bots, 0)
  assert.equal(s.online, 2)
  assert.equal(show.phoneState('p0', 7).you.team, 'red')
  assert.equal(show.phoneState('p0', 7).you.taps, 0)
  assert.equal(show.phoneState('p2', 7).you.team, null)
})

test('removing the virtual audience frees any bug they were holding', () => {
  const { show } = make()
  show.connect('bot-1', 0, { bot: true, team: 'red' })
  go(show, 'potato:0:run', 0)
  show.tick(3000)
  assert.equal(show.phoneState('bot-1', 3000).you.holding, true)
  show.connect('a', 3100)
  show.join('a', 'green', 3100)
  show.removeBots()
  show.tick(3200)
  assert.equal(show.phoneState('a', 3200).you.holding, true)
  assert.equal(show.screenState(3200).bots, 0)
})
