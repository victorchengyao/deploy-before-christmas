import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Tally } from './tally.ts'
import { TapLimiter } from './ratelimit.ts'

test('the option with the most votes wins', () => {
  const t = new Tally()
  t.move(null, 0, 1)
  t.move(null, 2, 2)
  t.move(null, 2, 3)
  assert.deepEqual(t.counts, [1, 0, 2])
  assert.equal(t.leader(), 2)
})

test('a tie goes to the option that reached that count first', () => {
  const t = new Tally()
  t.move(null, 1, 10) // B reaches 1 first
  t.move(null, 0, 20) // A reaches 1 later
  assert.equal(t.leader(), 1)
})

test('changing a vote moves it between options', () => {
  const t = new Tally()
  t.move(null, 0, 1)
  t.move(0, 1, 2)
  assert.deepEqual(t.counts, [0, 1, 0])
})

test('after vote changes, a tie is judged by when each option reached its final count', () => {
  const t = new Tally()
  // A climbs to 2 early.
  t.move(null, 0, 1)
  t.move(null, 0, 2)
  // B gets one vote, then one voter defects from A to B: A=1, B=2 at t=4.
  t.move(null, 1, 3)
  t.move(0, 1, 4)
  // A gets back to 2 at t=5, later than B did.
  t.move(null, 0, 5)
  assert.deepEqual(t.counts, [2, 2, 0])
  assert.equal(t.leader(), 1)
})

test('with no votes at all the first option wins', () => {
  assert.equal(new Tally().leader(), 0)
})

test('a tally survives a round trip through JSON', () => {
  const t = new Tally()
  t.move(null, 1, 10)
  t.move(null, 0, 20)
  const copy = Tally.from(JSON.parse(JSON.stringify(t.toJSON())))
  assert.deepEqual(copy.counts, [1, 1, 0])
  assert.equal(copy.leader(), 1)
})

test('at most 15 taps are counted per device per second', () => {
  const l = new TapLimiter(15)
  assert.equal(l.take(10, 1000), 10)
  assert.equal(l.take(10, 1500), 5)
  assert.equal(l.take(10, 1900), 0)
})

test('the tap allowance comes back in the next second', () => {
  const l = new TapLimiter(15)
  l.take(15, 1000)
  assert.equal(l.take(4, 2000), 4)
})

test('nonsense tap counts are not counted', () => {
  const l = new TapLimiter(15)
  assert.equal(l.take(-3, 1000), 0)
  assert.equal(l.take(Number.NaN, 1000), 0)
  assert.equal(l.take(2.7, 1000), 2)
})
