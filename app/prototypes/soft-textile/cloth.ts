// The "textile" half on the CPU: NeDO's incremental potential and time step (github.com/zhojyu/nedo, Apache-2.0,
// nedo/energy/kernels.py, nedo/energy/contact.py, nedo/solver/solver.py). Slow and readable: the reference for gpu.ts.
import { forward, INITIAL_LOG_SCALE, MAX_LOG_SCALE, MIN_LOG_SCALE, softClip, type Network } from './network.ts'
import type { Mat3, Vec3 } from '../../src/lib/soft.ts'

export const PHYSICS = {
  gravity: 9.81, density: 0.2, triKe: 10, triKa: 20, edgeKe: 0.001, friction: 0.6, radius: 0.002, stiffness: 1000, frictionEps: 0.01,
}
export const BULK = PHYSICS.triKa + PHYSICS.triKe
/** Slope of the density in det below J = 1e-10, which keeps the gradient continuous there. */
export const SLOPE = (BULK * (1e-10 - 1) - PHYSICS.triKe) / 2e-10
/** The fallback optimiser: preconditioned descent with momentum. */
export const FALLBACK = { rate: 0.7, momentum: 0.7 }

export type Optimiser = 'fallback' | 'nedo'

// ---- vectors

type V = Vec3 | Float64Array
const sub = (a: V, b: V): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const lin = (a: V, s: number, b: V, t: number): Vec3 => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t]
export const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V, b: V): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: V) => Math.sqrt(dot(a, a))
const at = (x: ArrayLike<number>, i: number): Vec3 => [x[3 * i], x[3 * i + 1], x[3 * i + 2]]
const addAt = (x: Float64Array, i: number, v: V, s = 1) => { for (let a = 0; a < 3; a++) x[3 * i + a] += v[a] * s }
export const mul = (m: ArrayLike<number>, v: V): Vec3 =>
  [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]]
export const matMul = (a: Mat3, b: Mat3): Mat3 => a.map((_, i) => {
  const r = 3 * Math.floor(i / 3), c = i % 3
  return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6]
})
function inverse(m: Mat3): Mat3 {
  const c0 = cross([m[3], m[4], m[5]], [m[6], m[7], m[8]]), c1 = cross([m[6], m[7], m[8]], [m[0], m[1], m[2]]), c2 = cross([m[0], m[1], m[2]], [m[3], m[4], m[5]])
  const d = dot([m[0], m[1], m[2]], c0)
  return [c0[0], c1[0], c2[0], c0[1], c1[1], c2[1], c0[2], c1[2], c2[2]].map((v) => v / d)
}

// ---- rest state

export interface Cloth {
  count: number; rest: Float64Array; pinned: Uint8Array
  faces: Uint32Array; dm: Float64Array; area: Float64Array
  /** Four per hinge: the two opposite vertices, then the shared edge. */
  hinges: Uint32Array; bend: Float64Array
  mass: Float64Array
  /** Constant part of the fallback's preconditioner. */
  stiff: Float64Array
  /** Neighbours of each vertex, itself included. */
  rowPtr: Uint32Array; neighbours: Uint32Array; edges: Uint32Array
}

/** Inverse rest frame of a triangle (00, 10, 01, 11) and its area. */
export function restFrame(a: Vec3, b: Vec3, c: Vec3): { dm: number[]; area: number } {
  const first = sub(b, a), second = sub(c, a), area = len(cross(first, second)) / 2
  const base = len(first), along = dot(first, second) / base, height = (2 * area) / base
  return { dm: [1 / base, 0, -along / (base * height), 1 / height], area }
}

