// Checks to run from the page or the console: GPU against CPU, what the network costs, and how good a setting is.
import { CpuCloth, PHYSICS, type Cloth } from './cloth.ts'
import { clipping } from './clipping.ts'
import { clearance, deform, SHAPE_COUNT, torso } from './figure.ts'
import { GpuCloth } from '../../src/lib/clothGpu.ts'
import { nedo } from './nedo.ts'
import { between, Motion, type Moment } from './motion.ts'
import { network, random, randomWeights, type Network } from './network.ts'
import { stepsOf, type Level, type Setting } from '../../src/lib/clothQuality.ts'

const largest = (a: ArrayLike<number>, b?: ArrayLike<number>) => {
  let most = 0
  for (let i = 0; i < a.length; i++) most = Math.max(most, Math.abs(a[i] - (b ? b[i] : 0)))
  return most
}

/** Same start, same steps on both. Errors relative to the largest value, except positions, which are in metres. */
export async function parity(device: GPUDevice, cloth: Cloth, net: Network | null) {
  const rows: Record<string, unknown>[] = []
  for (const [label, optimiser, weights] of [
    ['fallback', 'fallback', network(randomWeights())], ['random weights', 'nedo', network(randomWeights())],
    ...(net ? [['real weights', 'nedo', net] as const] : []),
  ] as const) for (const [steps, iterations] of [[1, 1], [1, 5], [3, 10]]) {
    const r = random(7), start = cloth.rest.map((v, i) => (cloth.pinned[Math.floor(i / 3)] ? v : v + 0.004 * (r() - 0.5)))
    const motion = new Motion()
    motion.shaking = true
    for (const m of motion.soft.masses) m.v = [0.3, 0.3, 1]
    const packed = Array.from({ length: steps }, () => motion.advance(1 / 60, optimiser))
    const cpu = new CpuCloth(cloth, weights, start), extra = nedo(device, cloth, weights), gpu = await GpuCloth.create(device, cloth, SHAPE_COUNT, extra)
    gpu.reset([0, 0, 0], start)
    for (const p of packed) cpu.step(p, iterations)
    const out = await gpu.solve(packed, iterations), gradient = await gpu.field('gradient'), update = await gpu.field('lastUpdate'), scale = await gpu.read(extra.scale)
    gpu.destroy()
    rows.push({
      label, steps, iterations,
      'position error (m)': largest(cpu.x, out.x),
      'moved (m)': largest(cpu.x, start),
      'gradient error': largest(cpu.gradient, gradient) / largest(cpu.gradient),
      'update error': largest(cpu.lastUpdate, update) / largest(cpu.lastUpdate),
      'log scale error': optimiser === 'nedo' ? largest(cpu.logScale, scale) : 0,
    })
  }
  return rows
}

/**
 * Ten seconds of motion `strength` times as strong as the page's shake and evaluate()'s pushes, with the clipping guard
 * off and on. Counted on the meshes as drawn, at time steps and half way between them. Speeds in m/s, depths in mm.
 */
