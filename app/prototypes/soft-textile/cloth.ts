// The "textile" half on the CPU: slow and readable, the reference for the GPU solver of the app (src/lib/clothGpu.ts).
import {
  addAt, at, BULK, cross, dot, DRAG, FALLBACK, GUARD_ROUNDS, HEADER, hinge, len, lin, overlap, PHYSICS, row, SHAPE_FLOATS, SLOPE, sub, touch,
  type Cloth,
} from '../../src/lib/cloth.ts'
import type { Vec3 } from '../../src/lib/soft.ts'
import { forward, INITIAL_LOG_SCALE, MAX_LOG_SCALE, MIN_LOG_SCALE, softClip, type Network } from './network.ts'

export * from '../../src/lib/cloth.ts'

/** touch() for the shape that is closest to `p`. */
export function nearest(step: Float32Array, p: Vec3) {
  // the distance as in touch(), spelled out: this runs for hundreds of points per update
  let best = 0, low = Infinity
  for (let o = HEADER, s = 0; s < step[6]; o += SHAPE_FLOATS, s++) {
    const x = p[0] - step[o + 12], y = p[1] - step[o + 13], z = p[2] - step[o + 14]
    const u = step[o] * x + step[o + 1] * y + step[o + 2] * z, v = step[o + 4] * x + step[o + 5] * y + step[o + 6] * z, w = step[o + 8] * x + step[o + 9] * y + step[o + 10] * z
    const gx = step[o] * u + step[o + 4] * v + step[o + 8] * w, gy = step[o + 1] * u + step[o + 5] * v + step[o + 9] * w, gz = step[o + 2] * u + step[o + 6] * v + step[o + 10] * w
    const k0 = Math.max(Math.sqrt(u * u + v * v + w * w), 1e-6), distance = (k0 * (k0 - 1)) / Math.max(Math.sqrt(gx * gx + gy * gy + gz * gz), 1e-6)
    if (distance < low) [low, best] = [distance, s]
  }
  return touch(step, best, p)
}

// ---- energy

interface Plane { vertex: number; normal: Vec3; level: number; moved: Vec3 }

const contactLoad = (gap: number) => (PHYSICS.stiffness * Math.max(PHYSICS.radius - gap, 0) ** 2) / PHYSICS.radius

function slip(relative: Vec3, normal: Vec3) {
  const tangent = lin(relative, 1, normal, -dot(relative, normal))
  return { tangent, distance: len(tangent) }
}

export class CpuCloth {
  readonly cloth: Cloth
  x: Float64Array; positions: Float64Array; inertial: Float64Array
  velocity: Float64Array; previousVelocity: Float64Array
  lastGradient: Float64Array; lastUpdate: Float64Array
  logScale: Vec3 = [INITIAL_LOG_SCALE, INITIAL_LOG_SCALE, INITIAL_LOG_SCALE]
  gradient!: Float64Array
  private planes: Plane[] = []
  private current!: Float32Array
  private targets: Float32Array | null = null
  private around: number[][]
  private dt = 0
  private net: Network | null

  constructor(cloth: Cloth, net: Network | null = null, start: ArrayLike<number> = cloth.rest) {
    this.cloth = cloth
    this.net = net
    this.around = Array.from({ length: cloth.count }, () => [])
    cloth.faces.forEach((v, k) => this.around[v].push(Math.floor(k / 3)))
    const zeros = () => new Float64Array(3 * cloth.count)
    this.x = Float64Array.from(start)
    this.positions = this.x.slice()
    ;[this.inertial, this.velocity, this.previousVelocity, this.lastGradient, this.lastUpdate] = [zeros(), zeros(), zeros(), zeros(), zeros()]
  }

  step(step: Float32Array, iterations: number) {
    this.prepare(step)
    for (let i = 0; i < iterations; i++) this.iterate(step[3] === 1)
    this.finish()
  }

  prepare(step: Float32Array) {
    const { count, pinned, rest, driven, inset } = this.cloth, dt = (this.dt = step[4]), fall = PHYSICS.gravity * dt * dt, shapes = step[6]
    this.planes = []
    this.current = step
    this.targets = driven ? step.subarray(HEADER + SHAPE_FLOATS * shapes) : null
    for (let i = 0; i < count; i++) {
      const pin = this.targets ? row(this.targets, 4 * i) : lin(at(rest, i), 1, row(step, 0), 1)
      if (pinned[i]) this.positions.set(pin, 3 * i)
      const p = at(this.positions, i)
      for (let s = 0; s < shapes; s++) {
        const { distance, normal, moved } = touch(step, s, p)
        this.planes.push({ vertex: i, normal, level: dot(p, normal) - distance - (inset?.[i * shapes + s] ?? 0), moved })
      }
      const v = at(this.velocity, i), inertial = pinned[i] ? pin : lin(p, 1, v, dt)
      this.inertial.set(inertial, 3 * i)
      // adaptive start: fall only as far as the vertex fell in the last step
      if (!pinned[i]) inertial[1] -= Math.min(Math.max((this.previousVelocity[3 * i + 1] - v[1]) * dt, 0), fall)
      this.x.set(inertial, 3 * i)
    }
    if (step[3] !== 1) this.lastUpdate.fill(0)
  }

