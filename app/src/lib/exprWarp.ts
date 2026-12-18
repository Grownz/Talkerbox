// Facial expression warp (B4): pure geometry, all in image pixels, drawn by rigRender.ts like the lip warp (one mesh,
// each triangle mapped with an affine transform). Tested in tests/exprWarp.test.ts.
//
// The five mood weights (Pose.joy .. thinking, eased by poseGen.ts) move handles on the upper face: each brow (lift,
// tilt of its inner end, a pull towards the nose), the skin just above each eye (upper lid) and below it (cheek).
// Without brow parts a brow is assumed a little above each eye. Around every handle the displacement falls off
// smoothly, so the picture bends like the lip warp's cheeks. It is zero inside the eyes (they are parts of their own
// and blink on their own) and towards the mesh border (so the mesh fits the base image exactly). Where the lip warp's
// region reaches up here, its displacement is added (`exprMesh`), so the two meshes agree where they overlap.
// Amounts are fractions of the eye width `E`, so they stay small.
import { MOODS, type Mood } from './emotion.ts'
import { smoothstep, type Mesh, type Tri } from './mouthWarp.ts'
import type { Point } from './rig.ts'

export type Moods = Record<Mood, number>

/** Per side, in eye widths (y down): brow lift, tilt (inner end minus middle), pull to the nose, upper lid, cheek. */
interface Coef {
  brow: number
  tilt: number
  pull: number
  lid: number
  cheek: number
}
const co = (brow: number, tilt: number, pull: number, lid: number, cheek: number): Coef => ({ brow, tilt, pull, lid, cheek })
const both = (c: Coef): [Coef, Coef] => [c, c]
/** Side 0 is the one farther left in the image; thinking raises the other brow and lowers this one a little. */
const COEF: Record<Mood, [Coef, Coef]> = {
  joy: both(co(-0.05, 0, 0, 0, -0.07)),
  sadness: both(co(-0.03, -0.08, 0.02, 0.05, 0)),
  anger: both(co(0.07, 0.09, 0.05, 0.05, -0.02)),
  surprise: both(co(-0.2, -0.02, 0, -0.07, 0)),
  thinking: [co(0.04, 0.04, 0.02, 0.02, -0.02), co(-0.13, 0, 0, -0.03, 0)],
}

interface Side {
  /** Brow polygon (or a two-point line above the eye), its middle x, half width and which way its inner end lies. */
  brow: Point[]
  bc: number
  bh: number
  inner: number
  /** Lines just above and below the eye (absent without an eye). */
  lid: Point[] | null
  cheek: Point[] | null
}

export interface ExprGeo {
  /** Eye width (px), the unit of every amount and falloff. */
  e: number
  /** Mesh rectangle; it never moves. */
  x0: number
  y0: number
  x1: number
  y1: number
  eyes: Point[][]
  sides: Side[]
  src: Point[]
  tris: Tri[]
  /** Per mesh vertex and mood: displacement at full weight (dx, dy), 10 numbers per vertex. */
  basis: Float64Array
  /** Per mesh vertex: how much of an outside displacement (the lip warp) it takes, 0 inside the eyes. */
  still: Float64Array
}

