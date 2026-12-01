/**
 * Load test: a room of virtual phones plays the whole show against a running
 * server, over real connections, while this script acts as the operator.
 *
 *   node scripts/loadtest.ts --url http://localhost:3000 --clients 200
 *
 * Options
 *   --url      server address                         (default http://localhost:3000)
 *   --key      operator passphrase                    (default $ADMIN_PASSWORD, else "xmas")
 *   --clients  number of virtual phones               (default 200)
 *   --polling  share of phones kept on long-polling   (default 0.25)
 *   --churn    share of phones that drop and return   (default 0.1, twice during the show)
 *   --ramp     seconds over which the phones arrive   (default 8)
 *   --force    run even if real phones are connected  (the run RESETS the show)
 *
 * It reports how long messages took, and how many went missing. The exit code
 * is 0 only if nothing was lost and every check held.
 */
import { parseArgs } from 'node:util'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { io, type Socket } from 'socket.io-client'
import type { AdminCmd, CmdResult, Cue, PhoneState, ScreenState, Team, Welcome } from '../shared/protocol.ts'

const { values: opt } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    key: { type: 'string', default: process.env.ADMIN_PASSWORD || 'xmas' },
    clients: { type: 'string', default: '200' },
    polling: { type: 'string', default: '0.25' },
    churn: { type: 'string', default: '0.1' },
    ramp: { type: 'string', default: '8' },
    force: { type: 'boolean', default: false },
  },
})
const URL_ = opt.url.replace(/\/$/, '')
const CLIENTS = Math.max(1, Number(opt.clients))
const POLLING_SHARE = Number(opt.polling)
const CHURN_SHARE = Number(opt.churn)
const RAMP_MS = Number(opt.ramp) * 1000
const RUN = Date.now().toString(36)

/** A cue change that has not reached a phone after this long counts as lost. */
const DELIVERY_DEADLINE_MS = 5000

// ───────────────────────── small tools ─────────────────────────

const now = () => performance.now()
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const rand = (min: number, max: number) => min + Math.random() * (max - min)

async function waitFor(what: string, ms: number, probe: () => boolean): Promise<boolean> {
  const deadline = now() + ms
  while (!probe()) {
    if (now() > deadline) {
      problems.push(`timed out waiting for ${what}`)
      return false
    }
    await sleep(10)
  }
  return true
}

class Stats {
  private readonly samples: number[] = []
  add(ms: number): void {
    this.samples.push(ms)
  }
  get count(): number {
    return this.samples.length
  }
  toString(): string {
    if (this.samples.length === 0) return 'no samples'
    const sorted = [...this.samples].sort((a, b) => a - b)
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!
    const f = (ms: number) => (ms < 10 ? ms.toFixed(1) : ms.toFixed(0)) + ' ms'
    return `p50 ${f(at(0.5))} · p95 ${f(at(0.95))} · p99 ${f(at(0.99))} · max ${f(sorted[sorted.length - 1]!)}  (${sorted.length} samples)`
  }
}

/** Anything that should not have happened. An empty list means the run passed. */
const problems: string[] = []

const stats = {
  join: new Stats(),
  nextToPhone: new Stats(),
  spread: new Stats(),
  voteAck: new Stats(),
  throwGone: new Stats(),
  heartbeat: new Stats(),
  rejoin: new Stats(),
}

const count = {
  cueDeliveries: 0,
  cueLost: 0,
  votesSent: 0,
  votesAcked: 0,
  votesRejected: 0,
  votesLost: 0,
  heartbeatsSent: 0,
  heartbeatsLost: 0,
  throws: 0,
  stateMessages: 0,
  rejoins: 0,
  rejoinsWrong: 0,
  /** Messages that were in the air when the run itself cut a connection; left out of the sums. */
  cutInFlight: 0,
}

// ───────────────────────── a virtual phone ─────────────────────────

class Phone {
  readonly id: string
  readonly team: Team
  readonly pollingOnly: boolean
  /** One in five never throws, so the automatic hop gets exercised too. */
  readonly sleepy = Math.random() < 0.2
  socket!: Socket
  state: PhoneState | null = null
  online = false
  /** When each cue sequence number first arrived here. */
  readonly arrived = new Map<number, number>()
  /** Last vote the server acknowledged, per round. */
  readonly voted: (number | null)[] = []
  /** Rounds where a vote was in the air when the connection dropped: only the server knows if it counted. */
  readonly unsure = new Set<number>()
  tapsSent = 0
  /** Set by the run to hold all tapping for a moment, so sent and counted can be compared exactly. */
  static holdTaps = false
  private tapping = false
  private thrownAt: number | null = null
  /** Goes up each time the run itself cuts the connection. */
  private generation = 0
  private timers = new Set<ReturnType<typeof setTimeout>>()