export async function stress(device: GPUDevice, cloth: Cloth, net: Network, level: Level, strength = 3) {
  const { optimiser, dt, iterations, rate } = level, updates = 10 * rate
  const figure = torso(), body = figure.position.slice(), rows: Record<string, unknown>[] = []
  for (const guard of [false, true]) {
    const gpu = await GpuCloth.create(device, cloth, SHAPE_COUNT, nedo(device, cloth, net)), motion = new Motion(), ms: number[] = [], r = random(11)
    Object.assign(motion, { guard, strength, shaking: true })
    let drawn = 0, clipped = 0, most = 0, deepest = 0, mass = 0, vertex = 0, broken = 0, calm = 0
    let last: Moment | null = null
    for (let frame = 0; frame < updates; frame++) {
      if (frame === 0.8 * updates) motion.shaking = false
      const moments: Moment[] = []
      const steps = Array.from({ length: stepsOf(level) }, (_, s) => {
        // by time steps, so that every level gets the same motion
        const push = frame < 0.8 * updates && (frame * stepsOf(level) + s) % Math.round(0.25 / dt) === 0
        for (const m of push ? motion.soft.masses : []) m.v = [4 * r() - 2, 4 * r() - 2, 1.5].map((v) => v * strength) as Motion['offset']
        for (const m of motion.soft.masses) mass = Math.max(mass, Math.hypot(...m.v))
        const step = motion.advance(dt, optimiser)
        moments.push({ time: frame / rate + (s + 1) * dt, x: null, poses: motion.poses, offset: motion.offset })
        return step
      })
      const { trail, milliseconds } = await gpu.solve(steps, iterations)
      ms.push(milliseconds)
      for (const [s, now] of moments.entries()) {
        now.x = trail[s]
        if (!now.x.every(Number.isFinite)) { broken++; continue }
        // every other step, and half way to it, where the straight line is furthest off
        for (const t of last && s % 2 ? [0.5, 1] : []) {
          const { x, poses, offset } = between(last!, now, t)
          deform(figure.position, figure.skin, poses, body, guard)
          const found = clipping(body, figure.index, x!.map((v, i) => v - offset[i % 3]), cloth.faces)
          drawn++
          if (found.count) clipped++
          most = Math.max(most, found.count)
          deepest = Math.max(deepest, 1000 * found.depth)
        }
        const speed = last ? largest(now.x, last.x!) / dt : 0
        vertex = Math.max(vertex, speed)
        if (frame >= 0.95 * updates) calm = Math.max(calm, speed)
        last = now
      }
    }
    gpu.destroy()
    rows.push({ guard, rate, iterations, 'drawn states': drawn, 'of them clipping': clipped, 'most body vertices': most, 'deepest (mm)': deepest, 'GPU ms per update': median(ms), 'fastest mass': mass, 'fastest cloth vertex': vertex, 'after 2 s of rest': calm, 'broken steps': broken })
  }
  return rows
}

const median = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]

/** Cost of one iteration in milliseconds, and how many fit into a 60 fps frame. The weights do not change it. */
export async function cost(device: GPUDevice, cloth: Cloth) {
  const gpu = await GpuCloth.create(device, cloth, SHAPE_COUNT, nedo(device, cloth, network(randomWeights()))), rows: Record<string, unknown>[] = []
  for (const optimiser of ['fallback', 'nedo'] as const) {
    const motion = new Motion(), step = motion.advance(1 / 300, optimiser), gpuMs: number[] = [], wallMs: number[] = []
    for (let i = 0; i < 25; i++) {
      const began = performance.now()
      gpuMs.push((await gpu.solve(Array(5).fill(step), 30)).milliseconds)
      wallMs.push(performance.now() - began)
    }
    const one = median(gpuMs) / 150
    rows.push({
      optimiser, 'GPU ms for 5 steps x 30': median(gpuMs), 'wall ms': median(wallMs), 'ms per iteration': one,
      'iterations per frame, whole 16.7 ms': Math.floor(1000 / 60 / one), 'iterations per frame, 8 ms': Math.floor(8 / one),
    })
  }
  gpu.destroy()
  return rows
}