const COLS = 19
const ROWS = 9
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : 0))
const finite = (pts: Point[]) => pts.every((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
const box = (pts: Point[]) => {
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

function segDist([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const dx = bx - ax
  const dy = by - ay
  const l = dx * dx + dy * dy
  const t = l > 0 ? clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1) : 0
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}
function inside([x, y]: Point, pts: Point[]): boolean {
  let in_ = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i]
    const [xj, yj] = pts[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) in_ = !in_
  }
  return in_
}
/** Distance from a polygon (0 inside; 3+ points) or a polyline (fewer points). */
function dist(p: Point, pts: Point[]): number {
  if (pts.length >= 3 && inside(p, pts)) return 0
  let d = Infinity
  const n = pts.length >= 3 ? pts.length : pts.length - 1
  for (let i = 0; i < n; i++) d = Math.min(d, segDist(p, pts[i], pts[(i + 1) % pts.length]))
  return pts.length === 1 ? Math.hypot(p[0] - pts[0][0], p[1] - pts[0][1]) : d
}

/** The five weights clamped to 0..1 and scaled down to sum at most 1, so a mix never goes past one full mood. */
export function moodWeights(m: Moods): number[] {
  const w = MOODS.map((k) => clamp(m[k], 0, 1))
  const s = w.reduce((a, b) => a + b, 0)
  return s > 1 ? w.map((v) => v / s) : w
}
/** Mouth corners for the moods (mouthMotion's `smile`): up for joy, down for sadness and a little for anger. */
export function moodSmile(m: Moods): number {
  const [joy, sadness, anger] = moodWeights(m)
  return clamp(0.8 * joy - 0.7 * sadness - 0.3 * anger, -1, 1)
}
export const hasMood = (m: Moods) => MOODS.some((k) => m[k] > 0.01)

/** Displacement basis at `p`: (dx, dy) per mood at full weight. */
type Base = Omit<ExprGeo, 'src' | 'tris' | 'basis' | 'still'>
const eyeKeep = (g: Base, p: Point) => g.eyes.reduce((k, eye) => k * smoothstep(0, 0.35 * g.e, dist(p, eye)), 1)
function field(g: Base, p: Point): number[] {
  const out = new Array<number>(10).fill(0)
  const e = g.e
  const keep = smoothstep(0, 0.5 * e, Math.min(p[0] - g.x0, g.x1 - p[0], p[1] - g.y0, g.y1 - p[1])) * eyeKeep(g, p)
  if (!(keep > 0)) return out
  g.sides.forEach((s, si) => {
    const fb = 1 - smoothstep(0, 0.6 * e, dist(p, s.brow))
    const t = clamp((p[0] - s.bc) / s.bh, -1, 1) * s.inner
    const fl = s.lid ? 1 - smoothstep(0, 0.45 * e, dist(p, s.lid)) : 0
    const fc = s.cheek ? 1 - smoothstep(0, 0.5 * e, dist(p, s.cheek)) : 0
    if (!fb && !fl && !fc) return
    MOODS.forEach((k, i) => {
      const c = COEF[k][si]
      out[2 * i] += keep * e * fb * c.pull * s.inner
      out[2 * i + 1] += keep * e * (fb * (c.brow + c.tilt * t) + fl * c.lid + fc * c.cheek)
    })
  })
  return out
}

/**
 * Upper-face geometry for eye and brow polygons (px; either may be missing) in a w*h drawing. Null without eyes and
 * brows, for broken points or eyes under 2 px wide.
 */
export function exprGeometry(
  f: { eyeL?: Point[]; eyeR?: Point[]; browL?: Point[]; browR?: Point[] },
  w: number,
  h: number,
): ExprGeo | null {
  const ok = (pts?: Point[]) => (pts && pts.length >= 3 && finite(pts) ? pts : undefined)
  const pairs = [[ok(f.eyeL), ok(f.browL)], [ok(f.eyeR), ok(f.browR)]].filter(([eye, brow]) => eye || brow) as [Point[] | undefined, Point[] | undefined][]
  if (!pairs.length) return null
  const eyes = pairs.map(([eye]) => eye).filter((x): x is Point[] => !!x)
  const brows = pairs.map(([, brow]) => brow).filter((x): x is Point[] => !!x)
  const width = (pts: Point[]) => box(pts).x1 - box(pts).x0
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length
  const e = eyes.length ? mean(eyes.map(width)) : 0.8 * mean(brows.map(width))
  if (!(e >= 2)) return null
  const centreX = (pts: Point[]) => (box(pts).x0 + box(pts).x1) / 2
  const mids = pairs.map(([eye, brow]) => centreX(brow ?? eye!))
  // The nose lies between the two sides; with one side alone the inner end is unknown and the brow does not tilt.
  const nose = mids.length === 2 ? (mids[0] + mids[1]) / 2 : mids[0]
  const order = mids.length === 2 && mids[0] > mids[1] ? [1, 0] : [0, 1].slice(0, mids.length)
  const sides: Side[] = order.map((i) => {
    const [eye, brow] = pairs[i]
    const eb = eye && box(eye)
    const line = (y: number): Point[] => [[eb!.x0, y], [eb!.x1, y]]
    const b = brow ?? line(eb!.y0 - 0.4 * e)
    const bb = box(b)
    const bc = (bb.x0 + bb.x1) / 2
    return {
      brow: b,
      bc,
      bh: Math.max(1, (bb.x1 - bb.x0) / 2),
      inner: Math.abs(nose - bc) > 1e-6 ? Math.sign(nose - bc) : 0,
      lid: eb ? line(eb.y0 - 0.15 * e) : null,
      cheek: eb ? line(eb.y1 + 0.3 * e) : null,
    }
  })
  const all = box([...eyes.flat(), ...sides.flatMap((s) => s.brow)])
  const m = e
  const g = {
    e,
    x0: Math.max(0, all.x0 - m),
    y0: Math.max(0, all.y0 - m),
    x1: Math.min(w, all.x1 + m),
    y1: Math.min(h, all.y1 + m),
    eyes,
    sides,
  }
  if (!(g.x1 - g.x0 >= 2 && g.y1 - g.y0 >= 2)) return null
  const src: Point[] = []
  const basis = new Float64Array(COLS * ROWS * 10)
  const still = new Float64Array(COLS * ROWS)
  for (let j = 0; j < ROWS; j++)
    for (let i = 0; i < COLS; i++) {
      const p: Point = [g.x0 + ((g.x1 - g.x0) * i) / (COLS - 1), g.y0 + ((g.y1 - g.y0) * j) / (ROWS - 1)]
      basis.set(field(g, p), src.length * 10)
      still[src.length] = eyeKeep(g, p)
      src.push(p)
    }
  const tris: Tri[] = []
  for (let j = 0; j + 1 < ROWS; j++)
    for (let i = 0; i + 1 < COLS; i++) {
      const a = j * COLS + i
      tris.push([a, a + 1, a + COLS], [a + 1, a + COLS + 1, a + COLS])
    }
  return { ...g, src, tris, basis, still }
}

/** Displacement (px) of image point `p` for the moods (the mesh uses the same field at its vertices). */
export function exprDisplace(g: ExprGeo, m: Moods, p: Point): Point {
  const w = moodWeights(m)
  const f = field(g, p)
  return [w.reduce((s, v, i) => s + v * f[2 * i], 0), w.reduce((s, v, i) => s + v * f[2 * i + 1], 0)]
}

/**
 * The warped upper-face mesh for the moods; its outline (`exprOutline`) never moves by itself. `extra` adds an outside
 * displacement (the lip warp's, where its region reaches up here), except in the eyes.
 */
export function exprMesh(g: ExprGeo, m: Moods, extra?: (p: Point) => Point): Mesh {
  const w = moodWeights(m)
  const b = g.basis
  const dst = g.src.map(([x, y], n): Point => {
    let dx = 0
    let dy = 0
    for (let i = 0; i < 5; i++) {
      dx += w[i] * b[n * 10 + 2 * i]
      dy += w[i] * b[n * 10 + 2 * i + 1]
    }
    if (extra && g.still[n] > 0) {
      const [ex, ey] = extra([x, y])
      dx += g.still[n] * ex
      dy += g.still[n] * ey
    }
    return [x + dx, y + dy]
  })
  return { src: g.src, dst, tris: g.tris }
}

/** The mesh rectangle, clockwise from top left, its sides moved inwards by `inset` (see faceOutline). */
export function exprOutline(g: ExprGeo, inset = 0): Point[] {
  const [x0, y0, x1, y1] = [g.x0 + inset, g.y0 + inset, g.x1 - inset, g.y1 - inset]
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
}
