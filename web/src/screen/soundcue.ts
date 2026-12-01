import type { CueRef } from '../../../shared/protocol.ts'

export type SoundName = 'alarm' | 'pass' | 'celebrate'

/** Where the show is: position in the cue list, and the cue itself. */
export interface Moment {
  cueIndex: number
  cue: CueRef
}

/**
 * The sound the big screen plays when the show moves from `prev` to `next`.
 *
 * Only a move forward makes a sound. A screen that has just loaded (no `prev`)
 * stays silent, so reloading the page mid-show never sets off the alarm, and
 * so does a step back, which is the operator correcting a mistake.
 */
export function soundFor(prev: Moment | null, next: Moment): SoundName | null {
  if (!prev || next.cueIndex <= prev.cueIndex) return null
  const { phase, sub } = next.cue
  if (phase === 'escape') return 'alarm'
  if (phase === 'vote' && sub === 'passed') return 'pass'
  if (phase === 'deployed') return 'celebrate'
  return null
}