export function buildCloth(rest: Float64Array, faces: Uint32Array, pinned: Uint8Array): Cloth {
  const count = rest.length / 3, nf = faces.length / 3
  const dm = new Float64Array(4 * nf), area = new Float64Array(nf), mass = new Float64Array(count), stiff = new Float64Array(count)
  const opposite = new Map<string, number[]>()
  const near = Array.from({ length: count }, (_, i) => new Set([i]))
  for (let f = 0; f < nf; f++) {
    const ids = [...faces.subarray(3 * f, 3 * f + 3)], p = ids.map((i) => at(rest, i))
    const frame = restFrame(p[0], p[1], p[2])
    if (!(frame.area > 1e-12)) throw new Error(`rest triangle ${f} has no area`)
    dm.set(frame.dm, 4 * f)
    area[f] = frame.area
    for (let c = 0; c < 3; c++) {
      const i = ids[c], j = ids[(c + 1) % 3], k = ids[(c + 2) % 3], edge = sub(p[(c + 1) % 3], p[(c + 2) % 3])
      mass[i] += (frame.area / 3) * PHYSICS.density
      stiff[i] += ((PHYSICS.triKe + BULK) * dot(edge, edge)) / (4 * frame.area)
      near[i].add(j).add(k)
      const key = j < k ? `${j},${k}` : `${k},${j}`
      opposite.set(key, [...(opposite.get(key) ?? []), i])
    }
  }
  const hinges: number[] = [], bend: number[] = [], edges: number[] = []
  for (const [key, ids] of opposite) {
    const [a, b] = key.split(',').map(Number)
    edges.push(a, b)
    if (ids.length !== 2) continue
    hinges.push(ids[0], ids[1], a, b)
    const length = len(sub(at(rest, b), at(rest, a)))
    bend.push(PHYSICS.edgeKe * length)
    // an angle changes by 1/height per metre at the opposite vertices; the edge's own vertices take at most both shares
    const heights = ids.map((i) => len(cross(sub(at(rest, a), at(rest, i)), sub(at(rest, b), at(rest, i)))) / length)
    const shares = [1 / heights[0], 1 / heights[1], 1 / heights[0] + 1 / heights[1], 1 / heights[0] + 1 / heights[1]]
    ;[ids[0], ids[1], a, b].forEach((i, c) => { stiff[i] += PHYSICS.edgeKe * length * shares[c] ** 2 })
  }
  const rowPtr = new Uint32Array(count + 1)
  near.forEach((s, i) => { rowPtr[i + 1] = rowPtr[i] + s.size })
  return {
    count, rest, pinned, faces, dm, area, hinges: Uint32Array.from(hinges), bend: Float64Array.from(bend), mass, stiff,
    rowPtr, neighbours: Uint32Array.from(near.flatMap((s) => [...s])), edges: Uint32Array.from(edges),
  }
}

// ---- body

/** An ellipsoid: the unit sphere through `m` (row-major), then moved to `c`. */
export interface Shape { c: Vec3; m: Mat3 }

/** Time steps one GPU submission can hold. */
export const MAX_STEPS = 10
/** Rounds of pushing triangles out of the body at the end of a time step. */
export const GUARD_ROUNDS = 4

/** Header: pin offset and optimiser (1 = NeDO), then dt and the clipping guard (1 = on). Per shape: inverse matrix rows, centre, and how the shape moved. */
export const HEADER = 8, SHAPE_FLOATS = 32

/** What one time step needs: the body before and after it, and the pin offset after it. */
export function packStep(before: Shape[], after: Shape[], offset: Vec3, dt: number, optimiser: Optimiser, guard = false): Float32Array {
  const out = new Float32Array(HEADER + SHAPE_FLOATS * after.length)
  out.set([...offset, optimiser === 'nedo' ? 1 : 0, dt, guard ? 1 : 0])
  after.forEach((s, i) => {
    const o = HEADER + SHAPE_FLOATS * i, inv = inverse(s.m), moved = s.m.map((v, k) => v - before[i].m[k])
    for (let r = 0; r < 3; r++) {
      out.set(inv.slice(3 * r, 3 * r + 3), o + 4 * r)
      out.set(moved.slice(3 * r, 3 * r + 3), o + 16 + 4 * r)
    }
    out.set(s.c, o + 12)
    out.set(sub(s.c, before[i].c), o + 28)
  })
  return out
}

const row = (s: Float32Array, o: number): Vec3 => [s[o], s[o + 1], s[o + 2]]

// shortcut: the body is a few ellipsoids and only cloth vertices touch it, no cloth touches cloth; for a real figure
// fit more shapes per bone or use a distance field, and add NeDO's self-collision when layers or sleeves fold over.
/** First-order distance from `p` to packed shape `i`, its normal, and how far the body's surface there moved. */
export function touch(step: Float32Array, i: number, p: Vec3) {
  const o = HEADER + SHAPE_FLOATS * i, rows = [0, 4, 8].map((r) => row(step, o + r)), q = sub(p, row(step, o + 12))
  const u = rows.map((r) => dot(r, q)) as Vec3
  const k0 = Math.max(len(u), 1e-6)
  const g = lin(lin(rows[0], u[0], rows[1], u[1]), 1, rows[2], u[2]), k1 = Math.max(len(g), 1e-6)
  const surface = u.map((v) => v / k0) as Vec3
  const moved = [0, 1, 2].map((r) => step[o + 28 + r] + dot(row(step, o + 16 + 4 * r), surface)) as Vec3
  return { distance: (k0 * (k0 - 1)) / k1, normal: g.map((v) => v / k1) as Vec3, moved }
}