/** Ten seconds of the same scripted motion: rest, shaking, hard pushes against both masses, rest. */
async function record(device: GPUDevice, cloth: Cloth, net: Network, { optimiser, dt, iterations }: Setting) {
  const gpu = await GpuCloth.create(device, cloth, SHAPE_COUNT, nedo(device, cloth, net)), motion = new Motion(), perFrame = Math.round(1 / 60 / dt)
  const frames: Float32Array[] = [], bodies: { poses: Motion['poses']; offset: Motion['offset'] }[] = [], ms: number[] = [], residual: number[] = []
  let fastest = 0
  for (let frame = 0; frame < 600; frame++) {
    motion.shaking = frame >= 90 && frame < 270
    if (frame >= 300 && frame < 450 && frame % 25 === 0) motion.soft.masses.forEach((m, i) => { m.v = [i ? -1.5 : 1.5, (frame / 25) % 2 ? 1.5 : -1.5, 1] })
    const steps = Array.from({ length: perFrame }, () => motion.advance(dt, optimiser))
    for (const m of motion.soft.masses) fastest = Math.max(fastest, Math.hypot(...m.v))
    // one step per submission would be slow; long reference runs are split so that no submission takes too long
    let out!: Awaited<ReturnType<GpuCloth['solve']>>, time = 0
    for (const chunk of iterations > 100 ? steps.map((s) => [s]) : [steps]) time += (out = await gpu.solve(chunk, iterations)).milliseconds
    frames.push(out.x)
    bodies.push({ poses: motion.poses, offset: motion.offset })
    ms.push(time)
    residual.push(Math.hypot(...await gpu.field('gradient')))
  }
  gpu.destroy()
  return { frames, bodies, ms, residual, fastest }
}

export type Recording = Awaited<ReturnType<typeof record>>
/** Close to converged: small steps and many iterations of the fallback. */
export const reference = (device: GPUDevice, cloth: Cloth, net: Network) => record(device, cloth, net, { optimiser: 'fallback', dt: 1 / 300, iterations: 400 })

/** How a setting does on the scripted motion, in millimetres and percent. */
export async function evaluate(device: GPUDevice, cloth: Cloth, net: Network, setting: Setting, against: Recording) {
  const run = await record(device, cloth, net, setting), weight = PHYSICS.gravity * Math.hypot(...cloth.mass)
  const length = (x: ArrayLike<number>, e: number) => Math.hypot(...[0, 1, 2].map((a) => x[3 * cloth.edges[e] + a] - x[3 * cloth.edges[e + 1] + a]))
  const rest = Array.from({ length: cloth.edges.length / 2 }, (_, i) => length(cloth.rest, 2 * i))
  let broken = 0, deepest = 0, stretch = 0, restless = 0
  const off: number[] = [], stretches: number[] = [], deepFrames: number[] = []
  run.frames.forEach((x, frame) => {
    if (!x.every(Number.isFinite)) { broken++; return }
    const depth = -1000 * clearance(x, run.bodies[frame].poses, run.bodies[frame].offset)
    deepest = Math.max(deepest, depth)
    if (depth > 0) deepFrames.push(frame)
    const s = Math.max(...rest.map((l, i) => length(x, 2 * i) / l))
    stretch = Math.max(stretch, s)
    stretches.push(s)
    let sum = 0
    for (let i = 0; i < x.length; i++) sum += (x[i] - against.frames[frame][i]) ** 2
    off.push(1000 * Math.sqrt(sum / cloth.count))
    if (frame >= 570) for (let i = 0; i < x.length; i++) restless = Math.max(restless, Math.abs(x[i] - run.frames[frame - 1][i]) * 60000)
  })
  const mean = (v: number[]) => v.reduce((s, a) => s + a, 0) / v.length
  return {
    ...setting, dt: `1/${Math.round(1 / setting.dt)}`, 'broken frames': broken,
    'GPU ms per frame': median([...run.ms]), 'GPU ms p95': [...run.ms].sort((a, b) => a - b)[570],
    'residual / weight': median(run.residual.slice(90, 450)) / weight, 'residual at rest': median(run.residual.slice(570)) / weight,
    'off reference (mm)': mean(off), 'worst off (mm)': Math.max(...off),
    'inside body (mm)': Math.max(deepest, 0), 'frames inside': deepFrames.length,
    'worst edge stretch (%)': 100 * (stretch - 1), 'median edge stretch (%)': 100 * (median(stretches) - 1),
    'fastest vertex at the end (mm/s)': restless, 'fastest mass (m/s)': run.fastest,
  }
}
