// The clothes of 3D characters: fitting (clothFit.ts), quality levels and pacing. The solver itself is tested on the CPU
// on the branch feature/soft-textile.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { cross, MAX_STEPS, packStep, touch } from '../src/lib/cloth.ts'
import { cover, Drape, hold, loose, oneSided, pieces, reduce, weld } from '../src/lib/clothFit.ts'
import { Pacer, type Timed } from '../src/lib/clothPace.ts'
import { LEVELS, Quality, stepsOf } from '../src/lib/clothQuality.ts'
import { leg, skirt } from './fixtures/skirt.ts'

/** Random numbers from 0 to 1, the same every time. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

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

test('fitting: seams closed, the lining gone, a piece with three triangles at an edge turned down, vertices kept in number', () => {
  const { points, tris, outside } = skirt(), whole = weld(points, tris), one = oneSided(whole, leg.flat())
  assert.equal(whole.points.length / 3, 2 * outside)
  // the rim goes with the lining
  assert.equal(one.points.length / 3, outside)
  assert.ok(one.points.every((_, i) => i % 3 || Math.hypot(one.points[i], one.points[i + 2]) > 0.1199))
  one.from.forEach((v, i) => assert.ok(Math.abs(points[3 * v] - one.points[3 * i]) < 1e-5))

  const fin = [0.5, 0, 0, 0.5, 0.3, 0, 0.7, 0, 0, 0.3, 0, 0, 0.5, 0, 0.2], start = one.points.length / 3
  const found = pieces({ points: Float64Array.from([...one.points, ...fin]), faces: Uint32Array.from([...one.faces, ...[0, 1, 2, 0, 1, 3, 0, 1, 4].map((v) => start + v)]), from: new Uint32Array(start + 5) })
  assert.deepEqual([found.taken, found.rejected, found.points.length / 3], [1, 1, outside])

  const held = Float64Array.from({ length: outside }, (_, i) => hold(one.points[3 * i + 1], 0.25, 0.1)), low = loose(one, held)
  assert.ok(low.points.length < one.points.length && low.points.some((y, i) => i % 3 === 1 && y > 0.25))
  // fewer vertices: still one sheet with a border at the waist and one at the hem, no triangle turned over or a sliver
  const small = reduce(one, 100), edges = new Map<string, number>()
  assert.ok(small.points.length / 3 <= 100 && small.points.length / 3 > 40, `${small.points.length / 3}`)
  for (let t = 0; t < small.faces.length; t += 3) {
    const f = small.faces.subarray(t, t + 3), [a, b, c] = [...f].map((v) => [...small.points.subarray(3 * v, 3 * v + 3)])
    const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]])
    assert.ok(n[0] * (a[0] + b[0] + c[0]) + n[2] * (a[2] + b[2] + c[2]) > 0)
    for (let k = 0; k < 3; k++) edges.set([f[k], f[(k + 1) % 3]].sort().join(), (edges.get([f[k], f[(k + 1) % 3]].sort().join()) ?? 0) + 1)
  }
  assert.ok([...edges.values()].every((n) => n <= 2))
  const ends = new Set([...edges].filter(([, n]) => n === 1).flatMap(([key]) => key.split(',').map((v) => small.points[3 * +v + 1])))
  assert.deepEqual([...ends].map((y) => +y.toFixed(3)).sort(), [0, 0.3])
})

test('ellipsoids around skin hold all of it and little more', () => {
  const body = cover(leg, [0, 1, 0]), step = packStep(body, body, [0, 0, 0], 1, 'fallback')
  assert.ok(body.length >= 4)
  for (const p of leg) assert.ok(Math.min(...body.map((_, s) => touch(step, s, p).distance)) < 0)
  // 1.2 cm outside the skin is outside every ellipsoid
  for (const [x, y, z] of leg) assert.ok(body.every((_, s) => touch(step, s, [1.12 * x, y, 1.12 * z]).distance > 0))
})

test('the drawn garment is where it was at rest, and turns and moves with the cloth', () => {
  const { points, tris } = skirt(), one = oneSided(weld(points, tris), leg.flat()), drape = new Drape(one), hung = drape.hang(points)
  const at = (i: number) => hung[i].ids.reduce((s, b, k) => s.addScaledVector(new Vector3(...hung[i].at).applyMatrix4(drape.bones[b].matrixWorld), hung[i].share[k]), new Vector3())
  drape.set(one.points)
  // the lining is drawn a little deeper, nothing else moves
  hung.forEach((_, i) => assert.ok(at(i).distanceTo(new Vector3().fromArray(points, 3 * i)) < 0.0016))
  const before = hung.map((_, i) => at(i))
  // a quarter turn about z, then a metre along x
  drape.set(one.points.map((_, i) => [1 - one.points[i + 1], one.points[i - 1], one.points[i]][i % 3]))
  before.forEach((p, i) => assert.ok(at(i).distanceTo(new Vector3(1 - p.y, p.x, p.z)) < 1e-5))
  assert.ok(new Vector3(0, 1, 0).transformDirection(drape.bones[5].matrixWorld).distanceTo(new Vector3(-1, 0, 0)) < 1e-5)
})

// ---- pacing with motion that is only known up to now

/** Ten seconds at `fps` with a solver that takes `ms` per update; its cloth is the time it belongs to. */
async function paced(fps: number, ms: number) {
  let now = 0
  const due: { at: number; done: () => void }[] = []
  const solver = { solve: (steps: Float32Array[]) => new Promise((done) => due.push({ at: now + ms / 1000, done: () => done({ x: steps.at(-1), trail: steps, milliseconds: ms }) })) }
  const resets: number[] = []
  const pacer: Pacer<Timed> = new Pacer({}, (_, time) => ({ step: Float32Array.of(time), moment: {} }), (time) => { resets.push(time); return { x: Float32Array.of(time) } })
  pacer.known = 0
  Object.assign(pacer, { solver, ready: true })
  pacer.restart()
  let [worst, late, far] = [0, 0, 0]
  for (let frame = 1; frame <= 10 * fps; frame++) {
    now = frame / fps
    for (const d of due.splice(0).filter((d) => d.at > now || void d.done())) due.push(d)
    await new Promise(setImmediate)
    pacer.known = now
    const [a, b, t] = pacer.tick(1000 / fps)
    if (now < 1) continue
    if (pacer.shown > b.time) late++
    else worst = Math.max(worst, Math.abs(a.x![0] + t * (b.x![0] - a.x![0]) - pacer.shown))
    far = Math.max(far, now - pacer.shown)
  }
  return { worst, late: late / (9 * fps), far, resets: resets.length, level: pacer.level }
}

test('cloth drawn at any moment belongs to it, a little behind the animation, at every frame rate', async () => {
  for (const [fps, ms] of [[60, 9], [30, 9], [47, 12], [144, 9]]) {
    const { worst, late, far, resets, level } = await paced(fps, ms)
    assert.ok(worst < 1e-3 && late < 0.02, `${fps} fps: off by ${worst} s, ${late} late`)
    assert.ok(far < 2.5 / level.rate, `${far} s behind`)
    assert.equal(resets, 1)
  }
})

test('a solver that is far too slow never slows the figure down', async () => {
  const { far, late, resets } = await paced(60, 60)
  assert.ok(far < 0.09 && late > 0.5 && resets > 5, `${far} s behind, ${late} late, ${resets} restarts`)
})