/** touch() for the shape that is closest to `p`. */
export function nearest(step: Float32Array, p: Vec3) {
  // the distance as in touch(), spelled out: this runs for hundreds of points per update
  let best = 0, low = Infinity
  for (let o = HEADER, s = 0; o < step.length; o += SHAPE_FLOATS, s++) {
    const x = p[0] - step[o + 12], y = p[1] - step[o + 13], z = p[2] - step[o + 14]
    const u = step[o] * x + step[o + 1] * y + step[o + 2] * z, v = step[o + 4] * x + step[o + 5] * y + step[o + 6] * z, w = step[o + 8] * x + step[o + 9] * y + step[o + 10] * z
    const gx = step[o] * u + step[o + 4] * v + step[o + 8] * w, gy = step[o + 1] * u + step[o + 5] * v + step[o + 9] * w, gz = step[o + 2] * u + step[o + 6] * v + step[o + 10] * w
    const k0 = Math.max(Math.sqrt(u * u + v * v + w * w), 1e-6), distance = (k0 * (k0 - 1)) / Math.max(Math.sqrt(gx * gx + gy * gy + gz * gz), 1e-6)
    if (distance < low) [low, best] = [distance, s]
  }
  return touch(step, best, p)
}

// ---- clipping guard

/** The point of triangle abc closest to the origin. */
function closest(a: Vec3, b: Vec3, c: Vec3): Vec3 {
  const ab = sub(b, a), ac = sub(c, a), n = cross(ab, ac), size = dot(n, n)
  if (size > 0) {
    const v = -dot(cross(a, ac), n) / size, w = -dot(cross(ab, a), n) / size
    if (v >= 0 && w >= 0 && v + w <= 1) return lin(lin(a, 1, ab, v), 1, ac, w)
  }
  let best = a
  for (const [p, q] of [[a, b], [b, c], [c, a]]) {
    const e = sub(q, p), on = lin(p, 1, e, Math.min(Math.max(-dot(p, e) / Math.max(dot(e, e), 1e-20), 0), 1))
    if (dot(on, on) < dot(best, best)) best = on
  }
  return best
}

/**
 * How far triangle `p` must move along `normal` to leave packed shape `i`, or undefined when it is outside. Seen from
 * the space where the ellipsoid is the unit sphere, the deepest point is simply the one closest to the centre.
 */