  constructor(index: number) {
    this.id = `load-${RUN}-${String(index).padStart(4, '0')}`
    this.team = index % 2 === 0 ? 'red' : 'green'
    this.pollingOnly = index < CLIENTS * POLLING_SHARE
  }

  /** Opens a connection and resolves once the first state has arrived. */
  connect(rememberTeam: boolean): Promise<number> {
    const started = now()
    const auth: Record<string, unknown> = { role: 'phone', deviceId: this.id }
    if (rememberTeam) auth.team = this.team
    const socket = io(URL_, {
      auth,
      forceNew: true,
      transports: this.pollingOnly ? ['polling'] : ['polling', 'websocket'],
      reconnectionDelay: 500,
      reconnectionDelayMax: 3000,
      timeout: 8000,
    })
    this.socket = socket
    socket.on('connect', () => (this.online = true))
    socket.on('disconnect', () => (this.online = false))
    socket.on('state', (s: PhoneState) => this.onState(s))
    return new Promise((resolve) => {
      const giveUp = setTimeout(() => {
        problems.push(`${this.id} did not get a first screen within 15 s`)
        resolve(15_000)
      }, 15_000)
      socket.once('state', () => {
        clearTimeout(giveUp)
        resolve(now() - started)
      })
    })
  }

  drop(): void {
    this.generation++
    this.socket.disconnect()
    this.online = false
  }

  private later(ms: number, fn: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      fn()
    }, ms)
    this.timers.add(timer)
  }

  private onState(s: PhoneState): void {
    count.stateMessages++
    const before = this.state
    this.state = s
    if (!this.arrived.has(s.seq)) this.arrived.set(s.seq, now())

    const cueChanged = !before || before.seq !== s.seq
    if (cueChanged) this.onCue(s)

    // Bug hunt: throw the bug shortly after it lands, and time how long it takes to leave.
    if (s.you.holding && !before?.you.holding && !this.sleepy) {
      this.later(rand(300, 1500), () => {
        if (!this.online || !this.state?.you.holding) return
        count.throws++
        this.thrownAt = now()
        this.socket.emit('throw')
      })
    }
    if (!s.you.holding && this.thrownAt !== null) {
      stats.throwGone.add(now() - this.thrownAt)
      this.thrownAt = null
    }
  }

  private onCue(s: PhoneState): void {
    this.thrownAt = null
    this.tapping = s.cue.phase === 'warmup' || s.cue.id === 'lights:charge'
    if (s.cue.phase === 'vote' && s.cue.sub === 'open') {
      const round = s.cue.round!
      this.later(rand(300, 7500), () => this.vote(round, Math.floor(Math.random() * 3)))
      // Some people change their mind.
      if (Math.random() < 0.15) this.later(rand(7600, 8500), () => this.vote(round, Math.floor(Math.random() * 3)))
    }
  }

  private vote(round: number, choice: number): void {
    const s = this.state
    if (!this.online || !s || s.cue.id !== `vote:${round}:open`) return
    const sent = now()
    const generation = this.generation
    count.votesSent++
    this.socket.timeout(5000).emit('vote', { round, choice }, (err: Error | null, accepted?: boolean) => {
      if (generation !== this.generation) {
        // The run cut this connection itself while the vote was in the air.
        count.votesSent--
        count.cutInFlight++
        this.unsure.add(round)
      } else if (err) {
        count.votesLost++
      } else if (accepted) {
        count.votesAcked++
        stats.voteAck.add(now() - sent)
        this.voted[round] = choice
      } else {
        count.votesRejected++
      }
    })
  }

  /** Runs for the life of the phone: taps in 250 ms batches while a tapping cue is up, like the real page. */
  startTapping(): void {
    const tick = () => {
      if (this.tapping && this.online && !Phone.holdTaps) {
        // About four taps a second on average.
        const n = [0, 1, 1, 2][Math.floor(Math.random() * 4)]!
        if (n > 0) {
          this.tapsSent += n
          this.socket.emit('tap', { n })
        }
      }
      this.later(250, tick)
    }
    this.later(rand(0, 250), tick)
  }

  /** Every two seconds, as the real page does. Without it the server stops counting the phone as active. */
  startHeartbeat(): void {
    const beat = () => {
      if (this.online) {
        const sent = now()
        const generation = this.generation
        count.heartbeatsSent++
        this.socket.timeout(5000).emit('hb', { v: true }, (err: Error | null) => {
          // A heartbeat that was in the air when the run itself cut the connection proves nothing either way.
          if (generation !== this.generation) {
            count.heartbeatsSent--
            count.cutInFlight++
          } else if (err) count.heartbeatsLost++
          else stats.heartbeat.add(now() - sent)
        })
      }
      this.later(2000, beat)
    }
    this.later(rand(0, 2000), beat)
  }

  stop(): void {
    this.generation++
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.socket.close()
  }
}

