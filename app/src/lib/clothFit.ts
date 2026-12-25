// From a loaded model's surface to what the solver needs: a clean, small mesh of a garment, how the drawn garment hangs
// on it, how firmly each vertex is held, and ellipsoids around the body underneath. World metres at rest. Unit-tested in
// node (tests/cloth.test.ts and the prototype's tests).
import { Bone, Triangle, Vector3 } from 'three'
import { at, cross, dot, type Shape } from './cloth.ts'
import type { Mat3, Vec3 } from './soft.ts'
import { surfaceGraph } from './swing3d.ts'

/** Most vertices the solver gets. */
export const MOST = 1500
/** How much farther behind the cloth its lining is drawn. */
const LINING = 0.0015
/** Shells this close to one that is already taken are its lining, thickness or outline: they follow it. */
const SAME = 0.006
/** Pieces smaller than this share of the largest are trimmings (buttons, buckles): they follow as well. */
const TRIMMING = 0.05

const smooth = (t: number) => { const c = Math.min(Math.max(t, 0), 1); return c * c * (3 - 2 * c) }
const unit = (v: Vec3): Vec3 => { const l = Math.hypot(...v) || 1; return [v[0] / l, v[1] / l, v[2] / l] }

/** A surface without split vertices; `from`: one of the original vertices at each place. */
export interface Welded { points: Float64Array; faces: Uint32Array; from: Uint32Array }

/** Only the vertices that `faces` uses, numbered anew. */
function compact(points: ArrayLike<number>, faces: ArrayLike<number>, from: (v: number) => number): Welded {
  const used = new Map<number, number>()
  const renamed = Uint32Array.from(faces, (v) => used.get(v) ?? (used.set(v, used.size), used.size - 1))
  return { points: Float64Array.from([...used.keys()].flatMap((v) => at(points, v))), faces: renamed, from: Uint32Array.from(used.keys(), from) }
}

/** Joins the copies of a vertex that seams and hard edges make, and drops triangles that are none or double. */
export function weld(points: Float32Array, tris: Uint32Array): Welded {
  const { node, at: places } = surfaceGraph(points, tris, 1e-5)
  const first = new Map<number, number>(), seen = new Set<string>(), faces: number[] = []
  node.forEach((n, v) => { if (!first.has(n)) first.set(n, v) })
  for (let t = 0; t < tris.length; t += 3) {
    const f = [node[tris[t]], node[tris[t + 1]], node[tris[t + 2]]], key = f.toSorted((a, b) => a - b).join()
    if (seen.has(key) || f.some((v) => v < 0)) continue
    const [a, b, c] = f.map((v) => at(places, v))
    if (Math.hypot(...cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]])) < 1e-9) continue
    seen.add(key)
    faces.push(...f)
  }
  return compact(places, faces, (n) => first.get(n)!)
}

/**
 * Without the inside of cloth that is modelled with a thickness: faces that look towards the body and have one looking the
 * other way close behind them, and the rim between the two. Without self-collision the two sides would cross. `body`:
 * points of the skin.
 */