  /** The potential at `x`. As in NeDO, friction takes its contact load as given: `loadAt` says where it is measured. */
  energy(x: Float64Array, loadAt = x): number {
    const { count, mass, faces, dm, area, hinges, bend, fold } = this.cloth
    let e = 0
    for (let i = 0; i < count; i++) {
      const d = sub(at(x, i), at(this.inertial, i))
      e += (mass[i] * dot(d, d)) / (2 * this.dt * this.dt) + PHYSICS.gravity * mass[i] * x[3 * i + 1]
      if (!this.targets) continue
      const away = sub(at(x, i), row(this.targets, 4 * i))
      e += 0.5 * mass[i] * this.targets[4 * i + 3] * dot(away, away)
    }
    for (let f = 0; f < area.length; f++) {
      const p = at(x, faces[3 * f]), a = sub(at(x, faces[3 * f + 1]), p), b = sub(at(x, faces[3 * f + 2]), p)
      const f0 = lin(a, dm[4 * f], b, dm[4 * f + 1]), f1 = lin(a, dm[4 * f + 2], b, dm[4 * f + 3]), c = cross(f0, f1)
      const det = dot(c, c), j = Math.sqrt(Math.max(det, 1e-20))
      e += area[f] * (0.5 * PHYSICS.triKe * (dot(f0, f0) + dot(f1, f1) - 2 * j) + 0.5 * BULK * (j - 1) ** 2 + (det < 1e-20 ? SLOPE * (det - 1e-20) : 0))
    }
    for (let h = 0; h < bend.length; h++) e += 0.5 * bend[h] * (hinge(x, hinges.subarray(4 * h, 4 * h + 4), fold[h])?.off ?? 0) ** 2
    for (const { vertex, normal, level, moved } of this.planes) {
      const gap = dot(at(x, vertex), normal) - level
      e += (contactLoad(gap) * Math.max(PHYSICS.radius - gap, 0)) / 3
      const load = PHYSICS.friction * contactLoad(dot(at(loadAt, vertex), normal) - level), eps = PHYSICS.frictionEps
      if (load === 0) continue
      const { distance } = slip(lin(sub(at(x, vertex), at(this.positions, vertex)), 1, moved, -1), normal), ratio = Math.min(distance / eps, 1)
      e += distance < eps ? load * distance * ratio * (1 - ratio / 3) : load * (distance - eps / 3)
    }
    return e
  }

  /** The gradient at `x`, and the fallback's preconditioner: an estimate of the diagonal of the second derivative. */
  evaluate(x: Float64Array) {
    const { count, mass, faces, dm, area, hinges, bend, fold, stiff } = this.cloth, g = new Float64Array(3 * count)
    const diagonal = stiff.map((s, i) => s + mass[i] / this.dt ** 2)
    for (let i = 0; i < count; i++) {
      addAt(g, i, sub(at(x, i), at(this.inertial, i)), mass[i] / (this.dt * this.dt))
      g[3 * i + 1] += PHYSICS.gravity * mass[i]
      if (!this.targets) continue
      const pull = mass[i] * this.targets[4 * i + 3]
      addAt(g, i, sub(at(x, i), row(this.targets, 4 * i)), pull)
      diagonal[i] += pull
    }
    for (let f = 0; f < area.length; f++) {
      const [i, j, k] = faces.subarray(3 * f, 3 * f + 3)
      const p = at(x, i), a = sub(at(x, j), p), b = sub(at(x, k), p)
      const f0 = lin(a, dm[4 * f], b, dm[4 * f + 1]), f1 = lin(a, dm[4 * f + 2], b, dm[4 * f + 3]), c = cross(f0, f1)
      const det = dot(c, c), r = Math.sqrt(Math.max(det, 1e-20))
      const slope = det < 1e-20 ? SLOPE : (BULK * (r - 1) - PHYSICS.triKe) / (2 * r)
      const p0 = lin(f0, PHYSICS.triKe * area[f], cross(f1, c), 2 * slope * area[f])
      const p1 = lin(f1, PHYSICS.triKe * area[f], cross(c, f0), 2 * slope * area[f])
      const g1 = lin(p0, dm[4 * f], p1, dm[4 * f + 2]), g2 = lin(p0, dm[4 * f + 1], p1, dm[4 * f + 3])
      addAt(g, i, lin(g1, -1, g2, -1))
      addAt(g, j, g1)
      addAt(g, k, g2)
    }
    for (let h = 0; h < bend.length; h++) {
      const ids = hinges.subarray(4 * h, 4 * h + 4)
      hinge(x, ids, fold[h])?.slopes(bend[h]).forEach((v, c) => addAt(g, ids[c], v))
    }
    for (const { vertex, normal, level, moved } of this.planes) {
      const gap = dot(at(x, vertex), normal) - level, load = contactLoad(gap), eps = PHYSICS.frictionEps
      if (load === 0) continue
      addAt(g, vertex, normal, -load)
      const { tangent, distance } = slip(lin(sub(at(x, vertex), at(this.positions, vertex)), 1, moved, -1), normal), ratio = Math.min(distance / eps, 1)
      if (distance > 0) addAt(g, vertex, tangent, (PHYSICS.friction * load * ratio * (2 - ratio)) / distance)
      diagonal[vertex] += (2 * PHYSICS.stiffness * (PHYSICS.radius - gap)) / PHYSICS.radius + (2 * PHYSICS.friction * load) / eps
    }
    return { gradient: g, diagonal }
  }

