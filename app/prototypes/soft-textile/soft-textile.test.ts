import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CpuCloth, MAX_STEPS, packStep, touch } from './cloth.ts'
import { clipping } from './clipping.ts'
import { CENTRES, clearance, deform, garment, REST_POSES, shapes, torso } from './figure.ts'
import { Motion } from './motion.ts'
import { forward, gelu, network, PARAMETERS, random, randomWeights } from './network.ts'
import { LEVELS, Quality, stepsOf } from './quality.ts'
import { SoftPair, type Vec3 } from './soft.ts'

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

test('springs: ring at about 2 Hz, die out, stay within their travel and never pass through each other', () => {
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

/** A GPU on which an update takes `perWork` ms per step and iteration, plus `latency`; returns the level over a minute. */
function drive(perWork: number, latency: number, list = LEVELS.fallback) {
  const q = new Quality(list), seen: number[] = []
  const r = random(2)
  for (let now = 0; now < 60;) {
    const l = q.level, gpu = perWork * stepsOf(l) * (l.iterations + 7) * (0.8 + 0.4 * r()), whole = gpu + latency
    now += Math.max(whole / 1000, 1 / l.rate)
    q.report(gpu, whole, whole > 1500 / l.rate, now)
    seen.push(q.index)
  }
  return { index: q.index, share: q.share(q.index), switches: seen.slice(1).filter((v, i) => v !== seen[i]).length, late: seen.slice(-300) }
}

test('quality: full on a fast GPU, lower but in real time on slow ones, without flapping', () => {
  assert.equal(drive(0.02, 6).index, 0)
  let before = 0
  for (const perWork of [0.05, 0.08, 0.12, 0.16]) {
    const { index, share, switches, late } = drive(perWork, 6)
    assert.ok(share < 0.85, `${perWork}: takes ${share} of its slot`)
    assert.ok(index >= before && switches < 12, `${perWork}: level ${index}, ${switches} switches`)
    assert.ok(new Set(late).size <= 2)
    before = index
  }
  assert.equal(drive(5, 6).index, LEVELS.fallback.length - 1)
  assert.ok(Object.values(LEVELS).flat().every((l) => l.rate >= 30 && stepsOf(l) <= MAX_STEPS))
})
