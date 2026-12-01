import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SnapshotFile } from './snapshot.ts'

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'dbc-snap-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('what was saved is what a later start loads', async (t) => {
  const dir = tempDir(t)
  const file = new SnapshotFile(dir)
  file.save({ cue: 3 })
  await file.idle()
  assert.deepEqual(new SnapshotFile(dir).load(), { cue: 3 })
})

test('with nothing on disk there is nothing to load', (t) => {
  assert.equal(new SnapshotFile(tempDir(t)).load(), null)
})

test('a damaged file loads as nothing instead of stopping the server', (t) => {
  const dir = tempDir(t)
  writeFileSync(join(dir, 'snapshot.json'), '{"cue": 3, "dev')
  assert.equal(new SnapshotFile(dir).load(), null)
})

test('when saves pile up, the newest one is what ends up on disk', async (t) => {
  const dir = tempDir(t)
  const file = new SnapshotFile(dir)
  for (let n = 1; n <= 50; n++) file.save({ n })
  await file.idle()
  assert.deepEqual(file.load(), { n: 50 })
})

test('the final save wins over a write that was still in flight', async (t) => {
  const dir = tempDir(t)
  const file = new SnapshotFile(dir)
  file.save({ state: 'older', padding: 'x'.repeat(200_000) })
  file.finish({ state: 'final' })
  await file.idle()
  assert.deepEqual(file.load(), { state: 'final' })
})

test('nothing is written after the final save', async (t) => {
  const dir = tempDir(t)
  const file = new SnapshotFile(dir)
  file.finish({ state: 'final' })
  file.save({ state: 'too late' })
  await file.idle()
  assert.deepEqual(file.load(), { state: 'final' })
})

test('no temporary files are left behind', async (t) => {
  const dir = tempDir(t)
  const file = new SnapshotFile(dir)
  file.save({ n: 1 })
  file.finish({ n: 2 })
  await file.idle()
  assert.deepEqual(readdirSync(dir), ['snapshot.json'])
})