export function oneSided(w: Welded, body: ArrayLike<number>): Welded {
  const cell = 0.02, cells = new Map<string, number[]>(), skin = new Map<string, number[]>(), count = w.faces.length / 3
  const tris = Array.from({ length: count }, (_, t) => new Triangle(...([0, 1, 2].map((k) => new Vector3(...at(w.points, w.faces[3 * t + k]))) as [Vector3, Vector3, Vector3])))
  const looks = tris.map((t) => t.getNormal(new Vector3())), middles = tris.map((t) => t.getMidpoint(new Vector3())), q = new Vector3()
  const each = (low: number[], high: number[], size: number, run: (key: string) => void) => {
    const [a, b] = [low, high].map((p) => p.map((v) => Math.floor(v / size)))
    for (let x = a[0]; x <= b[0]; x++) for (let y = a[1]; y <= b[1]; y++) for (let z = a[2]; z <= b[2]; z++) run(`${x},${y},${z}`)
  }
  const put = (map: Map<string, number[]>, key: string, v: number) => { const list = map.get(key); if (list) list.push(v); else map.set(key, [v]) }
  tris.forEach(({ a, b, c }, t) => each(q.copy(a).min(b).min(c).toArray(), q.copy(a).max(b).max(c).toArray(), cell, (key) => put(cells, key, t)))
  for (let i = 0; i < body.length / 3; i++) each(at(body, i), at(body, i), 5 * cell, (key) => put(skin, key, i))
  const inside = new Set<number>()
  middles.forEach((p, t) => {
    const reach = (d: number) => [p.toArray().map((v) => v - d), p.toArray().map((v) => v + d)] as const
    let back = false
    each(...reach(SAME), cell, (key) => { back ||= (cells.get(key) ?? []).some((o) => looks[o].dot(looks[t]) < -0.5 && tris[o].closestPointToPoint(p, q).distanceTo(p) < SAME) })
    if (!back) return
    let near = Infinity, towards = 0
    for (let d = 5 * cell; near === Infinity && d < 0.6; d *= 2) each(...reach(d), 5 * cell, (key) => {
      for (const i of skin.get(key) ?? []) {
        const distance = q.set(...at(body, i)).sub(p).length()
        if (distance < near) [near, towards] = [distance, q.dot(looks[t])]
      }
    })
    if (towards > 0) for (let k = 0; k < 3; k++) inside.add(w.faces[3 * t + k])
  })
  const kept: number[] = []
  for (let t = 0; t < count; t++) if (![0, 1, 2].some((k) => inside.has(w.faces[3 * t + k]))) kept.push(...w.faces.subarray(3 * t, 3 * t + 3))
  return compact(w.points, kept, (v) => w.from[v])
}

/** Whether the vertices `some` lie along the surface `faces`, going by a sample. */
export function copies(some: ArrayLike<number>, points: ArrayLike<number>, faces: ArrayLike<number>) {
  const sample = Array.from(some).filter((_, i) => i % Math.ceil(some.length / 60) === 0)
  const off = nearest(sample.flatMap((v) => at(points, v)), points, faces).map((n) => n.distance).sort((a, b) => a - b)
  return off[Math.floor(0.8 * off.length)] < SAME
}

export interface Pieces extends Welded {
  /** Connected pieces: taken into the cloth, following it, and turned down because an edge has more than two triangles. */
  taken: number; following: number; rejected: number
}

/** The pieces of a garment that are cloth of their own; with `any` those that cannot be simulated as well, for a body. */
export function pieces(w: Welded, any = false): Pieces {
  const top = Uint32Array.from({ length: w.points.length / 3 }, (_, i) => i), edges = new Map<string, number>()
  const find = (v: number): number => { while (top[v] !== v) v = top[v] = top[top[v]]; return v }
  for (let t = 0; t < w.faces.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = w.faces[t + k], b = w.faces[t + ((k + 1) % 3)], key = a < b ? `${a},${b}` : `${b},${a}`
    edges.set(key, (edges.get(key) ?? 0) + 1)
    top[find(a)] = find(b)
  }
  const bad = new Set([...edges].filter(([, n]) => n > 2).map(([key]) => find(+key.split(',')[0])))
  const groups = new Map<number, { faces: number[]; area: number }>()
  for (let t = 0; t < w.faces.length; t += 3) {
    const f = w.faces.subarray(t, t + 3), root = find(f[0]), g = groups.get(root) ?? { faces: [], area: 0 }, [a, b, c] = [...f].map((v) => new Vector3(...at(w.points, v)))
    g.faces.push(...f)
    g.area += new Triangle(a, b, c).getArea()
    groups.set(root, g)
  }
  const order = [...groups], largest = Math.max(0, ...order.map(([, g]) => g.area)), faces: number[] = []
  let taken = 0, following = 0, rejected = 0
  // in the order of the file, where a model's outline comes after what it outlines
  for (const [root, g] of order) {
    if (g.area < TRIMMING * largest) { following++; continue }
    if (faces.length) {
      if (copies(g.faces, w.points, faces)) { following++; continue }
    }
    if (bad.has(root) && !any) { rejected++; continue }
    for (const v of g.faces) faces.push(v)
    taken++
  }
  return { ...compact(w.points, faces, (v) => w.from[v]), taken, following, rejected }
}

