export interface TallyJSON {
  counts: [number, number, number]
  stacks: number[][]
}

/**
 * Vote counts for one bug, with enough history to break ties.
 *
 * The rule is "on a tie, the option that reached that count first wins".
 * Voters may change their mind, so for each option we keep the time of every
 * increment still standing: `stacks[o][k]` is when option `o` rose to `k + 1`.
 * A voter leaving an option pops its latest entry.
 */
export class Tally {
  counts: [number, number, number] = [0, 0, 0]
  private stacks: number[][] = [[], [], []]

  /** Moves one voter from `from` (null if they had not voted) to `to`. */
  move(from: number | null, to: number, now: number): void {
    if (from === to) return
    if (from !== null && this.counts[from]! > 0) {
      this.counts[from]!--
      this.stacks[from]!.pop()
    }
    this.counts[to]!++
    this.stacks[to]!.push(now)
  }

  /** Index of the winning option; the first option if nobody voted. */
  leader(): number {
    let best = 0
    for (let o = 1; o < 3; o++) {
      const diff = this.counts[o]! - this.counts[best]!
      if (diff > 0 || (diff === 0 && this.reachedAt(o) < this.reachedAt(best))) best = o
    }
    return best
  }

  private reachedAt(option: number): number {
    const stack = this.stacks[option]!
    return stack.length ? stack[stack.length - 1]! : Number.POSITIVE_INFINITY
  }

  toJSON(): TallyJSON {
    return { counts: [...this.counts], stacks: this.stacks.map((s) => [...s]) }
  }

  static from(json: TallyJSON): Tally {
    const t = new Tally()
    t.counts = [json.counts[0] ?? 0, json.counts[1] ?? 0, json.counts[2] ?? 0]
    t.stacks = [0, 1, 2].map((o) => [...(json.stacks[o] ?? [])])
    return t
  }
}