  iterate(nedo: boolean) {
    const { count, pinned } = this.cloth, { gradient: g, diagonal } = this.evaluate(this.x), update = new Float64Array(3 * count)
    for (let i = 0; i < count; i++) if (pinned[i]) g.fill(0, 3 * i, 3 * i + 3)
    if (nedo) {
      const free = pinned.reduce((n, p) => n + 1 - p, 0)
      // NeDO scales by the largest entry first, against underflow; at these magnitudes the result is the same.
      const rms = Math.max(Math.sqrt(g.reduce((s, v) => s + v * v, 0) / (3 * free)), 1e-19)
      const scale = this.logScale.map(Math.exp), features = new Float64Array(9 * count)
      for (let i = 0; i < count; i++) for (let a = 0; a < 3; a++) {
        features[9 * i + a] = softClip(g[3 * i + a] / rms)
        features[9 * i + 3 + a] = softClip(this.lastGradient[3 * i + a] / rms)
        features[9 * i + 6 + a] = softClip(this.lastUpdate[3 * i + a] / scale[a])
      }
      const out = forward(this.net!, features, this.cloth.rowPtr, this.cloth.neighbours)
      // shortcut: NeDO caps the stored scale and limits each update by its self-collision bounds; without those the cap
      // applies to the update as well. Upgrade together with cloth self-collision.
      this.logScale = this.logScale.map((s, a) => Math.min(Math.max(s + out.scale[a], MIN_LOG_SCALE), MAX_LOG_SCALE)) as Vec3
      const reach = this.logScale.map(Math.exp)
      for (let i = 0; i < 3 * count; i++) update[i] = pinned[Math.floor(i / 3)] ? 0 : reach[i % 3] * out.direction[i]
    } else {
      for (let i = 0; i < 3 * count; i++) update[i] = (-FALLBACK.rate * g[i]) / diagonal[Math.floor(i / 3)] + FALLBACK.momentum * this.lastUpdate[i]
    }
    for (let i = 0; i < 3 * count; i++) this.x[i] += update[i]
    this.gradient = this.lastGradient = g
    this.lastUpdate = update
  }

  /**
   * Moves cloth triangles, not only vertices, out of the body. Every vertex moves as far as the worst of its triangles
   * needs, so each triangle leaves whole; further rounds deal with what the moves changed. Pins give way too.
   */
  private pushOut() {
    const { count, faces, inset } = this.cloth, shapeCount = this.current[6]
    for (let round = 0; round < GUARD_ROUNDS; round++) {
      const hits = Array.from({ length: faces.length / 3 }, (_, t) => {
        const p = [0, 1, 2].map((k) => at(this.x, faces[3 * t + k]))
        return Array.from({ length: shapeCount }, (_, s) => {
          const hit = overlap(this.current, s, p), free = inset ? Math.min(...[0, 1, 2].map((k) => inset[faces[3 * t + k] * shapeCount + s])) : 0
          return hit && { ...hit, depth: Math.max(hit.depth - free, 0) }
        })
      })
      for (let i = 0; i < count; i++) {
        let move: Vec3 = [0, 0, 0]
        for (let s = 0; s < shapeCount; s++) for (const t of this.around[i]) {
          const hit = hits[t][s]
          if (hit) move = lin(move, 1, hit.normal, Math.max(hit.depth - dot(move, hit.normal), 0))
        }
        addAt(this.x, i, move)
      }
    }
  }

  finish() {
    const solved = this.x.slice()
    if (this.current[5] === 1) this.pushOut()
    this.previousVelocity = this.velocity
    const keep = this.targets ? 1 - DRAG * this.dt : 1
    this.velocity = solved.map((v, i) => (keep * (v - this.positions[i])) / this.dt)
    for (let i = 0; i < this.cloth.count; i++) {
      // A push only takes the vertex along with the skin. As a speed of its own it would throw the cloth off the body.
      const push = sub(at(this.x, i), at(solved, i)), size = len(push)
      if (size === 0) continue
      const out = lin(push, 1 / size, push, 0), skin = dot(nearest(this.current, at(this.x, i)).moved, out) / this.dt
      addAt(this.velocity, i, out, Math.min(size / this.dt, Math.max(skin - dot(at(this.velocity, i), out), 0)))
    }
    this.positions = this.x.slice()
  }
}
