import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCloth, CpuCloth, insets, packStep, touch, type Shape } from './cloth.ts'
import { clipping } from './clipping.ts'
import { clearance, deform, garment, REST_POSES, shapes, torso } from './figure.ts'
import { Motion } from './motion.ts'
import { cover, hold, oneSided, weld } from '../../src/lib/clothFit.ts'
import { leg, skirt } from '../../tests/fixtures/skirt.ts'
import { forward, gelu, network, PARAMETERS, random, randomWeights } from './network.ts'
import type { Vec3 } from '../../src/lib/soft.ts'

const cloth = garment()
const rest = shapes(REST_POSES, [0, 0, 0])

test('gradient matches finite differences of the energy, with stretching, bending, contact and friction active', () => {
  const r = random(3), dt = 1 / 300, sim = new CpuCloth(cloth)
  // push the body into the cloth sideways, so that contacts carry load and slip
  const pushed = shapes(REST_POSES.map((p) => ({ ...p, move: [0.004, 0.002, 0.012] as Vec3 })), [0, 0, 0])
  sim.prepare(packStep(rest, pushed, [0, 0, 0], dt, 'fallback'))
  const x = sim.x.map((v) => v + 0.003 * (r() - 0.5)), { gradient } = sim.evaluate(x)
  let touching = 0, worst = 0
  const biggest = Math.max(...gradient.map(Math.abs))
  for (let i = 0; i < x.length; i++) {
    const h = 1e-6, up = x.slice(), down = x.slice()
    up[i] += h
    down[i] -= h
    worst = Math.max(worst, Math.abs((sim.energy(up, x) - sim.energy(down, x)) / (2 * h) - gradient[i]))
  }
  for (let i = 0; i < cloth.count; i++) if (rest.some((_, s) => touch(packStep(rest, pushed, [0, 0, 0], dt, 'fallback'), s, [...x.subarray(3 * i, 3 * i + 3)] as Vec3).distance < 0.002)) touching++
  assert.ok(touching > 5, `${touching} vertices touch`)
  assert.ok(worst < 1e-5 * biggest, `error ${worst} of ${biggest}`)
})

test('resting cloth has no elastic force and starts clear of the body', () => {
  const sim = new CpuCloth(cloth)
  sim.prepare(packStep(rest, rest, [0, 0, 0], 1 / 300, 'fallback'))
  const { gradient } = sim.evaluate(cloth.rest)
  cloth.mass.forEach((m, i) => { gradient[3 * i + 1] -= 9.81 * m })
  // the rest shape is folded across its hinges, so only bending (rest angle 0 in NeDO) is left
  assert.ok(Math.max(...gradient.map(Math.abs)) < 0.01)
  assert.ok(clearance(cloth.rest, REST_POSES, [0, 0, 0]) > 0.002)
})

test('the fallback optimiser keeps the cloth on the body and lowers the residual', () => {
  const sim = new CpuCloth(cloth), step = packStep(rest, rest, [0, 0, 0], 1 / 60, 'fallback')
  for (let i = 0; i < 20; i++) sim.step(step, 30)
  const rms = () => Math.hypot(...sim.gradient) / Math.sqrt(sim.gradient.length)
  sim.prepare(step)
  sim.iterate(false)
  const first = rms()
  for (let i = 0; i < 30; i++) sim.iterate(false)
  assert.ok(rms() < 0.1 * first, `${first} to ${rms()}`)
  assert.ok(clearance(sim.x, REST_POSES, [0, 0, 0]) > 0)
})

test('network: size, output shapes and ranges, pins stay, history persists', () => {
  assert.equal(PARAMETERS, 113574)
  assert.throws(() => network(new Float32Array(5)))
  for (const [x, y] of [[0, 0], [1, 0.8413447], [-1, -0.1586553], [0.3, 0.1853734], [-4, -0.0001267]]) assert.ok(Math.abs(gelu(x) - y) < 1e-6, `gelu(${x})`)
  const net = network(randomWeights())
  const out = forward(net, new Float64Array(9 * cloth.count).fill(0.5), cloth.rowPtr, cloth.neighbours)
  assert.equal(out.direction.length, 3 * cloth.count)
  assert.ok(out.direction.every((v) => Math.abs(v) < 1))
  assert.ok(out.scale.length === 3 && out.scale.every((v) => v > -3 && v < 1))
  // equal features everywhere: every vertex must move alike, whatever its number of neighbours
  assert.ok(out.direction.every((v, i) => Math.abs(v - out.direction[i % 3]) < 1e-9))

  const sim = new CpuCloth(cloth, net), offset: Vec3 = [0.01, 0, 0]
  sim.step(packStep(rest, shapes(REST_POSES, offset), offset, 1 / 300, 'nedo'), 2)
  assert.ok(sim.lastUpdate.some((v) => v !== 0) && sim.lastGradient.some((v) => v !== 0))
  assert.notEqual(sim.logScale[0], Math.log(1e-4))
  cloth.pinned.forEach((p, i) => { if (p) assert.ok(Math.abs(sim.x[3 * i] - cloth.rest[3 * i] - 0.01) < 1e-6) })
})

