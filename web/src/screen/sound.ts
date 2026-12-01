import type { SoundName } from './soundcue.ts'

/**
 * The big screen's three sounds, made on the spot with Web Audio:
 * oscillators and filtered noise, no recordings and no borrowed tunes.
 *
 * Browsers keep a page silent until someone clicks or presses a key on it,
 * so the screen has to be "unlocked" once before the show (`unlockSound`).
 */

type Ctx = BaseAudioContext

interface Note {
  at: number
  freq: number
  /** Seconds until the note has died away. */
  ring: number
  gain: number
}

/** A struck bell: a few sine partials, slightly out of tune with each other, dying away. */
function bell(ctx: Ctx, out: AudioNode, { at, freq, ring, gain }: Note): void {
  const partials: [number, number][] = [
    [1, 1],
    [2, 0.32],
    [3.01, 0.14],
    [4.2, 0.07],
  ]
  for (const [ratio, level] of partials) {
    const osc = ctx.createOscillator()
    const amp = ctx.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq * ratio
    amp.gain.setValueAtTime(0.0001, at)
    amp.gain.exponentialRampToValueAtTime(gain * level, at + 0.006)
    amp.gain.exponentialRampToValueAtTime(0.0001, at + ring / Math.sqrt(ratio))
    osc.connect(amp).connect(out)
    osc.start(at)
    osc.stop(at + ring + 0.05)
  }
}

/** A held note with a soft start and end. */
function pad(ctx: Ctx, out: AudioNode, type: OscillatorType, freq: number, at: number, hold: number, gain: number): void {
  const osc = ctx.createOscillator()
  const amp = ctx.createGain()
  osc.type = type
  osc.frequency.value = freq
  amp.gain.setValueAtTime(0, at)
  amp.gain.linearRampToValueAtTime(gain, at + 0.03)
  amp.gain.setValueAtTime(gain, at + hold)
  amp.gain.linearRampToValueAtTime(0, at + hold + 0.06)
  osc.connect(amp).connect(out)
  osc.start(at)
  osc.stop(at + hold + 0.1)
}

function noise(ctx: Ctx, seconds: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
  return buffer
}

/** One shake of sleigh bells: a short burst of very bright noise. */
function jingle(ctx: Ctx, out: AudioNode, source: AudioBuffer, at: number, gain: number): void {
  const src = ctx.createBufferSource()
  const band = ctx.createBiquadFilter()
  const amp = ctx.createGain()
  src.buffer = source
  band.type = 'bandpass'
  band.frequency.value = 7600
  band.Q.value = 1.4
  amp.gain.setValueAtTime(0.0001, at)
  amp.gain.exponentialRampToValueAtTime(gain, at + 0.004)
  amp.gain.exponentialRampToValueAtTime(0.0001, at + 0.11)
  src.connect(band).connect(amp).connect(out)
  src.start(at)
  src.stop(at + 0.14)
}

/** Two-tone klaxon, eight beats. */
function alarm(ctx: Ctx, out: AudioNode, t: number): number {
  const soften = ctx.createBiquadFilter()
  soften.type = 'lowpass'
  soften.frequency.value = 2400
  soften.connect(out)
  const beat = 0.38
  for (let i = 0; i < 8; i++) {
    const freq = i % 2 === 0 ? 880 : 622
    pad(ctx, soften, 'sawtooth', freq, t + i * beat, beat - 0.07, 0.3)
    pad(ctx, soften, 'square', freq / 2, t + i * beat, beat - 0.07, 0.12)
  }
  return 8 * beat
}

/** Ding-DING: the build went green. */
function pass(ctx: Ctx, out: AudioNode, t: number): number {
  bell(ctx, out, { at: t, freq: 987.77, ring: 0.5, gain: 0.34 })
  bell(ctx, out, { at: t + 0.14, freq: 1318.51, ring: 1.1, gain: 0.42 })
  return 1.3
}