// ───────────────────────── the operator ─────────────────────────

const admin = io(URL_, { auth: { role: 'admin', key: opt.key }, forceNew: true })
let live!: ScreenState
let cues: Cue[] = []
admin.on('live', (s: ScreenState) => {
  live = s
  if (!adminArrived.has(s.seq)) adminArrived.set(s.seq, now())
})
admin.on('welcome', (w: Welcome) => (cues = w.cues ?? []))
const adminArrived = new Map<number, number>()

await new Promise<void>((resolve, reject) => {
  admin.once('live', () => resolve())
  admin.once('connect_error', (err) => reject(new Error(`cannot connect as operator to ${URL_}: ${err.message}`)))
}).catch((err: Error) => {
  console.error(err.message)
  process.exit(2)
})

function command(cmd: AdminCmd): Promise<CmdResult> {
  return admin.timeout(5000).emitWithAck('cmd', cmd)
}

const phones: Phone[] = Array.from({ length: CLIENTS }, (_, i) => new Phone(i))
const onlinePhones = () => phones.filter((p) => p.online)

/**
 * Presses Next and measures how long each phone took to show the new cue.
 * Phones that are offline at that moment are not expected to hear it.
 */
async function next(expectCue: string): Promise<void> {
  const audience = onlinePhones()
  const seq = live.seq + 1
  const pressed = now()
  const result = await command({ type: 'next', from: live.cueIndex })
  if (!result.ok) problems.push(`Next towards ${expectCue} was refused: ${result.error}`)
  await settle(seq, expectCue, audience, pressed)
}

/** Waits for a cue change the server makes by itself (vote deadline, end of a bug hunt, full charge). */
async function awaitAuto(expectCue: string, withinMs: number): Promise<void> {
  const audience = onlinePhones()
  const seq = live.seq + 1
  if (!(await waitFor(`the show to move to ${expectCue} by itself`, withinMs, () => live.seq >= seq))) return
  await settle(seq, expectCue, audience, null)
}

async function settle(seq: number, expectCue: string, audience: Phone[], pressed: number | null): Promise<void> {
  await waitFor(`the operator view to show ${expectCue}`, DELIVERY_DEADLINE_MS, () => live.seq >= seq)
  if (live.cue.id !== expectCue) problems.push(`expected cue ${expectCue}, the show is at ${live.cue.id}`)
  const deadline = now() + DELIVERY_DEADLINE_MS
  while (now() < deadline && audience.some((p) => p.online && !p.arrived.has(seq))) await sleep(5)

  const times: number[] = []
  for (const p of audience) {
    if (!p.online) continue // dropped out in the meantime; checked when it comes back
    const at = p.arrived.get(seq)
    count.cueDeliveries++
    if (at === undefined) {
      count.cueLost++
      continue
    }
    times.push(at)
    if (pressed !== null) stats.nextToPhone.add(at - pressed)
  }
  if (times.length > 1) stats.spread.add(Math.max(...times) - Math.min(...times))
}

/** A share of the room loses its connection for a couple of seconds and comes back. */
async function churn(label: string): Promise<void> {
  const victims = onlinePhones()
    .filter(() => Math.random() < CHURN_SHARE)
    .slice(0, Math.ceil(CLIENTS * CHURN_SHARE))
  for (const p of victims) p.drop()
  await sleep(rand(1500, 2500))
  await Promise.all(
    victims.map(async (p) => {
      const before = p.state
      const took = await p.connect(false) // as if the phone's storage had been wiped as well
      stats.rejoin.add(took)
      count.rejoins++
      const s = p.state!
      const round = s.cue.phase === 'vote' ? s.cue.round! : null
      if (round !== null && p.unsure.delete(round)) p.voted[round] = s.you.vote
      const voteKept = round === null || s.cue.sub !== 'open' || s.you.vote === (p.voted[round] ?? null)
      if (s.seq !== live.seq || s.you.team !== p.team || !voteKept) {
        count.rejoinsWrong++
        problems.push(
          `${label}: ${p.id} came back to seq ${s.seq}/${live.seq}, team ${s.you.team}/${p.team}, vote ${s.you.vote} (had ${before?.you.vote})`,
        )
      }
    }),
  )
}

