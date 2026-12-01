import type {
  AdminCmd,
  CmdResult,
  Cue,
  CueRef,
  PhoneState,
  ScreenState,
  Team,
} from '../shared/protocol.ts'
import type { ShowConfig } from '../show.config.ts'
import { buildCues } from './cues.ts'
import { TapLimiter } from './ratelimit.ts'
import { Tally, type TallyJSON } from './tally.ts'

/**
 * The show itself: one state machine, no I/O.
 *
 * Every method takes the current time, and nothing in here sets a timer;
 * the caller invokes `tick` regularly. That keeps the whole show testable
 * with a fake clock and makes a restart a matter of restoring one object.
 */

export interface ShowHooks {
  /** One phone's view changed. */
  phone(id: string): void
  /** Every phone's view changed. `cueEntered` is true when the show moved to a cue. */
  everyone(cueEntered: boolean): void
  /** Live numbers for the big screen and admin page changed. */
  dirty(): void
}

interface Device {
  id: string
  team: Team | null
  bot: boolean
  taps: number
  throws: number
  caught: number
  votes: (number | null)[]
  // Runtime only, not saved:
  conns: number
  visible: boolean
  lastSeen: number
  limiter: TapLimiter
}

interface Bug {
  holder: string | null
  prev: string | null
  since: number
  hops: number
}

interface Potato {
  round: number
  startsAt: number
  endsAt: number
  bugs: Bug[]
  passes: number
  caught: string[]
  running: boolean
}

interface VoteRound {
  tally: Tally
  winner: number | null
}

interface Charge {
  target: number
  red: number
  green: number
  bonus: number
}

export interface Snapshot {
  v: 1
  cues: number
  cueIndex: number
  seq: number
  startsAt?: number
  endsAt?: number
  warmTaps: number
  totalTaps: number
  votes: { tally: TallyJSON; winner: number | null }[]
  potato: Potato | null
  charge: Charge
  devices: Pick<Device, 'id' | 'team' | 'taps' | 'throws' | 'caught' | 'votes'>[]
}

/** Refuse new device ids beyond this, so a script cannot grow memory without bound. */
const MAX_DEVICES = 5000

const OK: CmdResult = { ok: true }
const fail = (error: string): CmdResult => ({ ok: false, error })

export class Show {
  readonly cues: Cue[]
  cueIndex = 0

  private readonly cfg: ShowConfig
  private readonly hooks: ShowHooks
  private readonly rand: () => number
  private readonly devices = new Map<string, Device>()
  private readonly revealIndex: number[]
  private readonly passedIndex: number[]

  private seq = 1
  private startsAt: number | undefined
  private endsAt: number | undefined
  private warmTaps = 0
  private totalTaps = 0
  private votes: VoteRound[]
  private potato: Potato | null = null
  private charge: Charge = { target: 1, red: 0, green: 0, bonus: 0 }

  constructor(cfg: ShowConfig, hooks: ShowHooks, rand: () => number = Math.random) {
    this.cfg = cfg
    this.hooks = hooks
    this.rand = rand
    this.cues = buildCues(cfg)
    this.votes = cfg.bugs.map(() => ({ tally: new Tally(), winner: null }))
    this.revealIndex = cfg.bugs.map((_, r) => this.cues.findIndex((c) => c.id === `vote:${r}:reveal`))
    this.passedIndex = cfg.bugs.map((_, r) => this.cues.findIndex((c) => c.id === `vote:${r}:passed`))
  }

  get cue(): Cue {
    return this.cues[this.cueIndex]!
  }

  /** Increases by one each time the show enters a cue. */
  get sequence(): number {
    return this.seq
  }

  // ───────────────────────── devices ─────────────────────────

  /** Registers a connection. Returns false if the device table is full. */
  connect(id: string, now: number, opts: { team?: Team | null; bot?: boolean } = {}): boolean {
    let d = this.devices.get(id)
    if (!d) {
      if (this.devices.size >= MAX_DEVICES) return false
      d = this.newDevice(id, opts.bot ?? false)
      this.devices.set(id, d)
    }
    // A phone that remembers its team may be talking to a server that forgot it.
    if (d.team === null && opts.team) d.team = opts.team
    d.conns++
    d.visible = true
    d.lastSeen = now
    this.hooks.dirty()
    return true
  }