/** The part of a surface that is not wholly held. */
export function loose(w: Welded, held: ArrayLike<number>): Welded {
  const faces: number[] = []
  for (let t = 0; t < w.faces.length; t += 3) {
    const f = w.faces.subarray(t, t + 3)
    if (f.some((v) => held[v] < 1)) faces.push(...f)
  }
  return compact(w.points, faces, (v) => w.from[v])
}

/**
 * The surface with at most `most` vertices, all of them vertices it had: the shortest edges go first, which leaves
 * triangles of about one size. An edge stays when its end would open the border or a seam, or turn a triangle over.
 */
export function reduce(w: Welded, most = MOST): Welded {
  let left = w.points.length / 3
  if (left <= most) return w
  const around = Array.from({ length: left }, () => new Set<number>()), faces = Array.from(w.faces), alive = new Uint8Array(faces.length / 3).fill(1)
  faces.forEach((v, k) => around[v].add(Math.floor(k / 3)))
  const corners = (t: number) => [faces[3 * t], faces[3 * t + 1], faces[3 * t + 2]]
  const beside = (v: number) => new Set([...around[v]].flatMap(corners).filter((o) => o !== v))
  const shared = (a: number, b: number) => [...around[a]].filter((t) => around[b].has(t))
  const border = (v: number) => [...beside(v)].some((o) => shared(v, o).length !== 2)
  const normal = (f: number[]) => { const [a, b, c] = f.map((v) => at(w.points, v)); return cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]) }
  /** Moves `v` to `to` if that leaves a sound surface. */
  const collapse = (v: number, to: number) => {
    const gone = shared(v, to), other = beside(to)
    if (border(v) && gone.length !== 1) return false
    if ([...beside(v)].filter((o) => other.has(o)).length !== gone.length) return false
    const kept = [...around[v]].filter((t) => !gone.includes(t))
    const sound = kept.every((t) => {
      const f = corners(t), before = normal(f), after = normal(f.map((o) => (o === v ? to : o))), size = Math.hypot(...after)
      const [p, q, r] = f.map((o) => at(w.points, o === v ? to : o)), long = Math.max(...[[p, q], [q, r], [r, p]].map(([m, n]) => Math.hypot(m[0] - n[0], m[1] - n[1], m[2] - n[2])))
      return dot(before, after) > 0.7 * Math.hypot(...before) * size && size > 0.1 * long * long
    })
    if (!sound) return false
    for (const t of gone) {
      alive[t] = 0
      for (const o of corners(t)) around[o].delete(t)
    }
    for (const t of kept) {
      for (let k = 3 * t; k < 3 * t + 3; k++) if (faces[k] === v) faces[k] = to
      around[to].add(t)
    }
    around[v].clear()
    left--
    return true
  }
  for (let before = Infinity; left > most && left < before;) {
    before = left
    const edges: [length: number, a: number, b: number][] = []
    for (let t = 0; t < alive.length; t++) if (alive[t]) for (let k = 0, f = corners(t); k < 3; k++) {
      const [a, b] = [f[k], f[(k + 1) % 3]], p = at(w.points, a), q = at(w.points, b)
      edges.push([Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]), a, b])
    }
    edges.sort((a, b) => a[0] - b[0])
    // only the shorter half per round, and no vertex twice: the ones made longer come later
    const used = new Set<number>()
    for (const [, a, b] of edges.slice(0, Math.ceil(edges.length / 2))) {
      if (left <= most) break
      if (used.has(a) || used.has(b) || !(collapse(a, b) || collapse(b, a))) continue
      used.add(a).add(b)
    }
  }
  return compact(w.points, faces.filter((_, k) => alive[Math.floor(k / 3)]), (v) => w.from[v])
}

/** For points under a surface that looks outwards, at most `reach` behind it and not beside its edge: which way is out there. */
export function covered(points: ArrayLike<number>, surface: ArrayLike<number>, faces: ArrayLike<number>, reach: number): (Vec3 | null)[] {
  const own = normals(surface, faces)
  return nearest(points, surface, faces, reach).map(({ tri, share, distance }, i) => {
    const mix = (x: ArrayLike<number>): Vec3 => [0, 1, 2].map((a) => share.reduce((s, w, k) => s + w * x[3 * faces[3 * tri + k] + a], 0)) as Vec3
    const p = at(points, i), q = mix(surface), out = unit(mix(own))
    return distance < reach && dot([q[0] - p[0], q[1] - p[1], q[2] - p[2]], out) > 0.7 * distance ? out : null
  })
}

