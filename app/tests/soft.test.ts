import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SoftPair, type Vec3 } from '../src/lib/soft.ts'

const CENTRES: [Vec3, Vec3] = [[-0.075, 0, 0.082], [0.075, 0, 0.082]]

test('ring at about 2 Hz, die out, stay within their travel and never pass through each other', () => {
  const soft = new SoftPair(CENTRES), dt = 1 / 240
  soft.masses[0].v[1] = 0.1
  let crossings = 0, before = 0
  for (let i = 0; i < 480; i++) {
    soft.advance(dt)
    const y = soft.masses[0].x[1]
    if (before < 0 && y >= 0) crossings++
    before = y
  }
  assert.ok(crossings >= 3 && crossings <= 4, `${crossings} upward crossings in 2 s`)
  for (let i = 0; i < 2400; i++) soft.advance(dt)
  assert.ok(Math.hypot(...soft.masses[0].x) < 1e-4)

  const gap = Math.hypot(...CENTRES[0].map((c, i) => c - CENTRES[1][i]))
  let pressed = 0
  for (let i = 0; i < 2400; i++) {
    if (i % 60 === 0) [soft.masses[0].v[0], soft.masses[1].v[0]] = [3, -3]
    soft.advance(dt)
    pressed = Math.max(pressed, soft.press)
    assert.ok(soft.separate() > gap - 0.015 - 0.022 - 1e-3)
    for (const m of soft.masses) assert.ok(Math.hypot(...m.x) < 0.0465 && m.x[2] >= -0.008 && Math.hypot(...m.y) < 0.0121)
  }
  assert.ok(pressed > 0.01)
  // the squash keeps the volume
  const { turn: t } = soft.poses()[0]
  const volume = t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6])
  assert.ok(Math.abs(volume - 1) < 1e-9)
})

test('one mass alone swings without contact; the sliders change pull and brake', () => {
  const swing = (factors = {}) => {
    const soft = Object.assign(new SoftPair([[0, 0, 0]]), factors)
    soft.masses[0].v[0] = 0.5
    let far = 0
    for (let i = 0; i < 480; i++) {
      soft.advance(1 / 240)
      assert.equal(soft.press, 0)
      far = Math.max(far, soft.masses[0].x[0])
    }
    return [far, Math.hypot(...soft.masses[0].x)]
  }
  const [far, left] = swing()
  assert.ok(far > 0.02 && far < 0.0456)
  assert.ok(swing({ stiffness: 2 })[0] < far)
  assert.ok(swing({ damping: 2 })[1] < left)
})