  disconnect(id: string, now: number): void {
    const d = this.devices.get(id)
    if (!d) return
    d.conns = Math.max(0, d.conns - 1)
    if (d.conns === 0) d.visible = false
    d.lastSeen = now
    this.hooks.dirty()
  }

  heartbeat(id: string, visible: boolean, now: number): void {
    const d = this.devices.get(id)
    if (!d) return
    d.lastSeen = now
    if (d.visible !== visible) {
      d.visible = visible
      this.hooks.dirty()
    }
  }

  /** Picks a team. Changing an existing choice is only allowed in the lobby. */
  join(id: string, team: Team, now: number): void {
    const d = this.devices.get(id)
    if (!d) return
    d.lastSeen = now
    if (team !== 'red' && team !== 'green') return
    if (d.team === null || this.cue.phase === 'lobby') {
      d.team = team
      this.hooks.dirty()
    }
    this.hooks.phone(id)
  }

  removeBots(): void {
    for (const [id, d] of this.devices) {
      if (!d.bot) continue
      this.devices.delete(id)
      for (const bug of this.potato?.bugs ?? []) {
        if (bug.holder === id) bug.holder = null
      }
    }
    this.hooks.dirty()
  }

  has(id: string): boolean {
    return this.devices.has(id)
  }

  /** When this device received the bug it is holding, or null. Used by the virtual audience. */
  bugHeldSince(id: string, now: number): number | null {
    const p = this.potato
    if (!p || !p.running || now < p.startsAt) return null
    return p.bugs.find((b) => b.holder === id)?.since ?? null
  }

  private newDevice(id: string, bot: boolean): Device {
    return {
      id,
      team: null,
      bot,
      taps: 0,
      throws: 0,
      caught: 0,
      votes: this.cfg.bugs.map(() => null),
      conns: 0,
      visible: false,
      lastSeen: 0,
      limiter: new TapLimiter(this.cfg.tap.maxPerSec),
    }
  }

  private isActive(d: Device, now: number): boolean {
    return d.conns > 0 && d.visible && d.team !== null && now - d.lastSeen <= this.cfg.activeWindowMs
  }

  // ───────────────────────── audience actions ─────────────────────────

  /** Reports `n` taps. Returns how many were counted. */
  tap(id: string, n: number, now: number): number {
    const d = this.devices.get(id)
    if (!d) return 0
    d.lastSeen = now
    const warmup = this.cue.phase === 'warmup'
    const charging = this.cue.id === 'lights:charge'
    if (!warmup && !charging) return 0
    if (charging && d.team === null) return 0
    const counted = d.limiter.take(n, now)
    if (counted === 0) return 0
    d.taps += counted
    this.totalTaps += counted
    if (warmup) {
      this.warmTaps += counted
    } else {
      this.charge[d.team!] += counted
      if (this.chargeLevel() >= this.charge.target) this.enter(this.cueIndex + 1, now)
    }
    this.hooks.dirty()
    return counted
  }

  /** Casts or changes a vote. Returns whether it was accepted. */
  vote(id: string, round: number, choice: number, now: number): boolean {
    const d = this.devices.get(id)
    if (!d) return false
    d.lastSeen = now
    const cue = this.cue
    if (cue.phase !== 'vote' || cue.sub !== 'open' || cue.round !== round) return false
    if (this.endsAt !== undefined && now >= this.endsAt) return false
    if (choice !== 0 && choice !== 1 && choice !== 2) return false
    const prev = d.votes[round] ?? null
    if (prev === choice) return true
    this.votes[round]!.tally.move(prev, choice, now)
    d.votes[round] = choice
    this.hooks.dirty()
    return true
  }

  /** The holder throws the bug away. Returns whether it left their phone. */
  throwBug(id: string, now: number): boolean {
    const p = this.potato
    if (!p || !p.running || now < p.startsAt || now >= p.endsAt) return false
    const bug = p.bugs.find((b) => b.holder === id)
    const d = this.devices.get(id)
    if (!bug || !d) return false
    d.lastSeen = now
    if (!this.passBug(p, bug, now)) return false
    d.throws++
    return true
  }