/** Points are looked up by cells of this size: most lie closer than that to their surface. */
const NEAR = 0.04

/** For each of `points` the closest triangle of a surface, and the shares of its corners there; `distance` is Infinity where none is closer than `limit`. */
export function nearest(points: ArrayLike<number>, surface: ArrayLike<number>, faces: ArrayLike<number>, limit = Infinity) {
  const tris = Array.from({ length: faces.length / 3 }, (_, t) => new Triangle(...([0, 1, 2].map((k) => new Vector3(...at(surface, faces[3 * t + k]))) as [Vector3, Vector3, Vector3])))
  const p = new Vector3(), q = new Vector3(), share = new Vector3(), all = tris.map((_, k) => k), cell = (v: number) => Math.floor(v / NEAR)
  // a sphere around each triangle; the triangles that can be within NEAR of a cell are looked up when a point is in it
  const spheres = tris.map((t) => { const middle = t.getMidpoint(new Vector3()); return { ...middle, r: Math.max(...[t.a, t.b, t.c].map((c) => c.distanceTo(middle))) + 1.87 * NEAR } }), cells = new Map<string, number[]>()
  const around = (x: number, y: number, z: number) => {
    const key = `${x},${y},${z}`, [mx, my, mz] = [x, y, z].map((v) => (v + 0.5) * NEAR)
    let own = cells.get(key)
    if (!own) cells.set(key, (own = all.filter((k) => { const s = spheres[k]; return (s.x - mx) ** 2 + (s.y - my) ** 2 + (s.z - mz) ** 2 < s.r * s.r })))
    return own
  }
  return Array.from({ length: points.length / 3 }, (_, i) => {
    p.set(...at(points, i))
    let tri = -1, distance = limit
    const look = (some: readonly number[]) => {
      for (const k of some) {
        const d = tris[k].closestPointToPoint(p, q).distanceTo(p)
        if (d < distance) [tri, distance] = [k, d]
      }
    }
    look(around(cell(p.x), cell(p.y), cell(p.z)))
    if (distance > NEAR && limit > NEAR) look(all)
    if (tri < 0) return { tri: 0, share: [0, 0, 0] as Vec3, distance: Infinity }
    tris[tri].getBarycoord(tris[tri].closestPointToPoint(p, q), share)
    return { tri, share: share.toArray() as Vec3, distance }
  })
}

/**
 * Vertices of connected pieces that lie farther than `limit` from a surface for the most part: they do not hang on it. A
 * piece along an earlier one (its outline or lining) goes with that one.
 */
export function apart(points: ArrayLike<number>, tris: ArrayLike<number>, surface: ArrayLike<number>, faces: ArrayLike<number>, limit: number): Set<number> {
  const top = Uint32Array.from({ length: points.length / 3 }, (_, i) => i), places = new Map<string, number>(), groups = new Map<number, number[]>(), out = new Set<number>()
  const find = (v: number): number => { while (top[v] !== v) v = top[v] = top[top[v]]; return v }
  top.forEach((_, v) => {
    const key = at(points, v).map((p) => p.toFixed(5)).join(), same = places.get(key)
    if (same === undefined) places.set(key, v)
    else top[find(v)] = find(same)
  })
  for (let t = 0; t < tris.length; t++) if (t % 3) top[find(tris[t])] = find(tris[t - 1])
  for (const v of new Set(Array.from(tris))) groups.set(find(v), [...(groups.get(find(v)) ?? []), v])
  const decided: number[] = []
  for (const own of groups.values()) {
    const some = own.filter((_, i) => i % Math.ceil(own.length / 60) === 0)
    const near = some.map((v) => decided.find((d) => Math.hypot(points[3 * v] - points[3 * d], points[3 * v + 1] - points[3 * d + 1], points[3 * v + 2] - points[3 * d + 2]) < SAME)).filter((d) => d !== undefined)
    const off = nearest(some.flatMap((v) => at(points, v)), surface, faces).map((n) => n.distance).sort((a, b) => a - b)
    const away = near.length > 0.8 * some.length ? near.filter((d) => out.has(d)).length > near.length / 2 : off[off.length >> 1] > limit
    for (const v of own) {
      decided.push(v)
      if (away) out.add(v)
    }
  }
  return out
}

