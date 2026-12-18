import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clampVolume, gainOf, notchesOf, stepVolume } from '../src/lib/volume.ts'

test('gain is silent at 0, unity at 100 and quieter than linear in between', () => {
  assert.equal(gainOf(0), 0)
  assert.equal(gainOf(100), 1)
  assert.equal(gainOf(50), 0.25)
  assert.equal(gainOf(250), 1)
  assert.equal(gainOf(-3), 0)
})

test('a bad stored value means full volume, a valid one is rounded and capped', () => {
  assert.equal(clampVolume(Number.NaN), 100)
  assert.equal(clampVolume(Number.POSITIVE_INFINITY), 100)
  assert.equal(clampVolume(35.4), 35)
  assert.equal(clampVolume(-4), 0)
  assert.equal(clampVolume(900), 100)
})

test('wheel up is louder, mouse notches and touchpad pixels both work, the range is kept', () => {
  assert.equal(notchesOf(-100, 0), 1)
  assert.equal(notchesOf(100, 0), -1)
  assert.equal(notchesOf(-3, 1), 1) // lines
  assert.equal(stepVolume(50, 1), 55)
  assert.equal(stepVolume(98, 1), 100)
  assert.equal(stepVolume(2, -1), 0)
  // Many tiny pixel deltas add up instead of rounding away.
  let v = 50
  for (let i = 0; i < 20; i++) v = stepVolume(v, notchesOf(-10, 0))
  assert.equal(Math.round(v), 60)
})