  /** Moves a bug to a random active phone that is not holding one. */
  private passBug(p: Potato, bug: Bug, now: number): boolean {
    const taken = new Set(p.bugs.map((b) => b.holder))
    let pool: Device[] = []
    for (const d of this.devices.values()) {
      if (!taken.has(d.id) && this.isActive(d, now)) pool.push(d)
    }
    if (pool.length === 0) return false
    // Avoid an immediate ping-pong back to the previous holder when there is a choice.
    if (bug.prev !== null && pool.length > 1) pool = pool.filter((d) => d.id !== bug.prev)
    const next = pool[Math.floor(this.rand() * pool.length)]!
    const old = bug.holder
    bug.prev = old
    bug.holder = next.id
    bug.since = now
    if (old !== null) {
      bug.hops++
      p.passes++
      this.hooks.phone(old)
    }
    this.hooks.phone(next.id)
    this.hooks.dirty()
    return true
  }

  // ───────────────────────── clock ─────────────────────────

  /** Call several times a second. Fires deadlines and keeps bugs moving. */
  tick(now: number): void {
    const cue = this.cue
    if (cue.phase === 'vote' && cue.sub === 'open' && this.endsAt !== undefined && now >= this.endsAt) {
      this.enter(this.cueIndex + 1, now)
      return
    }
    const p = this.potato
    if (!p || !p.running) return
    if (now >= p.endsAt) {
      this.enter(this.cueIndex + 1, now)
      return
    }
    if (now < p.startsAt) return
    const frozen = p.endsAt - now <= this.cfg.potato.freezeMs
    for (const bug of p.bugs) {
      if (bug.holder === null) {
        this.passBug(p, bug, now)
        continue
      }
      const holder = this.devices.get(bug.holder)
      const gone = !holder || !this.isActive(holder, now)
      const idle = !frozen && now - bug.since >= this.cfg.potato.autoHopMs
      // A holder who vanished loses the bug at any time; an idle one only before the freeze.
      if (gone || idle) this.passBug(p, bug, now)
    }
  }

  // ───────────────────────── operator ─────────────────────────

  admin(cmd: AdminCmd, now: number): CmdResult {
    const last = this.cues.length - 1
    const stale = (from: number) => from !== this.cueIndex
    switch (cmd.type) {
      case 'next':
        if (stale(cmd.from)) return fail('The show has already moved on.')
        if (this.cueIndex >= last) return fail('Already at the last cue.')
        this.enter(this.cueIndex + 1, now)
        return OK
      case 'back':
        if (stale(cmd.from)) return fail('The show has already moved on.')
        if (this.cueIndex === 0) return fail('Already at the first cue.')
        this.enter(this.cueIndex - 1, now)
        return OK
      case 'skip': {
        if (stale(cmd.from)) return fail('The show has already moved on.')
        const group = this.cue.group
        const target = this.cues.findIndex((c, i) => i > this.cueIndex && c.group !== group)
        if (target < 0) return fail('Nothing left to skip to.')
        this.enter(target, now)
        return OK
      }
      case 'goto':
        if (!Number.isInteger(cmd.index) || cmd.index < 0 || cmd.index > last) return fail('No such cue.')
        this.enter(cmd.index, now)
        return OK
      case 'winner': {
        const round = Number.isInteger(cmd.round) ? this.votes[cmd.round] : undefined
        if (!round) return fail('No such bug.')
        if (cmd.choice !== 0 && cmd.choice !== 1 && cmd.choice !== 2) return fail('No such option.')
        round.winner = cmd.choice
        this.hooks.everyone(false)
        this.hooks.dirty()
        return OK
      }
      case 'endPotato':
        if (this.cue.phase !== 'potato' || this.cue.sub !== 'run') return fail('No bug hunt is running.')
        this.enter(this.cueIndex + 1, now)
        return OK
      case 'chargeAdd': {
        if (this.cue.id !== 'lights:charge') return fail('Not charging right now.')
        const pct = Math.min(100, Math.max(0, Number(cmd.pct) || 0))
        this.charge.bonus += (this.charge.target * pct) / 100
        this.hooks.dirty()
        if (this.chargeLevel() >= this.charge.target) this.enter(this.cueIndex + 1, now)
        return OK
      }
      case 'chargeFill':
        if (this.cue.id !== 'lights:charge') return fail('Not charging right now.')
        this.enter(this.cueIndex + 1, now)
        return OK
      case 'reset':
        this.reset()
        return OK
      default:
        return fail('Unknown command.')
    }
  }

