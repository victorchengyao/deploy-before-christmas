/**
 * Wire protocol shared by the server and the three pages.
 * Types, plus the option letters at the bottom.
 */

export type Team = 'red' | 'green'
export type Role = 'phone' | 'screen' | 'admin'

export type Phase =
  | 'lobby'
  | 'warmup'
  | 'vote'
  | 'escape'
  | 'potato'
  | 'interlude'
  | 'lights'
  | 'deployed'

/** One step of the show. The operator's Next button walks this list in order. */
export interface Cue {
  /** Stable id, e.g. `vote:2:open`, `potato:0:run`, `lights:charge`. */
  id: string
  phase: Phase
  /** vote: open | reveal | passed. potato: run | done. lights: dark | red | green | charge. */
  sub?: string
  /** Zero-based round for vote and potato cues. */
  round?: number
  /** Cues sharing a group are skipped together by "Skip segment". */
  group: string
  /** Operator-facing name. */
  label: string
  /** Operator-facing script hint. */
  hint: string
}

/** The part of a cue that phones and the big screen need. */
export type CueRef = Pick<Cue, 'id' | 'phase' | 'sub' | 'round'>

export interface BugDef {
  error: string
  options: [string, string, string]
}

/** Sent once, right after a page connects. */
export interface Welcome {
  role: Role
  bugs: BugDef[]
  tapBatchMs: number
  /** Address for the QR code; null means "use the address this page was opened at". */
  publicUrl: string | null
  /** Admin only. */
  cues?: Cue[]
}

/** Everything one phone needs to draw itself. Sent on connect and whenever it changes. */
export interface PhoneState {
  /** Increases by one each time the show enters a cue. */
  seq: number
  /** Server clock when this was sent, for countdown alignment. */
  now: number
  cue: CueRef
  startsAt?: number
  endsAt?: number
  /** Winning option of the current vote round, once known. */
  winner?: number | null
  you: {
    team: Team | null
    /** Your vote in the current round. */
    vote: number | null
    /** You are holding a bug right now. */
    holding: boolean
    /** The round ended with a bug on your phone. */
    caught: boolean
    /** Taps the server has counted for you. */
    taps: number
  }
}

export interface VoteTally {
  counts: [number, number, number]
  winner: number | null
  passed: boolean
}

/** Live numbers for the big screen and the admin page. At most ten per second. */
export interface ScreenState {
  seq: number
  now: number
  cueIndex: number
  cue: CueRef
  startsAt?: number
  endsAt?: number
  /** Connected devices, bots included. */
  online: number
  /** Devices that are visible and recently heard from. */
  active: number
  bots: number
  teams: { red: number; green: number }
  warmTaps: number
  votes: VoteTally[]
  potato: {
    round: number
    /** Hop count per bug; the big screen moves a bug whenever its number grows. */
    hops: number[]
    passes: number
    caught: number
    running: boolean
  } | null
  charge: { target: number; red: number; green: number; pct: number }
  totalTaps: number
}

export type AdminCmd =
  /** `from` is the cue the operator believes is current; a mismatch is ignored. */
  | { type: 'next'; from: number }
  | { type: 'back'; from: number }
  | { type: 'skip'; from: number }
  | { type: 'goto'; index: number }
  | { type: 'winner'; round: number; choice: number }
  | { type: 'endPotato' }
  | { type: 'chargeAdd'; pct: number }
  | { type: 'chargeFill' }
  | { type: 'reset' }
  | { type: 'bots'; count: number }

export interface CmdResult {
  ok: boolean
  error?: string
}

/** Phone → server. */
export interface PhoneEvents {
  join: (msg: { team: Team }) => void
  tap: (msg: { n: number }) => void
  vote: (msg: { round: number; choice: number }) => void
  throw: () => void
  hb: (msg: { v: boolean }) => void
  time: (ack: (serverNow: number) => void) => void
}

export const OPTION_LETTERS = ['A', 'B', 'C'] as const