export function overlap(step: Float32Array, i: number, p: Vec3[]) {
  const o = HEADER + SHAPE_FLOATS * i, rows = [0, 4, 8].map((r) => row(step, o + r)), centre = row(step, o + 12)
  const into = (v: Vec3) => rows.map((r) => dot(r, v)) as Vec3
  const [a, b, c] = p.map((v) => into(sub(v, centre))), u = closest(a, b, c), inside = 1 - dot(u, u)
  if (inside <= 0) return
  const g = lin(lin(rows[0], u[0], rows[1], u[1]), 1, rows[2], u[2]), normal = lin(g, 1 / Math.max(len(g), 1e-6), g, 0)
  const way = into(normal), ww = dot(way, way), uw = dot(u, way)
  return { normal, depth: (Math.sqrt(uw * uw + ww * inside) - uw) / ww }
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
    const { count, pinned, rest } = this.cloth, dt = (this.dt = step[4]), fall = PHYSICS.gravity * dt * dt
    this.planes = []
    this.current = step
    for (let i = 0; i < count; i++) {
      const pin = lin(at(rest, i), 1, row(step, 0), 1)
      if (pinned[i]) this.positions.set(pin, 3 * i)
      const p = at(this.positions, i)
      for (let s = 0; s < (step.length - HEADER) / SHAPE_FLOATS; s++) {
        const { distance, normal, moved } = touch(step, s, p)
        this.planes.push({ vertex: i, normal, level: dot(p, normal) - distance, moved })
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
    const { count, mass, faces, dm, area, hinges, bend } = this.cloth
    let e = 0
    for (let i = 0; i < count; i++) {
      const d = sub(at(x, i), at(this.inertial, i))
      e += (mass[i] * dot(d, d)) / (2 * this.dt * this.dt) + PHYSICS.gravity * mass[i] * x[3 * i + 1]
    }
    for (let f = 0; f < area.length; f++) {
      const p = at(x, faces[3 * f]), a = sub(at(x, faces[3 * f + 1]), p), b = sub(at(x, faces[3 * f + 2]), p)
      const f0 = lin(a, dm[4 * f], b, dm[4 * f + 1]), f1 = lin(a, dm[4 * f + 2], b, dm[4 * f + 3]), c = cross(f0, f1)
      const det = dot(c, c), j = Math.sqrt(Math.max(det, 1e-20))
      e += area[f] * (0.5 * PHYSICS.triKe * (dot(f0, f0) + dot(f1, f1) - 2 * j) + 0.5 * BULK * (j - 1) ** 2 + (det < 1e-20 ? SLOPE * (det - 1e-20) : 0))
    }
    for (let h = 0; h < bend.length; h++) e += 0.5 * bend[h] * (hinge(x, hinges.subarray(4 * h, 4 * h + 4))?.angle ?? 0) ** 2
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
    const { count, mass, faces, dm, area, hinges, bend, stiff } = this.cloth, g = new Float64Array(3 * count)
    const diagonal = stiff.map((s, i) => s + mass[i] / this.dt ** 2)
    for (let i = 0; i < count; i++) {
      addAt(g, i, sub(at(x, i), at(this.inertial, i)), mass[i] / (this.dt * this.dt))
      g[3 * i + 1] += PHYSICS.gravity * mass[i]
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
      hinge(x, ids)?.slopes(bend[h]).forEach((v, c) => addAt(g, ids[c], v))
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
    const { count, faces } = this.cloth, shapeCount = (this.current.length - HEADER) / SHAPE_FLOATS
    for (let round = 0; round < GUARD_ROUNDS; round++) {
      const hits = Array.from({ length: faces.length / 3 }, (_, t) => {
        const p = [0, 1, 2].map((k) => at(this.x, faces[3 * t + k]))
        return Array.from({ length: shapeCount }, (_, s) => overlap(this.current, s, p)).filter((h) => h !== undefined)
      })
      for (let i = 0; i < count; i++) {
        let move: Vec3 = [0, 0, 0]
        for (const t of this.around[i]) for (const hit of hits[t]) move = lin(move, 1, hit.normal, Math.max(hit.depth - dot(move, hit.normal), 0))
        addAt(this.x, i, move)
      }
    }
  }

  finish() {
    const solved = this.x.slice()
    if (this.current[5] === 1) this.pushOut()
    this.previousVelocity = this.velocity
    this.velocity = solved.map((v, i) => (v - this.positions[i]) / this.dt)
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

/** Angle across a hinge and the gradient of 0.5 * weight * angle^2 at its four vertices; undefined when it is degenerate. */
function hinge(x: Float64Array, ids: Uint32Array) {
  const [x0, x1, x2, x3] = [...ids].map((i) => at(x, i))
  const a = sub(x2, x0), b = sub(x3, x0), c = sub(x3, x1), d = sub(x2, x1), first = cross(a, b), second = cross(c, d), edge = sub(x3, x2)
  const al = len(first), bl = len(second), el = len(edge)
  if (al < 1e-6 || bl < 1e-6 || el < 1e-6) return
  const zero: Vec3 = [0, 0, 0], n1 = lin(first, 1 / al, zero, 0), n2 = lin(second, 1 / bl, zero, 0), t = lin(edge, 1 / el, zero, 0)
  const turn = cross(n1, n2), cosine = dot(n1, n2), sine = dot(t, turn), angle = Math.atan2(sine, cosine)
  const slopes = (weight: number): Vec3[] => {
    const scale = (weight * angle) / (cosine * cosine + sine * sine), dc = -sine * scale, ds = cosine * scale
    const across = (n: Vec3, l: number, v: Vec3) => lin(v, 1 / l, n, -dot(n, v) / l)
    const g1 = across(n1, al, lin(n2, dc, cross(n2, t), ds)), g2 = across(n2, bl, lin(n1, dc, cross(t, n1), ds))
    const ge = across(t, el, lin(turn, ds, zero, 0))
    const ga = cross(b, g1), gb = cross(g1, a), gc = cross(d, g2), gd = cross(g2, c)
    return [lin(ga, -1, gb, -1), lin(gc, -1, gd, -1), sub(lin(ga, 1, gd, 1), ge), lin(lin(gb, 1, gc, 1), 1, ge, 1)]
  }
  return { angle, slopes }
}