  private enter(index: number, now: number): void {
    this.leave(index)
    this.cueIndex = index
    this.seq++
    this.startsAt = undefined
    this.endsAt = undefined
    const cue = this.cue

    if (cue.phase === 'warmup') {
      this.warmTaps = 0
    } else if (cue.phase === 'vote' && cue.sub === 'open') {
      const r = cue.round!
      this.votes[r] = { tally: new Tally(), winner: null }
      for (const d of this.devices.values()) d.votes[r] = null
      this.startsAt = now
      this.endsAt = now + this.cfg.vote.seconds * 1000
    } else if (cue.phase === 'potato' && cue.sub === 'run') {
      const round = this.cfg.potato.rounds[cue.round!]!
      const startsAt = now + this.cfg.potato.countInMs
      const endsAt = startsAt + round.seconds * 1000
      this.potato = {
        round: cue.round!,
        startsAt,
        endsAt,
        bugs: Array.from({ length: round.bugs }, () => ({ holder: null, prev: null, since: 0, hops: 0 })),
        passes: 0,
        caught: [],
        running: true,
      }
      this.startsAt = startsAt
      this.endsAt = endsAt
    } else if (cue.id === 'lights:charge') {
      let active = 0
      for (const d of this.devices.values()) if (this.isActive(d, now)) active++
      const { tapsPerPersonPerSec, targetSeconds, minTarget } = this.cfg.charge
      const target = Math.max(1, minTarget, Math.round(active * tapsPerPersonPerSec * targetSeconds))
      this.charge = { target, red: 0, green: 0, bonus: 0 }
    } else if (cue.phase === 'deployed') {
      // However the show got here, the tree is fully lit.
      this.charge.bonus = Math.max(this.charge.bonus, this.charge.target - this.charge.red - this.charge.green)
    }

    // However the show got here, every bug it has moved past needs a winner.
    this.votes.forEach((v, r) => {
      if (v.winner === null && index >= this.revealIndex[r]!) v.winner = v.tally.leader()
    })

    this.hooks.everyone(true)
    this.hooks.dirty()
  }

  /** Closes whatever the current cue left running before moving to `target`. */
  private leave(target: number): void {
    const p = this.potato
    if (!p || !p.running) return
    p.running = false
    const cur = this.cue
    const next = this.cues[target]
    const finished =
      cur.phase === 'potato' && cur.sub === 'run' &&
      next?.phase === 'potato' && next.sub === 'done' && next.round === cur.round
    // Only a round that ran to its own end catches anyone; skipping it does not.
    p.caught = finished ? p.bugs.flatMap((b) => (b.holder === null ? [] : [b.holder])) : []
    for (const id of p.caught) {
      const d = this.devices.get(id)
      if (d) d.caught++
    }
  }

  private reset(): void {
    for (const [id, d] of this.devices) {
      if (d.conns === 0 || d.bot) {
        this.devices.delete(id)
        continue
      }
      d.taps = 0
      d.throws = 0
      d.caught = 0
      d.votes = this.cfg.bugs.map(() => null)
      d.limiter = new TapLimiter(this.cfg.tap.maxPerSec)
    }
    this.votes = this.cfg.bugs.map(() => ({ tally: new Tally(), winner: null }))
    this.potato = null
    this.charge = { target: 1, red: 0, green: 0, bonus: 0 }
    this.warmTaps = 0
    this.totalTaps = 0
    this.startsAt = undefined
    this.endsAt = undefined
    this.cueIndex = 0
    this.seq++
    this.hooks.everyone(true)
    this.hooks.dirty()
  }

  private chargeLevel(): number {
    return this.charge.red + this.charge.green + this.charge.bonus
  }

  // ───────────────────────── views ─────────────────────────

  private cueRef(): CueRef {
    const { id, phase, sub, round } = this.cue
    return { id, phase, sub, round }
  }

  phoneState(id: string, now: number): PhoneState {
    const d = this.devices.get(id)
    const cue = this.cue
    const state: PhoneState = {
      seq: this.seq,
      now,
      cue: this.cueRef(),
      you: { team: d?.team ?? null, vote: null, holding: false, caught: false, taps: d?.taps ?? 0 },
    }
    if (this.startsAt !== undefined) state.startsAt = this.startsAt
    if (this.endsAt !== undefined) state.endsAt = this.endsAt

    if (cue.phase === 'vote') {
      const r = cue.round!
      state.you.vote = d?.votes[r] ?? null
      if (cue.sub !== 'open') state.winner = this.votes[r]!.winner
    }

    const p = this.potato
    if (cue.phase === 'potato' && p && p.round === cue.round) {
      if (cue.sub === 'run') {
        state.you.holding = p.running && now >= p.startsAt && p.bugs.some((b) => b.holder === id)
      } else {
        state.you.caught = p.caught.includes(id)
      }
    }
    return state
  }

