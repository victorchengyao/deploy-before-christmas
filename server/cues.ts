import type { Cue } from '../shared/protocol.ts'
import type { ShowConfig } from '../show.config.ts'

/** Builds the running order of the show from the config. */
export function buildCues(cfg: ShowConfig): Cue[] {
  const cues: Cue[] = []

  const add = (cue: Omit<Cue, 'hint' | 'group'> & { group?: string }, genericHint?: string) => {
    const hint = cfg.hints[cue.id] ?? (genericHint ? cfg.hints[genericHint] : undefined) ?? ''
    cues.push({ ...cue, group: cue.group ?? cue.id, hint })
  }

  add({ id: 'lobby', phase: 'lobby', label: 'Lobby · Join' })
  add({ id: 'warmup', phase: 'warmup', label: 'Warm-up · Tap test' })

  cfg.bugs.forEach((_, r) => {
    const group = `vote:${r}`
    const n = r + 1
    add({ id: `vote:${r}:open`, phase: 'vote', sub: 'open', round: r, group, label: `Bug ${n} · Vote` }, 'vote:open')
    add({ id: `vote:${r}:reveal`, phase: 'vote', sub: 'reveal', round: r, group, label: `Bug ${n} · Result` }, 'vote:reveal')
    add({ id: `vote:${r}:passed`, phase: 'vote', sub: 'passed', round: r, group, label: `Bug ${n} · Passed` }, 'vote:passed')
  })

  add({ id: 'escape', phase: 'escape', label: 'Alarm · Bug escaped' })

  cfg.potato.rounds.forEach((round, r) => {
    const group = `potato:${r}`
    const what = `${round.bugs} bug${round.bugs === 1 ? '' : 's'}, ${round.seconds}s`
    add({ id: `potato:${r}:run`, phase: 'potato', sub: 'run', round: r, group, label: `Bug hunt ${r + 1} · Run (${what})` }, 'potato:run')
    add({ id: `potato:${r}:done`, phase: 'potato', sub: 'done', round: r, group, label: `Bug hunt ${r + 1} · Captured` }, 'potato:done')
  })

  add({ id: 'interlude', phase: 'interlude', label: 'Interlude · Watch the stage' })

  const lights = [
    ['dark', 'Lights · Blackout'],
    ['red', 'Lights · Team Red'],
    ['green', 'Lights · Team Green'],
    ['charge', 'Lights · Charge'],
  ] as const
  for (const [sub, label] of lights) {
    add({ id: `lights:${sub}`, phase: 'lights', sub, group: 'lights', label })
  }

  add({ id: 'deployed', phase: 'deployed', label: 'Deployed' })

  return cues
}
