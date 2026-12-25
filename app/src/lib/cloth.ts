// Cloth of 3D characters (cloth3d.ts): the rest state of a garment, the ellipsoids it lies on and the packed time step for
// the GPU solver (clothGpu.ts). The potential and the time step are NeDO's (github.com/zhojyu/nedo, Apache-2.0,
// nedo/energy/kernels.py, nedo/energy/contact.py, nedo/solver/solver.py), reimplemented and changed; its learned optimiser
// is not used. The readable reference on the CPU is CpuCloth in prototypes/soft-textile/cloth.ts.
import type { Mat3, Vec3 } from './soft.ts'

export const PHYSICS = {
  gravity: 9.81, density: 0.2, triKe: 10, triKa: 20, edgeKe: 0.001, friction: 0.6, radius: 0.002, stiffness: 1000, frictionEps: 0.01,
}
export const BULK = PHYSICS.triKa + PHYSICS.triKe
/** Slope of the density in det below J = 1e-10, which keeps the gradient continuous there. */
export const SLOPE = (BULK * (1e-10 - 1) - PHYSICS.triKe) / 2e-10
/** Air drag of a driven cloth, 1/s: about right for thin fabric at 1 m/s, and it keeps long loose panels calm at few iterations. */
export const DRAG = 3
/** The fallback optimiser: preconditioned descent with momentum. */
export const FALLBACK = { rate: 0.7, momentum: 0.7 }

export type Optimiser = 'fallback' | 'nedo'

// ---- vectors

export type V = Vec3 | Float64Array
export const sub = (a: V, b: V): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const lin = (a: V, s: number, b: V, t: number): Vec3 => [a[0] * s + b[0] * t, a[1] * s + b[1] * t, a[2] * s + b[2] * t]
export const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V, b: V): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const len = (a: V) => Math.sqrt(dot(a, a))
export const at = (x: ArrayLike<number>, i: number): Vec3 => [x[3 * i], x[3 * i + 1], x[3 * i + 2]]
export const addAt = (x: Float64Array, i: number, v: V, s = 1) => { for (let a = 0; a < 3; a++) x[3 * i + a] += v[a] * s }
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
  /** Angle of each hinge at which it does not pull. */
  fold: Float64Array
  mass: Float64Array
  /** Constant part of the fallback's preconditioner. */
  stiff: Float64Array
  /** Neighbours of each vertex, itself included. */
  rowPtr: Uint32Array; neighbours: Uint32Array; edges: Uint32Array
  /**
   * A real garment: every step brings a target per vertex (packStep), where the pins are and what the others may be
   * drawn to, and the folds it was modelled with are its rest shape.
   */
  driven: boolean
  /** Per vertex and shape, how far it may be inside (see insets); none: not at all. */
  inset?: Float32Array
}

/** Inverse rest frame of a triangle (00, 10, 01, 11) and its area. */
export function restFrame(a: Vec3, b: Vec3, c: Vec3): { dm: number[]; area: number } {
  const first = sub(b, a), second = sub(c, a), area = len(cross(first, second)) / 2
  const base = len(first), along = dot(first, second) / base, height = (2 * area) / base
  return { dm: [1 / base, 0, -along / (base * height), 1 / height], area }
}

export function buildCloth(rest: Float64Array, faces: Uint32Array, pinned: Uint8Array, driven = false): Cloth {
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
  const hinges: number[] = [], bend: number[] = [], fold: number[] = [], edges: number[] = []
  for (const [key, ids] of opposite) {
    const [a, b] = key.split(',').map(Number)
    edges.push(a, b)
    if (ids.length !== 2) continue
    hinges.push(ids[0], ids[1], a, b)
    fold.push(driven ? hinge(rest, Uint32Array.of(ids[0], ids[1], a, b))?.angle ?? 0 : 0)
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
    count, rest, pinned, faces, dm, area, hinges: Uint32Array.from(hinges), bend: Float64Array.from(bend), fold: Float64Array.from(fold), mass, stiff,
    rowPtr, neighbours: Uint32Array.from(near.flatMap((s) => [...s])), edges: Uint32Array.from(edges), driven,
  }
}

// ---- body

/** An ellipsoid: the unit sphere through `m` (row-major), then moved to `c`. */
export interface Shape { c: Vec3; m: Mat3 }