// ───────────────────────── the run ─────────────────────────

const loopDelay = monitorEventLoopDelay({ resolution: 10 })
loopDelay.enable()
const startedAt = now()
const report: string[] = []
const say = (line: string) => {
  report.push(line)
  console.log(line)
}

const realPhones = live.online - live.bots
if (realPhones > 0 && !opt.force) {
  console.error(`${realPhones} phone(s) are connected to ${URL_}. This run would reset their show. Use --force to go ahead.`)
  process.exit(2)
}

const pollers = phones.filter((p) => p.pollingOnly).length
say(`Load test · ${CLIENTS} virtual phones (${pollers} kept on long-polling) → ${URL_}`)

await command({ type: 'bots', count: 0 })
await command({ type: 'reset' })
await waitFor('the show to be back in the lobby', 5000, () => live.cue.id === 'lobby')

// Arrive over a few seconds, pick a team.
const joinStarted = now()
await Promise.all(
  phones.map(async (p, i) => {
    await sleep((i / CLIENTS) * RAMP_MS)
    stats.join.add(await p.connect(false))
    p.socket.emit('join', { team: p.team })
    p.startHeartbeat()
    p.startTapping()
  }),
)
await waitFor('every phone to be counted and on a team', 15_000, () => {
  return live.online === CLIENTS && live.teams.red + live.teams.green === CLIENTS
})
say(`Joined    all ${live.online} online after ${((now() - joinStarted) / 1000).toFixed(1)} s (red ${live.teams.red}, green ${live.teams.green})`)
const websockets = phones.filter((p) => p.socket.io.engine?.transport?.name === 'websocket').length
say(`          transports in use: ${websockets} websocket, ${CLIENTS - websockets} long-polling`)

// Warm-up: everybody taps for six seconds, then the taps are counted.
await next('warmup')
await sleep(6000)
// Hold the tapping and let the last batches land, so sent and counted can be compared exactly.
Phone.holdTaps = true
await sleep(1500)
const warmSent = phones.reduce((sum, p) => sum + p.tapsSent, 0)
const warmCounted = live.warmTaps
say(`Warm-up   taps sent ${warmSent} · counted ${warmCounted} · missing ${warmSent - warmCounted}`)
if (warmCounted !== warmSent) problems.push(`warm-up: sent ${warmSent} taps, the server counted ${warmCounted}`)
Phone.holdTaps = false
await next('vote:0:open')

// Four bugs, four votes.
const rounds = cues.filter((c) => c.phase === 'vote' && c.sub === 'open').length
let talliesRight = 0
for (let r = 0; r < rounds; r++) {
  if (r > 0) await next(`vote:${r}:open`)
  if (r === 1) await churn('vote 2')
  await awaitAuto(`vote:${r}:reveal`, 14_000)
  await sleep(300)

  const expected = [0, 0, 0]
  for (const p of phones) {
    const choice = p.voted[r]
    if (choice !== null && choice !== undefined) expected[choice]!++
  }
  const got = live.votes[r]!
  const same = expected.every((n, i) => n === got.counts[i])
  if (same) talliesRight++
  else problems.push(`vote ${r + 1}: the server counted ${got.counts.join('/')}, the phones were told ${expected.join('/')}`)
  const wrongEcho = onlinePhones().filter((p) => p.state!.you.vote !== (p.voted[r] ?? null) || p.state!.winner !== got.winner)
  if (wrongEcho.length > 0) problems.push(`vote ${r + 1}: ${wrongEcho.length} phones show a different vote or winner than the server`)
  await next(`vote:${r}:passed`)
}
say(`Votes     sent ${count.votesSent} · acknowledged ${count.votesAcked} · rejected ${count.votesRejected} · unanswered ${count.votesLost} · tallies matching ${talliesRight}/${rounds}`)

// The bug escapes: two rounds of pass-the-bug.
await next('escape')
const hunts = cues.filter((c) => c.phase === 'potato' && c.sub === 'run')
for (let r = 0; r < hunts.length; r++) {
  await next(`potato:${r}:run`)
  if (r === 0) {
    await sleep(6000)
    await churn('bug hunt 1')
  }
  await awaitAuto(`potato:${r}:done`, 40_000)
  await sleep(300)
  const p = live.potato
  const caught = onlinePhones().filter((x) => x.state!.you.caught).length
  const bugs = p?.hops.length ?? 0
  say(`Bug hunt  round ${r + 1}: ${bugs} bug(s), ${p?.passes ?? 0} passes · phones told they were caught: ${caught} (server says ${p?.caught})`)
  if (!p || caught !== bugs || p.caught !== bugs) problems.push(`bug hunt ${r + 1}: ${bugs} bugs but ${caught} phones caught (server: ${p?.caught})`)
}

