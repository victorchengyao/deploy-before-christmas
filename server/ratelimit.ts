/** Counts at most `maxPerSec` taps per clock second for one device. */
export class TapLimiter {
  private readonly maxPerSec: number
  private window = -1
  private used = 0

  constructor(maxPerSec: number) {
    this.maxPerSec = maxPerSec
  }

  /** Returns how many of the `n` reported taps are counted. */
  take(n: number, now: number): number {
    if (!Number.isFinite(n) || n <= 0) return 0
    const window = Math.floor(now / 1000)
    if (window !== this.window) {
      this.window = window
      this.used = 0
    }
    const accepted = Math.min(Math.floor(n), this.maxPerSec - this.used)
    if (accepted <= 0) return 0
    this.used += accepted
    return accepted
  }
}
