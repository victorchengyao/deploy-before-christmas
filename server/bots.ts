import type { Team } from '../shared/protocol.ts'
import type { Show } from './show.ts'

/**
 * Rehearsal mode: a virtual audience that lives inside the server process and
 * drives the show through the same methods real phones use. It lets the team
 * run the whole show with nobody in the room.
 */

interface Plan {
  /** Cue sequence these plans were made for. */
  seq: number
  voteAt?: number
  choice?: number
  changeAt?: number
  /** `since` of the bug hold this throw was planned for. */
  heldSince?: number
  throwAt?: number
  nextTapAt: number
}

export const MAX_BOTS = 500

export class BotCrowd {
  private readonly show: Show
  private readonly rand: () => number
  private readonly bots = new Map<string, Plan>()
  private wanted = 0
  private serial = 0
  private lastBeat = 0

  constructor(show: Show, rand: () => number = Math.random) {
    this.show = show
    this.rand = rand
  }

  get count(): number {
    return this.wanted
  }

  /** Sets the size of the virtual audience. New members trickle in over a few seconds. */
  setCount(n: number): void {
    const wanted = Math.max(0, Math.min(MAX_BOTS, Math.floor(Number(n) || 0)))
    if (wanted < this.bots.size) this.clear()
    this.wanted = wanted
  }

  /** Forgets every bot. The caller removes them from the show. */
  clear(): void {
    this.bots.clear()
    this.wanted = 0
    this.show.removeBots()
  }

  step(now: number): void {
    // Arrive a few at a time so the lobby counter climbs the way a real room does.
    for (let i = 0; i < 3 && this.bots.size < this.wanted; i++) {
      const id = `bot-${++this.serial}`
      const team: Team = this.rand() < 0.52 ? 'red' : 'green'
      if (!this.show.connect(id, now, { bot: true, team })) break
      this.bots.set(id, { seq: -1, nextTapAt: now })
    }
    if (this.bots.size === 0) return

    const beat = now - this.lastBeat >= 1000
    if (beat) this.lastBeat = now

    const cue = this.show.cue
    const seq = this.show.sequence
    const voting = cue.phase === 'vote' && cue.sub === 'open'
    const tapping = cue.phase === 'warmup' || cue.id === 'lights:charge'
    // Each round the crowd leans towards one option, so results are not always a three-way tie.
    const favourite = seq % 3

    for (const [id, plan] of this.bots) {
      if (beat) this.show.heartbeat(id, true, now)

      if (plan.seq !== seq) {
        plan.seq = seq
        plan.voteAt = plan.changeAt = plan.choice = plan.throwAt = plan.heldSince = undefined
        plan.nextTapAt = now + this.rand() * 400
        if (voting) {
          plan.voteAt = now + 500 + this.rand() * 7000
          plan.choice = this.rand() < 0.45 ? favourite : Math.floor(this.rand() * 3)
          if (this.rand() < 0.15) plan.changeAt = plan.voteAt + 500 + this.rand() * 1500
        }
      }

      if (voting) {
        if (plan.voteAt !== undefined && now >= plan.voteAt) {
          this.show.vote(id, cue.round!, plan.choice!, now)
          plan.voteAt = undefined
        } else if (plan.voteAt === undefined && plan.changeAt !== undefined && now >= plan.changeAt) {
          this.show.vote(id, cue.round!, Math.floor(this.rand() * 3), now)
          plan.changeAt = undefined
        }
      } else if (tapping) {
        if (now >= plan.nextTapAt) {
          // About four taps a second on average, in the same 250 ms batches phones use.
          const n = this.rand() < 0.25 ? 0 : this.rand() < 0.3 ? 2 : 1
          if (n > 0) this.show.tap(id, n, now)
          plan.nextTapAt = now + 250
        }
      } else if (cue.phase === 'potato' && cue.sub === 'run') {
        const since = this.show.bugHeldSince(id, now)
        if (since === null) continue
        if (plan.heldSince !== since) {
          plan.heldSince = since
          plan.throwAt = since + 500 + this.rand() * 1800
        }
        if (plan.throwAt !== undefined && now >= plan.throwAt) {
          this.show.throwBug(id, now)
          plan.throwAt = now + 400
        }
      }
    }
  }
}
