import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCues } from './cues.ts'
import { config } from '../show.config.ts'

test('the cue list follows the running order of the show', () => {
  const ids = buildCues(config).map((c) => c.id)
  assert.deepEqual(ids, [
    'lobby',
    'warmup',
    'vote:0:open', 'vote:0:reveal', 'vote:0:passed',
    'vote:1:open', 'vote:1:reveal', 'vote:1:passed',
    'vote:2:open', 'vote:2:reveal', 'vote:2:passed',
    'vote:3:open', 'vote:3:reveal', 'vote:3:passed',
    'escape',
    'potato:0:run', 'potato:0:done',
    'potato:1:run', 'potato:1:done',
    'interlude',
    'lights:dark', 'lights:red', 'lights:green', 'lights:charge',
    'deployed',
  ])
})

test('each vote round and each bug-hunt round is its own skip group', () => {
  const cues = buildCues(config)
  const group = (id: string) => cues.find((c) => c.id === id)?.group
  assert.equal(group('vote:1:open'), group('vote:1:passed'))
  assert.notEqual(group('vote:1:passed'), group('vote:2:open'))
  assert.notEqual(group('potato:0:done'), group('potato:1:run'))
  assert.equal(group('lights:dark'), group('lights:charge'))
})

test('a round-specific hint wins over the generic one', () => {
  const cues = buildCues({
    ...config,
    hints: { 'vote:open': 'generic', 'vote:0:open': 'first bug only' },
  })
  const hint = (id: string) => cues.find((c) => c.id === id)?.hint
  assert.equal(hint('vote:0:open'), 'first bug only')
  assert.equal(hint('vote:1:open'), 'generic')
  assert.equal(hint('lobby'), '')
})

test('the number of rounds comes from the config', () => {
  const cues = buildCues({
    ...config,
    bugs: config.bugs.slice(0, 2),
    potato: { ...config.potato, rounds: [{ bugs: 2, seconds: 5 }] },
  })
  assert.equal(cues.filter((c) => c.phase === 'vote').length, 6)
  assert.equal(cues.filter((c) => c.phase === 'potato').length, 2)
})
