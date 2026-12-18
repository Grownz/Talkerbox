import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DRAG_GAP, MAX_PUSH, MoveImpulse } from '../src/lib/moveImpulse.ts'

const SIZE = 600
/** Drags along x at `speed` px/s for `ms` from (x, t), one event every 8 ms; returns the pushes and where it ended. */
function drag(m: MoveImpulse, x: number, t: number, speed: number, ms: number, y = 0) {
  const out: ([number, number] | null)[] = []
  for (let u = 8; u <= ms; u += 8) out.push(m.move(x + (speed * u) / 1000, y, t + u, SIZE))
  return { out, x: x + (speed * ms) / 1000, t: t + ms }
}
const sumX = (xs: ([number, number] | null)[]) => xs.reduce((s, p) => s + (p?.[0] ?? 0), 0)

test('starting to drag pushes against the direction, stopping pushes the other way, a steady drag settles', () => {
  const m = new MoveImpulse()
  m.move(0, 0, 0, SIZE)
  const start = drag(m, 0, 0, 1500, 200)
  assert.ok(sumX(start.out) < -0.5, `start ${sumX(start.out)}`)
  const steady = drag(m, start.x, start.t, 1500, 400)
  assert.ok(Math.abs(sumX(steady.out.slice(-20))) < 0.1, 'a steady speed no longer pushes')
  const stop = drag(m, steady.x, steady.t, 0, 200)
  assert.ok(sumX(stop.out) > 0.5, `stop ${sumX(stop.out)}`)
})

test('moving down pushes up, and the push is about the same for any window size', () => {
  const m = new MoveImpulse()
  m.move(0, 0, 0, SIZE)
  const p = m.move(0, 20, 8, SIZE)!
  assert.ok(p[1] < 0 && Math.abs(p[0]) < 1e-9)
  const big = new MoveImpulse()
  big.move(0, 0, 0, 2 * SIZE)
  assert.ok(Math.abs(big.move(0, 20, 8, 2 * SIZE)![1] * 2 - p[1]) < 1e-9, 'a window twice as tall gets half the push')
})

test('a flick is limited, a pause starts a new drag, tiny moves and bad sizes push nothing', () => {
  const m = new MoveImpulse()
  m.move(0, 0, 0, SIZE)
  const p = m.move(5000, -5000, 8, SIZE)!
  assert.deepEqual(p, [-MAX_PUSH, MAX_PUSH])
  assert.equal(m.move(5000, -5000, 8 + DRAG_GAP + 1, SIZE), null, 'first event after a pause only records the position')
  const still = new MoveImpulse()
  still.move(0, 0, 0, SIZE)
  assert.equal(still.move(0, 0, 8, SIZE), null)
  assert.equal(still.move(1, 0, 16, SIZE), null, 'one pixel is below what shows')
  const bad = new MoveImpulse()
  bad.move(0, 0, 0, 0)
  assert.equal(bad.move(50, 0, 8, 0), null)
})