export function normals(x: ArrayLike<number>, faces: ArrayLike<number>, out: Float32Array = new Float32Array(x.length)) {
  out.fill(0)
  for (let t = 0; t < faces.length; t += 3) {
    const a = 3 * faces[t], b = 3 * faces[t + 1], c = 3 * faces[t + 2]
    const ux = x[b] - x[a], uy = x[b + 1] - x[a + 1], uz = x[b + 2] - x[a + 2], vx = x[c] - x[a], vy = x[c + 1] - x[a + 1], vz = x[c + 2] - x[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    for (const v of [a, b, c]) {
      out[v] += nx
      out[v + 1] += ny
      out[v + 2] += nz
    }
  }
  return out
}

/**
 * The simulated surface as bones: one per vertex, with its place and the way the cloth there has turned. A drawn vertex
 * follows the corners of the closest triangle like skin, so the garment keeps its materials, outlines and shadows and
 * the graphics card places it.
 */
export class Drape {
  readonly bones: Bone[]
  private rest: Float64Array
  private faces: Uint32Array
  private smooth: Float32Array
  /** Per vertex a neighbour whose direction gives the turn about the normal, and its frame at rest (rows: axes). */
  private towards: Uint32Array
  private frames: Float64Array

  constructor(sim: Pick<Welded, 'points' | 'faces'>) {
    this.rest = sim.points
    this.faces = sim.faces
    this.smooth = normals(sim.points, sim.faces)
    const count = sim.points.length / 3, best = new Float64Array(count)
    this.towards = new Uint32Array(count)
    // the neighbour farthest out along the surface turns the least by chance
    sim.faces.forEach((v, k) => {
      const o = sim.faces[k - (k % 3) + ((k + 1) % 3)], [p, q] = [at(sim.points, v), at(sim.points, o)], e: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]]
      const far = Math.hypot(...cross(e, unit(at(this.smooth, v))))
      if (far > best[v]) [best[v], this.towards[v]] = [far, o]
    })
    this.frames = new Float64Array(9 * count)
    for (let i = 0; i < count; i++) this.frame(i, sim.points, this.frames, 9 * i)
    this.bones = Array.from({ length: count }, () => new Bone())
  }

  /** Three axes at vertex `i`: along the surface, across it, and its normal. */
  private frame(i: number, x: ArrayLike<number>, out: Float64Array, o: number) {
    const s = this.smooth, j = 3 * this.towards[i], k = 3 * i
    const l = 1 / (Math.hypot(s[k], s[k + 1], s[k + 2]) || 1), nx = s[k] * l, ny = s[k + 1] * l, nz = s[k + 2] * l
    const ex = x[j] - x[k], ey = x[j + 1] - x[k + 1], ez = x[j + 2] - x[k + 2], along = ex * nx + ey * ny + ez * nz
    let tx = ex - along * nx, ty = ey - along * ny, tz = ez - along * nz
    const m = 1 / (Math.hypot(tx, ty, tz) || 1)
    tx *= m
    ty *= m
    tz *= m
    out[o] = tx
    out[o + 1] = ty
    out[o + 2] = tz
    out[o + 3] = ny * tz - nz * ty
    out[o + 4] = nz * tx - nx * tz
    out[o + 5] = nx * ty - ny * tx
    out[o + 6] = nx
    out[o + 7] = ny
    out[o + 8] = nz
  }

  /** For drawn vertices at rest: the bones each one follows and their shares, and where it is drawn at rest. */
  hang(points: ArrayLike<number>) {
    const on = nearest(points, this.rest, this.faces), rest = normals(this.rest, this.faces)
    return on.map(({ tri, share }, i) => {
      const ids = [0, 1, 2].map((k) => this.faces[3 * tri + k]), p = at(points, i)
      const mix = (x: ArrayLike<number>) => [0, 1, 2].map((a) => ids.reduce((s, v, k) => s + share[k] * x[3 * v + a], 0)) as Vec3
      const [q, n] = [mix(this.rest), unit(mix(rest))]
      // a lining has its quads split the other way: where they bend it would come through
      if (dot([p[0] - q[0], p[1] - q[1], p[2] - q[2]], n) < -1e-5) for (let a = 0; a < 3; a++) p[a] -= LINING * n[a]
      return { ids, share, at: p }
    })
  }

  /** Puts the bones where the simulated vertices are now. */
  set(x: ArrayLike<number>) {
    normals(x, this.faces, this.smooth)
    const now = new Float64Array(9), { rest, frames: was } = this
    this.bones.forEach(({ matrixWorld: { elements: e } }, i) => {
      this.frame(i, x, now, 0)
      for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) e[4 * c + r] = now[r] * was[9 * i + c] + now[3 + r] * was[9 * i + 3 + c] + now[6 + r] * was[9 * i + 6 + c]
      for (let r = 0; r < 3; r++) e[12 + r] = x[3 * i + r] - e[r] * rest[3 * i] - e[4 + r] * rest[3 * i + 1] - e[8 + r] * rest[3 * i + 2]
    })
  }
}

