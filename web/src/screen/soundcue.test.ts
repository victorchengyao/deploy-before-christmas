import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CueRef } from '../../../shared/protocol.ts'
import { soundFor, type Moment } from './soundcue.ts'

const at = (cueIndex: number, cue: CueRef): Moment => ({ cueIndex, cue })

const open0 = at(2, { id: 'vote:0:open', phase: 'vote', sub: 'open', round: 0 })
const reveal0 = at(3, { id: 'vote:0:reveal', phase: 'vote', sub: 'reveal', round: 0 })
const passed0 = at(4, { id: 'vote:0:passed', phase: 'vote', sub: 'passed', round: 0 })
const open1 = at(5, { id: 'vote:1:open', phase: 'vote', sub: 'open', round: 1 })
const escape = at(14, { id: 'escape', phase: 'escape' })
const hunt = at(15, { id: 'potato:0:run', phase: 'potato', sub: 'run', round: 0 })
const charge = at(23, { id: 'lights:charge', phase: 'lights', sub: 'charge' })
const deployed = at(24, { id: 'deployed', phase: 'deployed' })

test('a bug turning green plays the pass sound', () => {
  assert.equal(soundFor(reveal0, passed0), 'pass')
})

test('the alarm cue plays the alarm', () => {
  assert.equal(soundFor(passed0, escape), 'alarm')
})

test('reaching DEPLOYED plays the celebration', () => {
  assert.equal(soundFor(charge, deployed), 'celebrate')
})

test('a jump straight to a cue still plays its sound', () => {
  assert.equal(soundFor(open0, deployed), 'celebrate')
})

test('other cue changes are silent', () => {
  assert.equal(soundFor(open0, reveal0), null)
  assert.equal(soundFor(passed0, open1), null)
  assert.equal(soundFor(escape, hunt), null)
})

test('a screen that has just loaded stays silent, whatever cue it finds', () => {
  assert.equal(soundFor(null, escape), null)
  assert.equal(soundFor(null, deployed), null)
})

test('live numbers arriving for the same cue do not repeat the sound', () => {
  assert.equal(soundFor(escape, escape), null)
  assert.equal(soundFor(passed0, passed0), null)
})

test('going back is silent', () => {
  assert.equal(soundFor(open1, passed0), null)
  assert.equal(soundFor(hunt, escape), null)
})