test('clipping guard: skin shows through without it and never with it, at three times the motion', () => {
  const figure = torso(), body = figure.position.slice()
  const run = (guard: boolean) => {
    const motion = new Motion(), sim = new CpuCloth(cloth)
    Object.assign(motion, { guard, strength: 3, shaking: true })
    let frames = 0
    for (let frame = 0; frame < 24; frame++) {
      if (frame % 12 === 6) motion.soft.masses.forEach((m, i) => { m.v = [i ? -6 : 6, frame % 24 === 6 ? 6 : -6, 4.5] })
      for (let i = 0; i < 5; i++) sim.step(motion.advance(1 / 300, 'fallback'), 10)
      deform(figure.position, figure.skin, motion.poses, body, guard)
      if (clipping(body, figure.index, sim.x.map((v, i) => v - motion.offset[i % 3]), cloth.faces).count) frames++
    }
    return frames
  }
  assert.ok(run(false) > 8)
  assert.equal(run(true), 0)
})

test('the counter finds a point pushed through a triangle and reports its depth, and nothing where the cloth is outside', () => {
  // a pyramid of skin with its tip at z = 0.004, cloth at z = 0, both facing z
  const pyramid = (tip: number) => [-0.03, -0.03, -0.03, 0.03, -0.03, -0.03, 0, 0.03, -0.03, 0, 0, tip], index = [0, 1, 3, 1, 2, 3, 2, 0, 3, 0, 2, 1]
  const sheet = (z: number) => [-0.1, -0.1, z, 0.1, -0.1, z, 0, 0.1, z]
  const found = clipping(pyramid(0.004), index, sheet(0), [0, 1, 2])
  assert.equal(found.count, 1)
  assert.ok(Math.abs(found.depth - 0.004) < 5e-4, `${found.depth}`)
  assert.equal(clipping(pyramid(-0.004), index, sheet(0), [0, 1, 2]).count, 0)
  // through the whole body and out again: not under the skin
  assert.equal(clipping(pyramid(-0.025), index, sheet(-0.04), [0, 1, 2]).count, 0)
})

// ---- a real garment

const heights = (points: Float64Array) => Float64Array.from({ length: points.length / 3 }, (_, i) => hold(points[3 * i + 1], 0.25, 0.1))

test('a driven cloth: rests in the shape it was modelled in, follows its pins, stays off a leg that swings out', () => {
  const { points, tris } = skirt(), one = oneSided(weld(points, tris), leg.flat()), held = heights(one.points)
  const worn = buildCloth(one.points, one.faces, Uint8Array.from(held, (h) => (h >= 1 ? 1 : 0)), true), body = cover(leg, [0, 1, 0])
  const moved = (x: number): Shape[] => body.map((s) => ({ c: [s.c[0] + x, s.c[1], s.c[2]], m: s.m }))
  const targets = (x: number) => Array.from({ length: worn.count }, (_, i) => [one.points[3 * i] + x, one.points[3 * i + 1], one.points[3 * i + 2], 3600 * held[i] ** 2]).flat()
  const at = (from: number, to: number, dt: number) => packStep(moved(from), moved(to), [0, 0, 0], dt, 'fallback', true, targets(to))
  worn.inset = insets(worn, at(0, 0, 1))
  const sim = new CpuCloth(worn)
  sim.prepare(at(0, 0, 1 / 300))
  const { gradient } = sim.evaluate(worn.rest)
  worn.mass.forEach((m, i) => { gradient[3 * i + 1] -= 9.81 * m })
  // unlike in the prototype's top, folds do not pull either
  assert.ok(Math.max(...gradient.map(Math.abs)) < 1e-6)

  // the gradient with targets, folds and insets
  const r = random(5), x = sim.x.map((v) => v + 0.003 * (r() - 0.5)), { gradient: g } = sim.evaluate(x), biggest = Math.max(...g.map(Math.abs))
  for (let i = 0; i < x.length; i += 7) {
    const up = x.slice(), down = x.slice()
    up[i] += 1e-6
    down[i] -= 1e-6
    assert.ok(Math.abs((sim.energy(up, x) - sim.energy(down, x)) / 2e-6 - g[i]) < 1e-5 * biggest)
  }

  let [last, near] = [0, Infinity]
  for (let s = 1; s <= 60; s++) {
    const now = 0.04 * Math.sin((s / 60) * 2 * Math.PI * 2)
    const step = at(last, now, 1 / 300)
    sim.step(step, 10)
    for (let i = 0; i < worn.count; i++) for (let k = 0; k < body.length; k++) near = Math.min(near, touch(step, k, [...sim.x.subarray(3 * i, 3 * i + 3)] as Vec3).distance + worn.inset[i * body.length + k])
    last = now
  }
  worn.pinned.forEach((p, i) => { if (p) assert.ok(Math.abs(sim.x[3 * i] - one.points[3 * i] - last) < 1e-6) })
  assert.ok(near > -0.0005, `${near}`)
})
