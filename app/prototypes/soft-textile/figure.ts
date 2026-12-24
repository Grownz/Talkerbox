// A procedural bust with two soft masses, the ellipsoids the cloth collides with, and a sleeveless top around it.
import { buildCloth, matMul, mul, nearest, packStep, touch, type Cloth, type Shape } from './cloth.ts'
import type { Mat3, Pose, Vec3 } from '../../src/lib/soft.ts'

/** Centre and radii. */
type Ellipsoid = [Vec3, Vec3]
const TORSO: Ellipsoid[] = [
  [[0, -0.02, 0], [0.15, 0.24, 0.105]], // ribs
  [[0, -0.22, 0], [0.125, 0.2, 0.092]], // waist
  [[0, -0.37, 0], [0.17, 0.16, 0.12]], // hips
  [[0, 0.15, 0], [0.19, 0.062, 0.062]], // shoulders
  [[0, 0.24, 0], [0.055, 0.12, 0.055]], // neck
]
const SIDES = [-1, 1]
/** Torso, then mass and tip of each side. */
export const SHAPE_COUNT = TORSO.length + 4
const MASS_SIZE: Vec3 = [0.07, 0.074, 0.07]
const TIP_SIZE: Vec3 = [0.032, 0.032, 0.032]
const TIP_REST: Vec3 = [0, -0.005, 0.042]
export const CENTRES = SIDES.map((s) => [s * 0.075, 0, 0.082]) as [Vec3, Vec3]

/** The colliders are this much larger than the drawn body: room for its blended creases and for cloth edges between vertices. */
const SKIN = 0.004
const BLEND = 0.012

const diagonal = (r: Vec3): Mat3 => [r[0], 0, 0, 0, r[1], 0, 0, 0, r[2]]
const plus = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const REST_POSE: Pose = { move: [0, 0, 0], turn: diagonal([1, 1, 1]), tipMove: [0, 0, 0], tipTurn: diagonal([1, 1, 1]) }

/** Where a point of the resting mass goes: `m * (p - pivot) + to`. */
function moves(pose: Pose, side: number) {
  const pivot = CENTRES[side], to = plus(pivot, pose.move)
  return {
    mass: { m: pose.turn, pivot, to },
    tip: { m: matMul(pose.turn, pose.tipTurn), pivot: plus(pivot, TIP_REST), to: plus(to, mul(pose.turn, plus(TIP_REST, pose.tipMove))) },
  }
}

/** The body as ellipsoids: torso, then mass and tip of each side. */
export function shapes(poses: Pose[], offset: Vec3, skin = SKIN): Shape[] {
  const size = (r: Vec3) => diagonal(r.map((v) => v + skin) as Vec3)
  return [
    ...TORSO.map(([c, r]) => ({ c: plus(c, offset), m: size(r) })),
    ...poses.flatMap((pose, side) => {
      const { mass, tip } = moves(pose, side)
      return [{ c: plus(mass.to, offset), m: matMul(mass.m, size(MASS_SIZE)) }, { c: plus(tip.to, offset), m: matMul(tip.m, size(TIP_SIZE)) }]
    }),
  ]
}
export const REST_POSES = [REST_POSE, REST_POSE]

const smooth = (x: number) => { const t = Math.min(Math.max(x, 0), 1); return t * t * (3 - 2 * t) }

/** The drawn body: a grid around the axis on the blended surface of the ellipsoids, and how much each vertex follows the masses. */
export function torso(rows = 130, columns = 120) {
  const packed = packStep(shapes(REST_POSES, [0, 0, 0], 0), shapes(REST_POSES, [0, 0, 0], 0), [0, 0, 0], 1, 'fallback')
  const distances = (p: Vec3) => Array.from({ length: SHAPE_COUNT }, (_, i) => touch(packed, i, p).distance)
  const blended = (d: number[]) => d.reduce((a, b) => { const h = Math.max(BLEND - Math.abs(a - b), 0) / BLEND; return Math.min(a, b) - (h * h * BLEND) / 4 })
  const position = new Float32Array(rows * columns * 3), index: number[] = []
  /** Vertex, side, weight of the mass, weight of the tip. */
  const skin: [number, number, number, number][] = []
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
    const y = 0.3595 - (r / (rows - 1)) * 0.889, a = (c / columns) * 2 * Math.PI, dir: Vec3 = [Math.sin(a), 0, Math.cos(a)]
    let out = 0.3
    for (let i = 0; i < 80 && out > 0; i++) out = Math.max(out - 0.7 * blended(distances([dir[0] * out, y, dir[2] * out])), 0)
    const p: Vec3 = [dir[0] * out, y, dir[2] * out], v = r * columns + c
    position.set(p, 3 * v)
    const d = distances(p), side = p[0] < 0 ? 0 : 1
    const weight = smooth((Math.min(...d.slice(0, TORSO.length)) - d[TORSO.length + 2 * side] + 0.004) / 0.02)
    if (weight > 0) skin.push([v, side, weight, smooth((0.012 - d[TORSO.length + 2 * side + 1]) / 0.012)])
    if (r + 1 < rows) {
      const e = r * columns + ((c + 1) % columns)
      index.push(v, v + columns, e, e, v + columns, e + columns)
    }
  }
  return { position, index, skin }
}

/**
 * Moves the drawn body: linear blend between rest, mass and tip. Between a mass and the torso the blend can stand clear
 * of every ellipsoid; `fit` pulls it back to where the cloth is kept out (closer than SKIN).
 */