/** A run up the scale, a short fanfare of our own, a held chord, and sleigh bells throughout. */
function celebrate(ctx: Ctx, out: AudioNode, t: number): number {
  const run = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093]
  run.forEach((freq, i) => bell(ctx, out, { at: t + i * 0.075, freq, ring: 0.7, gain: 0.22 }))

  const fanfare: [number, number, number][] = [
    [0.62, 783.99, 0.5],
    [0.82, 783.99, 0.5],
    [1.02, 1046.5, 0.9],
    [1.42, 1318.51, 0.9],
    [1.82, 1567.98, 2.6],
  ]
  for (const [at, freq, ring] of fanfare) bell(ctx, out, { at: t + at, freq, ring, gain: 0.36 })

  const warm = ctx.createBiquadFilter()
  warm.type = 'lowpass'
  warm.frequency.value = 1500
  warm.connect(out)
  for (const freq of [130.81, 261.63, 329.63, 392, 523.25]) {
    const osc = ctx.createOscillator()
    const amp = ctx.createGain()
    osc.type = 'sawtooth'
    osc.frequency.value = freq
    amp.gain.setValueAtTime(0, t + 1.8)
    amp.gain.linearRampToValueAtTime(0.075, t + 1.9)
    amp.gain.setValueAtTime(0.075, t + 3.2)
    amp.gain.linearRampToValueAtTime(0, t + 4.8)
    osc.connect(amp).connect(warm)
    osc.start(t + 1.8)
    osc.stop(t + 4.9)
  }

  const shaker = noise(ctx, 0.2)
  for (let i = 0; i < 22; i++) jingle(ctx, out, shaker, t + 0.6 + i * 0.15, i % 2 === 0 ? 0.26 : 0.15)

  return 4.9
}

/** Schedules one sound into `out`, starting at time `t`. Returns its length in seconds. */
export function schedule(name: SoundName, ctx: Ctx, out: AudioNode, t: number): number {
  if (name === 'alarm') return alarm(ctx, out, t)
  if (name === 'pass') return pass(ctx, out, t)
  return celebrate(ctx, out, t)
}

// ───────────────────────── the live player ─────────────────────────

/** `off`: this browser cannot, or `?sound=off`. `locked`: waiting for a click. */
export type SoundStatus = 'off' | 'locked' | 'on' | 'muted'

type AudioCtor = typeof AudioContext
const Ctor: AudioCtor | undefined =
  typeof window === 'undefined'
    ? undefined
    : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)

const disabled = typeof location !== 'undefined' && new URLSearchParams(location.search).get('sound') === 'off'

let ctx: AudioContext | null = null
let master: AudioNode | null = null
let muted = false
const listeners = new Set<() => void>()

export function soundStatus(): SoundStatus {
  if (!Ctor || disabled) return 'off'
  if (!ctx || ctx.state !== 'running') return 'locked'
  return muted ? 'muted' : 'on'
}

export function onSoundChange(listener: () => void): void {
  listeners.add(listener)
}

function changed(): void {
  for (const listener of listeners) listener()
}

/** Call from a click or key press. Plays the pass chime the first time, as a sound check. */
export function unlockSound(): void {
  if (!Ctor || disabled) return
  try {
    if (!ctx) {
      ctx = new Ctor()
      const level = ctx.createGain()
      const limit = ctx.createDynamicsCompressor()
      level.gain.value = 0.9
      level.connect(limit).connect(ctx.destination)
      master = level
      ctx.addEventListener('statechange', changed)
    }
    if (ctx.state === 'running') return
    const context = ctx
    void context.resume().then(() => {
      changed()
      play('pass')
    })
  } catch {
    // No sound on this machine. The show goes on without it.
  }
}

export function play(name: SoundName): void {
  if (!ctx || !master || muted || ctx.state !== 'running') return
  try {
    schedule(name, ctx, master, ctx.currentTime + 0.03)
  } catch {
    // A sound that fails must never take the screen down with it.
  }
}

export function toggleMute(): void {
  muted = !muted
  changed()
}