await next('interlude')
await next('lights:dark')
await next('lights:red')
await next('lights:green')

// Charge: everybody taps until the tree is full and the server deploys by itself.
const tapsBeforeCharge = phones.reduce((sum, p) => sum + p.tapsSent, 0)
await next('lights:charge')
const chargeStarted = now()
const target = live.charge.target
await awaitAuto('deployed', 90_000)
const fillSeconds = (now() - chargeStarted) / 1000
await sleep(600)
const chargeSent = phones.reduce((sum, p) => sum + p.tapsSent, 0) - tapsBeforeCharge
const chargeCounted = live.charge.red + live.charge.green
say(`Charge    target ${target} · full after ${fillSeconds.toFixed(1)} s · taps sent ${chargeSent} · counted ${chargeCounted} · arrived after it was full ${Math.max(0, chargeSent - chargeCounted)}`)
if (chargeCounted < target) problems.push(`charge: deployed with ${chargeCounted} of ${target} taps`)

// Every phone ends on the final screen, and the per-phone tap counts add up to the room total.
const notDeployed = onlinePhones().filter((p) => p.state!.cue.id !== 'deployed').length
if (notDeployed > 0) problems.push(`${notDeployed} phones are not on the final screen`)
const personalTaps = onlinePhones().reduce((sum, p) => sum + p.state!.you.taps, 0)
if (onlinePhones().length === CLIENTS && personalTaps !== live.totalTaps) {
  problems.push(`the phones' own tap counts add up to ${personalTaps}, the room total is ${live.totalTaps}`)
}

const stillOnline = live.online
loopDelay.disable()
for (const p of phones) p.stop()
await sleep(300)
await command({ type: 'reset' })
admin.close()

// ───────────────────────── the report ─────────────────────────

const lost = count.cueLost + count.votesLost + count.heartbeatsLost
if (count.cueLost > 0) problems.push(`${count.cueLost} cue changes never reached a phone`)
if (count.votesLost > 0) problems.push(`${count.votesLost} votes were never answered`)
if (count.votesRejected > 0) problems.push(`${count.votesRejected} votes sent inside the window were rejected`)
if (count.heartbeatsLost > 0) problems.push(`${count.heartbeatsLost} heartbeats were never answered`)
if (stillOnline !== CLIENTS) problems.push(`${stillOnline} of ${CLIENTS} phones were online at the end`)

say('')
say(`Latency`)
say(`  joining (connect → first screen)        ${stats.join}`)
say(`  operator presses Next → phone shows it  ${stats.nextToPhone}`)
say(`  first phone → last phone, per cue       ${stats.spread}`)
say(`  vote → acknowledged                     ${stats.voteAck}`)
say(`  throw → bug gone from the phone         ${stats.throwGone}`)
say(`  heartbeat round trip                    ${stats.heartbeat}`)
say(`  rejoin after a drop → current screen    ${stats.rejoin}`)
say('')
say(`Delivery`)
say(`  cue changes delivered   ${count.cueDeliveries - count.cueLost}/${count.cueDeliveries}`)
say(`  votes answered          ${count.votesAcked + count.votesRejected}/${count.votesSent}`)
say(`  heartbeats answered     ${count.heartbeatsSent - count.heartbeatsLost}/${count.heartbeatsSent}`)
say(`  phones that dropped and came back to the right screen, team and vote: ${count.rejoins - count.rejoinsWrong}/${count.rejoins}`)
say(`  messages a phone received over the whole show: ${(count.stateMessages / CLIENTS).toFixed(0)} on average`)
if (count.cutInFlight > 0) {
  say(`  not counted: ${count.cutInFlight} message(s) that were in the air when this script cut a connection on purpose`)
}
say('')
say(`Messages lost: ${lost}`)
say(`Run time ${((now() - startedAt) / 1000).toFixed(0)} s · this script's own event-loop delay p99 ${(loopDelay.percentile(99) / 1e6).toFixed(0)} ms (high values mean the load generator, not the server, was the slow part)`)
say('')
if (problems.length === 0) {
  say('RESULT: PASS')
} else {
  say(`RESULT: FAIL (${problems.length} problem${problems.length === 1 ? '' : 's'})`)
  for (const line of problems.slice(0, 30)) say(`  - ${line}`)
  if (problems.length > 30) say(`  … and ${problems.length - 30} more`)
}
process.exit(problems.length === 0 ? 0 : 1)