export function deform(rest: Float32Array, skin: [number, number, number, number][], poses: Pose[], out: Float32Array, fit: boolean) {
  const bones = poses.map(moves), body = shapes(poses, [0, 0, 0], 0), packed = packStep(body, body, [0, 0, 0], 1, 'fallback')
  for (const [v, side, weight, tipWeight] of skin) {
    const p: Vec3 = [rest[3 * v], rest[3 * v + 1], rest[3 * v + 2]]
    const [byMass, byTip] = [bones[side].mass, bones[side].tip].map(({ m, pivot, to }) => plus(mul(m, [p[0] - pivot[0], p[1] - pivot[1], p[2] - pivot[2]]), to))
    for (let a = 0; a < 3; a++) p[a] += weight * (byMass[a] + tipWeight * (byTip[a] - byMass[a]) - p[a])
    // what moves wholly with one part is as close to it as at rest
    const blended = weight < 1 || (tipWeight > 0 && tipWeight < 1)
    for (let round = 0; fit && blended && round < 3; round++) {
      const { distance, normal } = nearest(packed, p), over = distance - 0.8 * SKIN
      if (over <= 0) break
      for (let a = 0; a < 3; a++) p[a] -= over * normal[a]
    }
    out.set(p, 3 * v)
  }
}

/** The top: rings around the convex outline of the body with some air, from the neckline over the shoulders to the hem. */
export function garment(rows = 20, columns = 36): Cloth {
  const AIR = 0.008, TOP = 0.23, HEM = -0.25, SLICE = 0.002, slices = Math.round((TOP - HEM) / SLICE)
  const body = shapes(REST_POSES, [0, 0, 0], SKIN + AIR)
  const outline: number[][] = []
  for (let s = 0; s <= slices; s++) {
    const y = TOP - s * SLICE, cut = body.map(({ c, m }) => ({ c, m, s: Math.sqrt(Math.max(1 - ((y - c[1]) / m[4]) ** 2, 0)) })).filter((e) => e.s > 0)
    const reach = Array.from({ length: 180 }, (_, i) => {
      const a = (i * Math.PI) / 90, nx = Math.sin(a), nz = Math.cos(a)
      return Math.max(...cut.map(({ c, m, s }) => c[0] * nx + c[2] * nz + s * Math.hypot(m[0] * nx, m[8] * nz)))
    })
    outline.push(Array.from({ length: columns }, (_, c) => {
      const a = (c / columns) * 2 * Math.PI
      let r = Infinity
      reach.forEach((h, i) => { const k = Math.cos(a - (i * Math.PI) / 90); if (k > 0.05) r = Math.min(r, h / k) })
      // below the arms it hangs from the widest place above instead of following the body in
      return y > 0.02 ? r : Math.max(r, outline[s - 1][c] - 0.15 * SLICE)
    }))
  }
  const grid: Vec3[] = []
  for (let c = 0; c < columns; c++) {
    const a = (c / columns) * 2 * Math.PI, front = Math.max(Math.cos(a), 0)
    let s = 0
    while (outline[s][c] < 0.09 || TOP - s * SLICE > 0.24 - 0.13 * front * front) s++
    const path = outline.slice(s).map((o, i) => [o[c], TOP - (s + i) * SLICE])
    const along = [0]
    for (let i = 1; i < path.length; i++) along.push(along[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], SLICE))
    for (let r = 0, i = 0; r < rows; r++) {
      const want = (along[along.length - 1] * r) / (rows - 1)
      while (i < path.length - 2 && along[i + 1] < want) i++
      const t = (want - along[i]) / (along[i + 1] - along[i]), radius = path[i][0] + t * (path[i + 1][0] - path[i][0])
      grid[r * columns + c] = [Math.sin(a) * radius, path[i][1] + t * (path[i + 1][1] - path[i][1]), Math.cos(a) * radius]
    }
  }
  const faces: number[][] = []
  for (let r = 0; r + 1 < rows; r++) for (let c = 0; c < columns; c++) {
    const v = r * columns + c, e = r * columns + ((c + 1) % columns)
    if (Math.abs(Math.sin(((c + 0.5) / columns) * 2 * Math.PI)) > 0.9 && r >= 3 && r <= 6) continue // armhole
    // alternate the diagonal, so the cloth is not stiffer one way
    if ((r + c) % 2) faces.push([v, v + columns, e], [e, v + columns, e + columns])
    else faces.push([v, v + columns, e + columns], [v, e + columns, e])
  }
  const used = [...new Set(faces.flat())].sort((a, b) => a - b), renamed = new Map(used.map((v, i) => [v, i]))
  return buildCloth(
    Float64Array.from(used.flatMap((v) => grid[v])),
    Uint32Array.from(faces.flat(), (v) => renamed.get(v)!),
    // neckline, and the part of the straps that lies on top of the shoulders
    Uint8Array.from(used, (v) => (v < columns || (grid[v][1] > 0.2 && Math.abs(grid[v][0]) > 0.06) ? 1 : 0)),
  )
}

/** Lowest signed distance of any vertex to the drawn body: negative when cloth is inside it. */
export function clearance(x: ArrayLike<number>, poses: Pose[], offset: Vec3): number {
  const body = shapes(poses, offset, 0), packed = packStep(body, body, offset, 1, 'fallback')
  let low = Infinity
  for (let i = 0; i < x.length; i += 3) for (let s = 0; s < body.length; s++) low = Math.min(low, touch(packed, s, [x[i], x[i + 1], x[i + 2]]).distance)
  return low
}
