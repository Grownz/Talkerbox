import assert from 'node:assert/strict'
import { test } from 'node:test'
import { STAGES, advance, stageLine } from '../src/lib/importBar.ts'

test('the bar creeps towards the end of its step, never past it and never back', () => {
  let p = 0
  for (let i = 0; i < 1000; i++) p = advance(p, 'read', 0.1)
  assert.ok(p > 0.6 && p <= STAGES.read.to, `${p}`)
  assert.equal(advance(0.9, 'read', 1), 0.9)
  assert.equal(advance(0.3, 'read', -5), 0.3)
  assert.ok(advance(p, 'done', 1) > 0.999)
})

test('the lines of a step take turns', () => {
  assert.equal(stageLine('melt', 0), STAGES.melt.lines[0])
  assert.equal(stageLine('melt', 2.7), STAGES.melt.lines[1])
  assert.equal(stageLine('melt', 2.6 * 3), STAGES.melt.lines[0])
  assert.equal(stageLine('store', 100), STAGES.store.lines[0])
})