/** Time steps one GPU submission can hold. */
export const MAX_STEPS = 10
/** Rounds of pushing triangles out of the body at the end of a time step. */
export const GUARD_ROUNDS = 4

/** Header: pin offset and optimiser (1 = NeDO, only in the prototype), then dt, the clipping guard (1 = on), the number of shapes and the step's place in its submission (set by GpuCloth.solve). Per shape: inverse matrix rows, centre, and how the shape moved. */
export const HEADER = 8, SHAPE_FLOATS = 32

/**
 * What one time step needs: the body before and after it, and the pin offset after it. For a driven cloth also four
 * numbers per vertex: its target after the step and the pull towards it (1/s^2 per mass).
 */
export function packStep(before: Shape[], after: Shape[], offset: Vec3, dt: number, optimiser: Optimiser, guard = false, targets: ArrayLike<number> = []): Float32Array {
  const out = new Float32Array(HEADER + SHAPE_FLOATS * after.length + targets.length)
  out.set([...offset, optimiser === 'nedo' ? 1 : 0, dt, guard ? 1 : 0, after.length])
  out.set(targets, HEADER + SHAPE_FLOATS * after.length)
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

export const row = (s: Float32Array, o: number): Vec3 => [s[o], s[o + 1], s[o + 2]]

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

/** How far each vertex, and the triangles around it, lie inside each shape at rest: the shapes only roughly fit a real body. */
export function insets(cloth: Cloth, step: Float32Array): Float32Array {
  const shapes = step[6], out = new Float32Array(cloth.count * shapes)
  for (let s = 0; s < shapes; s++) {
    for (let i = 0; i < cloth.count; i++) out[i * shapes + s] = Math.max(PHYSICS.radius - touch(step, s, at(cloth.rest, i)).distance, 0)
    for (let f = 0; f < cloth.faces.length; f += 3) {
      const ids = cloth.faces.subarray(f, f + 3), depth = overlap(step, s, [...ids].map((i) => at(cloth.rest, i)))?.depth ?? 0
      for (const i of ids) out[i * shapes + s] = Math.max(out[i * shapes + s], depth)
    }
  }
  return out
}

/** Angle across a hinge, how far it is off its rest angle, and the gradient of 0.5 * weight * off^2 at its four vertices; undefined when it is degenerate. */
export function hinge(x: Float64Array, ids: Uint32Array, fold = 0) {
  const [x0, x1, x2, x3] = [...ids].map((i) => at(x, i))
  const a = sub(x2, x0), b = sub(x3, x0), c = sub(x3, x1), d = sub(x2, x1), first = cross(a, b), second = cross(c, d), edge = sub(x3, x2)
  const al = len(first), bl = len(second), el = len(edge)
  if (al < 1e-6 || bl < 1e-6 || el < 1e-6) return
  const zero: Vec3 = [0, 0, 0], n1 = lin(first, 1 / al, zero, 0), n2 = lin(second, 1 / bl, zero, 0), t = lin(edge, 1 / el, zero, 0)
  const turn = cross(n1, n2), cosine = dot(n1, n2), sine = dot(t, turn), angle = Math.atan2(sine, cosine)
  // the short way round: a hem folded back on itself has an angle near half a turn
  const off = angle - fold - 2 * Math.PI * Math.round((angle - fold) / (2 * Math.PI))
  const slopes = (weight: number): Vec3[] => {
    const scale = (weight * off) / (cosine * cosine + sine * sine), dc = -sine * scale, ds = cosine * scale
    const across = (n: Vec3, l: number, v: Vec3) => lin(v, 1 / l, n, -dot(n, v) / l)
    const g1 = across(n1, al, lin(n2, dc, cross(n2, t), ds)), g2 = across(n2, bl, lin(n1, dc, cross(t, n1), ds))
    const ge = across(t, el, lin(turn, ds, zero, 0))
    const ga = cross(b, g1), gb = cross(g1, a), gc = cross(d, g2), gd = cross(g2, c)
    return [lin(ga, -1, gb, -1), lin(gc, -1, gd, -1), sub(lin(ga, 1, gd, 1), ge), lin(lin(gb, 1, gc, 1), 1, ge, 1)]
  }
  return { angle, off, slopes }
}