/** How much a point at height `y` is held where skinning puts it: 1 above the height `fixed`, 0 below `free`. */
export const hold = (y: number, fixed: number, free: number) => smooth((y - free) / (fixed - free))

/** The smallest ellipse around points of the plane (Khachiyan): centre and the matrix that takes the unit circle there, row by row. */
export function ellipse(p: [number, number][]): { c: [number, number]; m: [number, number, number, number] } {
  let u = p.map(() => 1 / p.length)
  const moments = () => {
    let [x, y] = [0, 0]
    p.forEach((q, i) => { x += u[i] * q[0]; y += u[i] * q[1] })
    let [xx, xy, yy] = [1e-10, 0, 1e-10]
    p.forEach((q, i) => { xx += u[i] * (q[0] - x) ** 2; xy += u[i] * (q[0] - x) * (q[1] - y); yy += u[i] * (q[1] - y) ** 2 })
    const det = xx * yy - xy * xy
    return { x, y, xx, xy, yy, far: p.map((q) => (yy * (q[0] - x) ** 2 - 2 * xy * (q[0] - x) * (q[1] - y) + xx * (q[1] - y) ** 2) / det) }
  }
  for (let round = 0; round < 200; round++) {
    const { far } = moments(), most = Math.max(...far)
    if (most < 2.02) break
    const step = (most - 2) / (3 * most), j = far.indexOf(most)
    u = u.map((v, i) => (1 - step) * v + (i === j ? step : 0))
  }
  const { x, y, xx, xy, yy, far } = moments(), size = Math.sqrt(Math.max(...far)), a = Math.sqrt(xx), b = xy / a
  return { c: [x, y], m: [size * a, 0, size * b, size * Math.sqrt(Math.max(yy - b * b, 1e-12))] }
}

/** Slices of a limb are this thick; each ellipsoid is LONG times as long as its slice, so that it is nearly a cylinder there. */
const SLICE = 0.06, LONG = 3
/** The colliders are this much larger than the skin. */
export const SKIN = 0.003

/** Ellipsoids around the skin of one bone, slice by slice along `axis`. Together they hold every point. */
export function cover(points: Vec3[], axis: Vec3): Shape[] {
  const n = unit(axis), e = unit(cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1])), f = cross(n, e)
  const along = points.map((p) => dot(p, n)), low = Math.min(...along), count = Math.max(1, Math.round((Math.max(...along) - low) / SLICE)), slice = (Math.max(...along) - low) / count
  return Array.from({ length: count }, (_, k) => {
    const middle = low + (k + 0.5) * slice, half = 0.6 * slice, own = points.filter((_, i) => Math.abs(along[i] - middle) <= half + 1e-9)
    if (own.length < 5) return []
    const { c, m } = ellipse(own.map((p) => [dot(p, e), dot(p, f)])), long = LONG * half
    const wide = 1 / Math.sqrt(1 - 1 / LONG ** 2), size = wide + SKIN / Math.sqrt(Math.abs(m[0] * m[3]))
    return [{
      c: [0, 1, 2].map((a) => c[0] * e[a] + c[1] * f[a] + middle * n[a]) as Vec3,
      m: [0, 1, 2].flatMap((a) => [size * (m[0] * e[a] + m[2] * f[a]), size * (m[1] * e[a] + m[3] * f[a]), (long + SKIN) * n[a]]) as Mat3,
    }]
  }).flat()
}
