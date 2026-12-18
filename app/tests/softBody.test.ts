import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Point, SoftParams } from '../src/lib/rig.ts'
import { SOFT_DEFAULTS, SoftChain, softParams } from '../src/lib/softBody.ts'

const hair: SoftParams = { preset: 'hair', ...SOFT_DEFAULTS.hair, segments: 4 }
/** A vertical chain hanging from (x, 0), 100 long. */
const column = (x: number): Point[] => Array.from({ length: 5 }, (_, i) => [x, i * 25])
const tipX = (c: SoftChain) => c.pos[(c.n - 1) * 2]

function run(c: SoftChain, seconds: number, x: number, fps = 60) {
  for (let t = 0; t < seconds; t += 1 / fps) c.step(1 / fps, column(x))
}

test('a chain whose targets stand still stays exactly there', () => {
  const c = new SoftChain(hair, column(10), 100)
  run(c, 2, 10)
  column(10).forEach(([x, y], i) => assert.deepEqual([c.pos[i * 2], c.pos[i * 2 + 1]], [x, y]))
})

test('the tip lags a jump of the root, overshoots, then settles on the target', () => {
  const c = new SoftChain({ ...hair, damping: 0.1, reach: 1 }, column(0), 100)
  run(c, 0.05, 40)
  assert.ok(tipX(c) < 40 && tipX(c) >= 0, `lags: ${tipX(c)}`)
  let peak = 0
  for (let t = 0; t < 3; t += 1 / 60) {
    c.step(1 / 60, column(40))
    peak = Math.max(peak, tipX(c))
  }
  assert.ok(peak > 40, `overshoots: ${peak}`)
  assert.ok(Math.abs(tipX(c) - 40) < 0.5, `settles: ${tipX(c)}`)
})

test('the root is pinned and the tip is floppier than the middle', () => {
  const c = new SoftChain({ ...hair, reach: 1 }, column(0), 100)
  run(c, 0.1, 40)
  assert.equal(c.pos[0], 40)
  const lag = (i: number) => 40 - c.pos[i * 2]
  assert.ok(lag(4) > lag(2) && lag(2) > lag(1), `${lag(1)} ${lag(2)} ${lag(4)}`)
})

test('reach limits the deflection', () => {
  const c2 = new SoftChain({ ...hair, reach: 0.1 }, column(0), 100)
  c2.step(1 / 60, column(300))
  assert.ok(tipX(c2) < 300)
  for (let n = 1; n < c2.n; n++) assert.ok(Math.hypot(c2.pos[n * 2] - 300, c2.pos[n * 2 + 1] - n * 25) <= 10 + 1e-9)
})

test('a kick swings the tip and it settles again; damping settles it sooner', () => {
  const c = new SoftChain({ ...hair, reach: 1 }, column(0), 100)
  c.kick(200, 0)
  c.step(1 / 30, column(0))
  assert.ok(tipX(c) > 1)
  run(c, 4, 0)
  assert.ok(Math.abs(tipX(c)) < 0.5)
  // Swing left over one second after the kick: heavy damping has all but stopped, light damping still moves.
  const late = (damping: number) => {
    const d = new SoftChain({ ...hair, damping, reach: 1 }, column(0), 100)
    d.kick(200, 0)
    let peak = 0
    for (let t = 0; t < 2; t += 1 / 60) {
      d.step(1 / 60, column(0))
      if (t >= 1) peak = Math.max(peak, Math.abs(tipX(d)))
    }
    return peak
  }
  assert.ok(late(0.9) < late(0.1))
})

test('stays finite and bounded for any frame time, including a long stall', () => {
  for (const dt of [1 / 240, 1 / 60, 1 / 10, 0.5, 30]) {
    const c = new SoftChain({ ...hair, stiffness: 1, damping: 0, reach: 1 }, column(0), 100)
    for (let i = 0; i < 200; i++) c.step(dt, column(i % 2 ? 80 : -80))
    assert.ok(c.pos.every((v) => Number.isFinite(v) && Math.abs(v) < 1000), `dt ${dt}`)
  }
})

test('bad input is ignored or rejected, reset drops the swing', () => {
  const c = new SoftChain(hair, column(0), 100)
  c.step(0, column(50))
  c.step(NaN, column(50))
  c.step(0.1, [[1, 1]])
  assert.equal(tipX(c), 0)
  assert.throws(() => new SoftChain(hair, [[0, 0]], 100))
  c.kick(300, 0)
  c.step(0.05, column(0))
  c.reset(column(5))
  assert.equal(tipX(c), 5)
  c.step(0.2, column(5))
  assert.equal(tipX(c), 5)
})

test('a soft part without settings gets the hair preset', () => {
  assert.deepEqual(softParams({}), { preset: 'hair', ...SOFT_DEFAULTS.hair })
  const own: SoftParams = { preset: 'custom', stiffness: 1, damping: 1, reach: 0, segments: 2 }
  assert.equal(softParams({ soft: own }), own)
})
