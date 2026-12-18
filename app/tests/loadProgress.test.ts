import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadPercent } from '../src/lib/loadProgress.ts'

test('the percentage grows with time, reaches 90 at the expected time and never reaches 100', () => {
  assert.equal(loadPercent(0, 8000), 0)
  assert.equal(loadPercent(4000, 8000), 45)
  assert.equal(loadPercent(8000, 8000), 90)
  let last = 90
  for (const t of [9000, 12000, 20000, 80000]) {
    const p = loadPercent(t, 8000)
    assert.ok(p >= last && p <= 99, `${t}: ${p}`)
    last = p
  }
  assert.equal(loadPercent(-5, 8000), 0)
  assert.equal(loadPercent(100, 0), 99) // a zero estimate must not divide by zero
})