  screenState(now: number): ScreenState {
    let online = 0
    let active = 0
    let bots = 0
    const teams = { red: 0, green: 0 }
    for (const d of this.devices.values()) {
      if (d.bot) bots++
      if (d.conns === 0) continue
      online++
      if (d.team) teams[d.team]++
      if (this.isActive(d, now)) active++
    }
    const p = this.potato
    const cue = this.cue
    const state: ScreenState = {
      seq: this.seq,
      now,
      cueIndex: this.cueIndex,
      cue: this.cueRef(),
      online,
      active,
      bots,
      teams,
      warmTaps: this.warmTaps,
      votes: this.votes.map((v, r) => ({
        counts: [...v.tally.counts],
        winner: v.winner,
        passed: this.cueIndex >= this.passedIndex[r]!,
      })),
      potato:
        p && cue.phase === 'potato' && p.round === cue.round
          ? {
              round: p.round,
              hops: p.bugs.map((b) => b.hops),
              passes: p.passes,
              caught: p.caught.length,
              running: p.running,
            }
          : null,
      charge: {
        target: this.charge.target,
        red: this.charge.red,
        green: this.charge.green,
        pct: Math.min(1, this.chargeLevel() / this.charge.target),
      },
      totalTaps: this.totalTaps,
    }
    if (this.startsAt !== undefined) state.startsAt = this.startsAt
    if (this.endsAt !== undefined) state.endsAt = this.endsAt
    return state
  }

  // ───────────────────────── persistence ─────────────────────────

  serialize(): Snapshot {
    const snap: Snapshot = {
      v: 1,
      cues: this.cues.length,
      cueIndex: this.cueIndex,
      seq: this.seq,
      warmTaps: this.warmTaps,
      totalTaps: this.totalTaps,
      votes: this.votes.map((v) => ({ tally: v.tally.toJSON(), winner: v.winner })),
      potato: this.potato,
      charge: this.charge,
      devices: [],
    }
    if (this.startsAt !== undefined) snap.startsAt = this.startsAt
    if (this.endsAt !== undefined) snap.endsAt = this.endsAt
    for (const d of this.devices.values()) {
      if (d.bot) continue
      snap.devices.push({ id: d.id, team: d.team, taps: d.taps, throws: d.throws, caught: d.caught, votes: d.votes })
    }
    return snap
  }

  /** Rebuilds a show from a snapshot, or returns null if the snapshot does not fit this config. */
  static restore(cfg: ShowConfig, hooks: ShowHooks, raw: unknown, rand: () => number = Math.random): Show | null {
    try {
      const snap = raw as Snapshot
      const show = new Show(cfg, hooks, rand)
      if (snap?.v !== 1 || snap.cues !== show.cues.length) return null
      if (!Number.isInteger(snap.cueIndex) || snap.cueIndex < 0 || snap.cueIndex >= show.cues.length) return null
      if (!Array.isArray(snap.votes) || snap.votes.length !== cfg.bugs.length) return null
      if (!Array.isArray(snap.devices)) return null

      show.cueIndex = snap.cueIndex
      show.seq = snap.seq
      show.startsAt = snap.startsAt
      show.endsAt = snap.endsAt
      show.warmTaps = snap.warmTaps
      show.totalTaps = snap.totalTaps
      show.votes = snap.votes.map((v) => ({ tally: Tally.from(v.tally), winner: v.winner }))
      show.potato = snap.potato
      show.charge = snap.charge
      for (const saved of snap.devices) {
        const d = show.newDevice(saved.id, false)
        d.team = saved.team
        d.taps = saved.taps
        d.throws = saved.throws
        d.caught = saved.caught
        d.votes = cfg.bugs.map((_, r) => saved.votes[r] ?? null)
        show.devices.set(d.id, d)
      }
      return show
    } catch {
      return null
    }
  }
}
