// Expressions for a 3D model that has none of its own, generated from face landmarks the user placed in the model
// editor (look3d.face): mouth shapes aa/ih/ee/oh/ou, blink and the moods joy/sadness/anger/surprise as morph-target
// deltas (`tb_<target>`). Pure and without three.js (unit-tested in tests/face3d.test.ts); vrmPuppet.addFaceMorphs
// reads the vertices, splits the lip line and writes the morph targets.
//
// The 2D warps are reused as they are: the face is projected onto its own front plane (x from the right eye to the
// left one, y down from the eyes towards the mouth), scaled so the eyes are 100 px apart, and each vertex is moved by
// what exprWarp.ts (brows, lids, cheeks per mood) and mouthWarp.ts (lips and jaw, the mood's smile) do to that point
// of a 2D picture; a vertex on the lip line can be told which lip it belongs to (`side`), so the lips part. Only the
// blink is new: in 2D the eyes are parts of their own. A depth gate keeps the back of the head, the ears and the
// eyeballs still (they project into the same plane), and a sphere around the face bounds all.
import { MOODS, type Mood } from './emotion.ts'
import { exprDisplace, exprGeometry, moodSmile, type ExprGeo, type Moods } from './exprWarp.ts'
import { FACE_TARGETS, faceReady, type Face, type Vec3 } from './look3d.ts'
import { displace, mouthGeometry, mouthMotion, seamAt, smoothstep, type MouthGeo } from './mouthWarp.ts'
import { MOOD_PRESETS } from './pose3d.ts'
import type { Point } from './rig.ts'

/** Eye width (the unit of the 2D warps) as a share of the distance between the eye centres. */
export const EYE_WIDTH = 0.45
/** Default mouth width (without corner landmarks), share of the eye distance. */
export const MOUTH_WIDTH = 0.75
/** The 2D face warp strength (PartEditor's Face warp): how far cheeks and chin follow the lips. */
const MOUTH_WARP = 0.5
/** Eye distance in plane px, and the plane's offset so every point is inside the 2D drawing. */
const D = 100
const OFF = 1000
/** Nothing moves farther than this from the face centre (eye distances); the fade starts at FADE. */
export const REACH = 2
const FADE = 1.5
/** Vertices this far behind the face surface (eye distances, fading in between) keep still: ears, back of the head. */
const DEPTH = [0.3, 0.7]
/** No vertex moves farther than this (eye distances), whatever the warps say. */
export const MAX_SHIFT = 0.35
/** Representative opening and width (pose3d.mouthWeights) of each mouth shape. */
const MOUTH_SHAPES = { aa: [1, 0], ih: [0.5, 1], ee: [1, 1], oh: [1, -1], ou: [0.5, -1] } as const
/** Eye centre to brow (eye widths) when no brow is placed: exprWarp's assumed brow line. */
const BROW_GAP = 0.75
/**
 * Blink, shares of the eye-to-brow distance: skin up to LID_UP above the eye centre and LID_DOWN below it closes onto
 * the centre line (the eye between them vanishes into a lid line); the motion fades out by LID_FADE, below the brow.
 */
const LID_UP = 0.45
const LID_DOWN = 0.35
const LID_FADE = 0.85
/** The closed lid line sags this much (eye widths) in the middle; the lids close over LID_HALF eye widths each side. */
const LID_SAG = 0.06
const LID_HALF = 0.55
/** Thickness (eye widths) and colour of the drawn closed lid. */
const LID_LINE = 0.1
const LID_COLOUR = 0x2b1d1a
/** The lip cut is made this far: half mouth widths along the mouth, lip thicknesses across it (vrmPuppet.splitLips). */
const CUT_REACH = 1.3
/**
 * Mouth interior (shares of half the mouth width): its edges lie INTERIOR_EDGE behind the surface at the lip line, its
 * middle INTERIOR_DEPTH deeper; it reaches INTERIOR_REACH past the corners and INTERIOR_LAP of the thinner lip above
 * and below the line (hidden behind the lips). Colours from the upper to the lower edge.
 */
const INTERIOR_EDGE = 0.08
export const INTERIOR_DEPTH = 0.6
const INTERIOR_REACH = 1.2
/** Past the corners the pocket tucks this much further back (share of half the mouth width), behind the skin. */
const INTERIOR_TUCK = 0.4
const INTERIOR_LAP = 1
const INTERIOR_COLOURS = [0x4a1c20, 0x2a0c0e, 0x12060a, 0x0e0405, 0x12060a, 0x2a0c0e, 0x4a1c20]

export interface FaceFrame {
  /** Origin (between the eyes) and axes in head-local space: x to the figure's left, y up, z forward. */
  o: Vec3
  ax: Vec3
  ay: Vec3
  az: Vec3
  /** Plane px per model unit. */
  s: number
  /** Eye width (plane px), the eyes (plane x, y and depth z), the face centre and the surface depth at eyes and mouth. */
  e: number
  eyes: Vec3[]
  /** Per eye: distance (plane px) from its centre up to its brow. */
  browGap: number[]
  centre: Vec3
  eyeY: number
  mouthY: number
  eyeZ: number
  mouthZ: number
  /** Depth (plane px) of the mouth corners. */
  cornerZ: number
  expr: ExprGeo
  mouth: MouthGeo
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2])
const unit = (a: Vec3): Vec3 => scale(a, 1 / len(a))
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, scale(sub(b, a), t))
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const SWAP: Record<string, keyof Face> = { eyeL: 'eyeR', eyeR: 'eyeL', browL: 'browR', browR: 'browL', mouthL: 'mouthR', mouthR: 'mouthL', mouth: 'mouth', lipU: 'lipU', lipL: 'lipL' }

/** Where the lips meet: the mouth centre, else between the lips (the upper lip is usually the thinner one). */
const seamPoint = (f: Face): Vec3 => f.mouth ?? mix(f.lipU!, f.lipL!, 0.45)

/**
 * The face frame from the landmarks, or null while the eyes or the lips (or, in older faces, the mouth centre) are
 * missing or degenerate (eyes on one spot, mouth on the eye line). `forward` (head-local, optional) is where the model
 * faces: landmarks given for the wrong sides are swapped so the frame's z points out of the face.
 */
export function faceFrame(face: Face, forward?: Vec3): FaceFrame | null {
  let f = faceReady(face)
  if (!f) return null
  const axes = (f: Face) => {
    const o = scale(add(f.eyeL!, f.eyeR!), 0.5)
    const x = sub(f.eyeL!, f.eyeR!)
    const d = len(x)
    const ax = unit(x)
    const up = sub(o, seamPoint(f))
    const ay0 = sub(up, scale(ax, dot(up, ax)))
    if (!(d > 0) || !(len(ay0) > 0.2 * d)) return null
    const ay = unit(ay0)
    return { o, d, ax, ay, az: cross(ax, ay) }
  }
  let a = axes(f)
  if (a && forward && dot(a.az, forward) < 0) {
    const g: Face = {}
    for (const [k, v] of Object.entries(f)) g[SWAP[k]] = v
    f = g
    a = axes(f)
  }
  if (!a || ![...a.o, ...a.ax, ...a.ay, ...a.az].every(Number.isFinite)) return null
  const { o, d, ax, ay, az } = a
  const s = D / d
  // Plane px: x right in the picture (the figure's left), y down, z towards the viewer.
  const plane = (p: Vec3): Vec3 => {
    const r = sub(p, o)
    return [OFF + s * dot(r, ax), OFF - s * dot(r, ay), s * dot(r, az)]
  }
  const e = EYE_WIDTH * D
  const ellipse = ([x, y]: Vec3): Point[] => Array.from({ length: 8 }, (_, i) => [x + 0.5 * e * Math.cos((i * Math.PI) / 4), y + 0.2 * e * Math.sin((i * Math.PI) / 4)])
  const strip = ([x, y]: Vec3): Point[] => [[x - 0.5 * e, y - 0.08 * e], [x + 0.5 * e, y - 0.08 * e], [x + 0.5 * e, y + 0.08 * e], [x - 0.5 * e, y + 0.08 * e]]
  const eyes = [plane(f.eyeL!), plane(f.eyeR!)]
  const brows = [f.browL && plane(f.browL), f.browR && plane(f.browR)]
  const expr = exprGeometry({ eyeL: ellipse(eyes[0]), eyeR: ellipse(eyes[1]), browL: brows[0] && strip(brows[0]), browR: brows[1] && strip(brows[1]) }, 2 * OFF, 2 * OFF)
  const m = plane(seamPoint(f))
  const half = (MOUTH_WIDTH * D) / 2
  const cl: Point = f.mouthR ? (plane(f.mouthR).slice(0, 2) as Point) : [m[0] - half, m[1]]
  const cr: Point = f.mouthL ? (plane(f.mouthL).slice(0, 2) as Point) : [m[0] + half, m[1]]
  const h = Math.hypot(cr[0] - cl[0], cr[1] - cl[1]) / 2
  // Lip outlines through the corners, the outer lip edge and the point where the lips meet (so the seam runs there).
  const top = f.lipU ? plane(f.lipU)[1] : m[1] - 0.3 * h
  const bottom = f.lipL ? plane(f.lipL)[1] : m[1] + 0.4 * h
  const seam: Point = [m[0], m[1]]
  const mouth = mouthGeometry([cl, [m[0], Math.min(top, m[1] - 1)], cr, seam], [cr, [m[0], Math.max(bottom, m[1] + 1)], cl, seam], [cl, cr], MOUTH_WARP)
  if (!expr || !mouth) return null
  const eyeY = (eyes[0][1] + eyes[1][1]) / 2
  const corners = [f.mouthL, f.mouthR].filter((c): c is Vec3 => !!c).map((c) => plane(c)[2])
  return {
    o, ax, ay, az, s, e, eyes,
    browGap: eyes.map((eye, i) => {
      const b = brows[i]
      return b && eye[1] - b[1] > 0.3 * e ? eye[1] - b[1] : BROW_GAP * e
    }),
    centre: [(eyes[0][0] + eyes[1][0] + 2 * m[0]) / 4, (eyeY + m[1]) / 2, (eyes[0][2] + eyes[1][2] + 2 * m[2]) / 4],
    eyeY,
    mouthY: m[1],
    eyeZ: (eyes[0][2] + eyes[1][2]) / 2,
    mouthZ: m[2],
    // Without corner landmarks the mouth is assumed to curve back a little towards its corners.
    cornerZ: corners.length ? corners.reduce((a, b) => a + b, 0) / corners.length : m[2] - 0.3 * h,
    expr,
    mouth,
  }
}

/** Where each eye's skin closes (plane y, down +) at x: a little below the eye centre in the middle, a gentle arc. */
const lidY = (f: FaceFrame, i: number, x: number) => f.eyes[i][1] + LID_SAG * f.e * Math.max(0, 1 - ((x - f.eyes[i][0]) / (LID_HALF * f.e)) ** 2)

/**
 * Vertical lid motion (plane px, down +) of point (x, y) for a full blink: skin above each eye comes down onto its lid
 * line and skin below comes up to it, so the eye between them closes completely (no area left, nothing smeared
 * sideways: the motion is purely vertical); brow and cheek stay. lidLines draws the closed lid on top.
 */
function blinkAt(f: FaceFrame, x: number, y: number): number {
  const e = f.e
  let out = 0
  f.eyes.forEach(([ex], i) => {
    const g = 1 - smoothstep(LID_HALF * e, (LID_HALF + 0.35) * e, Math.abs(x - ex))
    if (!(g > 0)) return
    const gap = f.browGap[i]
    const dy = y - lidY(f, i, x)
    // Distance h from the lid line becomes h * smoothstep(...): 0 (closed) near the eye, unchanged farther out.
    out += dy < 0 ? g * -dy * (1 - smoothstep(LID_UP * gap, LID_FADE * gap, -dy)) : -g * dy * (1 - smoothstep(LID_DOWN * gap, LID_FADE * gap, dy))
  })
  return out
}

const ONE = (k: Mood): Moods => Object.fromEntries(MOODS.map((m) => [m, m === k ? 1 : 0])) as Moods
const MOOD_OF = Object.fromEntries(Object.entries(MOOD_PRESETS).map(([mood, preset]) => [preset, mood])) as Record<string, Mood>

/** Head-local point -> plane px (x right in the picture, y down, z towards the viewer), and back. */
export const toPlane = (f: FaceFrame, p: Vec3): Vec3 => {
  const r = sub(p, f.o)
  return [OFF + f.s * dot(r, f.ax), OFF - f.s * dot(r, f.ay), f.s * dot(r, f.az)]
}
const fromPlane = (f: FaceFrame, [x, y, z]: Vec3): Vec3 => add(f.o, add(scale(f.ax, (x - OFF) / f.s), add(scale(f.ay, (OFF - y) / f.s), scale(f.az, z / f.s))))
const toLip = (g: MouthGeo, [x, y]: Point): Point => [(x - g.c[0]) * g.u[0] + (y - g.c[1]) * g.u[1], (x - g.c[0]) * g.v[0] + (y - g.c[1]) * g.v[1]]

/** How much a plane point moves at all (0..1): within reach of the face, not behind it, not in an eyeball. */
function gateAt(f: FaceFrame, x: number, y: number, z: number): number {
  if (![x, y, z].every(Number.isFinite)) return 0
  let gate = 1 - smoothstep(FADE * D, REACH * D, Math.hypot(x - f.centre[0], y - f.centre[1], z - f.centre[2]))
  if (!(gate > 0)) return 0
  // How deep behind the surface (between the eye and the mouth depth), and outside each eyeball (a sphere behind the eye).
  const t = clamp((y - f.eyeY) / (f.mouthY - f.eyeY || 1), 0, 1)
  gate *= 1 - smoothstep(DEPTH[0] * D, DEPTH[1] * D, f.eyeZ + (f.mouthZ - f.eyeZ) * t - z)
  const ball = 0.5 * f.e
  for (const [ex, ey, ez] of f.eyes) gate *= smoothstep(0.7 * ball, 0.95 * ball, Math.hypot(x - ex, y - ey, z - (ez - ball)))
  return gate
}

/**
 * Where a head-local point lies at the mouth: along it (plane px, 0 in the middle, the corners at +-`half`) and how
 * far from the lip line (+ below; beyond the corners the line runs on straight); null outside the face (gateAt 0),
 * beyond CUT_REACH half mouth widths or farther from the line than CUT_REACH lip thicknesses (vrmPuppet.splitLips).
 */
export function lipPos(f: FaceFrame, p: Vec3): { along: number; off: number; half: number } | null {
  const [x, y, z] = toPlane(f, p)
  const g = f.mouth
  const [along, v] = toLip(g, [x, y])
  const off = v - seamAt(g, along)
  if (!(Math.abs(along) < CUT_REACH * g.half && Math.abs(off) < CUT_REACH * (g.upTh + g.lowTh)) || !(gateAt(f, x, y, z) > 0)) return null
  return { along, off, half: g.half }
}

/** Plane displacement (px, y down) of plane point `pt` for target `t` at full weight; `side` 0/1 = upper/lower lip. */
function shift(f: FaceFrame, t: string, pt: Point, side: 0 | 1): Point {
  if (t in MOUTH_SHAPES) {
    const [open, wide] = MOUTH_SHAPES[t as keyof typeof MOUTH_SHAPES]
    return displace(f.mouth, mouthMotion(f.mouth, open, wide), pt, side)
  }
  if (t === 'blink') return [0, blinkAt(f, pt[0], pt[1])]
  const m = ONE(MOOD_OF[t])
  const [ux, uy] = exprDisplace(f.expr, m, pt)
  const [mx, my] = displace(f.mouth, mouthMotion(f.mouth, 0, 0, moodSmile(m)), pt, side)
  return [ux + mx, uy + my]
}

/** Writes the plane displacement (dx, dy, dz) scaled by `k` and capped at MAX_SHIFT as head-local units into `out` at `i`. */
function put(f: FaceFrame, out: Float32Array, i: number, [dx, dy]: Point, k: number, dz = 0): boolean {
  const c = k * Math.min(1, (MAX_SHIFT * D) / (Math.hypot(dx, dy) || 1))
  const d = add(sub(scale(f.ax, (c * dx) / f.s), scale(f.ay, (c * dy) / f.s)), scale(f.az, dz / f.s))
  out.set(d, i * 3)
  return d.some((v) => v !== 0)
}

/**
 * Displacement (head-local units) of head-local point `p` at full weight of each FACE_TARGETS entry, 3 numbers per
 * target in that order; null when the point does not move at all (outside the face, behind it, in an eyeball).
 * `side` says which lip the point belongs to (0 upper, 1 lower); by default the side of the lip line it is on.
 */
export function faceDeltas(f: FaceFrame, p: Vec3, side?: 0 | 1): Float32Array | null {
  const [x, y, z] = toPlane(f, p)
  const gate = gateAt(f, x, y, z)
  if (!(gate > 0)) return null
  const pt: Point = [x, y]
  const l = toLip(f.mouth, pt)
  const s = side ?? (l[1] > seamAt(f.mouth, l[0]) ? 1 : 0)
  const out = new Float32Array(FACE_TARGETS.length * 3)
  let any = false
  FACE_TARGETS.forEach((target, i) => {
    if (put(f, out, i, shift(f, target, pt, s), gate)) any = true
  })
  return any ? out : null
}

/**
 * The front-most surface depth (plane z) near a plane point, from plane points (x, y, z triples) of the face's
 * vertices: `(x, y, r)` gives the largest z within `r` px, or null where there is no vertex.
 */
export function surface(points: ArrayLike<number>, cell = 4): (x: number, y: number, r: number) => number | null {
  const grid = new Map<number, number[]>()
  const key = (i: number, j: number) => i * 100003 + j
  for (let k = 0; k + 2 < points.length; k += 3) {
    const id = key(Math.floor(points[k] / cell), Math.floor(points[k + 1] / cell))
    const c = grid.get(id)
    if (c) c.push(k)
    else grid.set(id, [k])
  }
  return (x, y, r) => {
    let best: number | null = null
    for (let i = Math.floor((x - r) / cell); i <= Math.floor((x + r) / cell); i++)
      for (let j = Math.floor((y - r) / cell); j <= Math.floor((y + r) / cell); j++)
        for (const k of grid.get(key(i, j)) ?? [])
          if (Math.hypot(points[k] - x, points[k + 1] - y) <= r && (best === null || points[k + 2] > best)) best = points[k + 2]
    return best
  }
}

/** Head-local positions, triangles, vertex colours and deltas per FACE_TARGETS entry of a generated mesh. */
export interface Extra {
  position: Float32Array
  color: Float32Array
  index: number[]
  deltas: Float32Array[]
}

/** A grid of `rows` x `cols` points (row-major) with its triangles and room for colours and deltas. */
function grid(rows: number, cols: number): Extra {
  const n = rows * cols
  const index: number[] = []
  for (let r = 0; r + 1 < rows; r++)
    for (let c = 0; c + 1 < cols; c++) {
      const a = r * cols + c
      index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1)
    }
  return { position: new Float32Array(n * 3), color: new Float32Array(n * 3), index, deltas: FACE_TARGETS.map(() => new Float32Array(n * 3)) }
}
const rgb = (hex: number): Vec3 => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]

/**
 * The mouth interior: a curved pocket behind the lip line, `cols` across (a little past the corners) and ROWS from the
 * upper to the lower lip. Its upper rows move with the upper lip and its lower rows with the lower lip and the jaw,
 * the middle rows lie deeper, so through the opening it reads as a rounded dark cavity, darkest at the back (vertex
 * colours). Its edges start a little above and below the lip line and behind the surface there (`zAt`, surface; else
 * from the landmarks), so the lips hide them while the mouth is closed and from the side; teeth inside the mouth lie
 * in front of its deep middle. Blink does not move it.
 */
export function mouthInterior(f: FaceFrame, zAt?: (x: number, y: number, r: number) => number | null, cols = 25): Extra {
  const g = f.mouth
  const rows = INTERIOR_COLOURS.length
  const out = grid(rows, cols)
  const tmp = new Float32Array(FACE_TARGETS.length * 3)
  const lip = Math.min(g.upTh, g.lowTh)
  for (let c = 0; c < cols; c++) {
    const u = ((2 * c) / (cols - 1) - 1) * INTERIOR_REACH
    const x = u * g.half
    const xs = clamp(x, -g.half, g.half)
    const v = seamAt(g, x)
    const at = (dv: number): Point => [g.c[0] + x * g.u[0] + (v + dv) * g.v[0], g.c[1] + x * g.u[1] + (v + dv) * g.v[1]]
    // Rounded ends: the pocket narrows to nothing just past the corners.
    const round = Math.max(0, 1 - (u / INTERIOR_REACH) ** 2) ** 0.25
    const line = at(0)
    const z = (zAt?.(line[0], line[1], 0.6 * lip) ?? f.mouthZ + (f.cornerZ - f.mouthZ) * Math.min(1, u * u)) - INTERIOR_EDGE * g.half - INTERIOR_TUCK * g.half * smoothstep(0.85, INTERIOR_REACH, Math.abs(u))
    // The lips' motion at this point of the line (at the corner beyond them).
    const seamPt: Point = [g.c[0] + xs * g.u[0] + seamAt(g, xs) * g.v[0], g.c[1] + xs * g.u[1] + seamAt(g, xs) * g.v[1]]
    for (let r = 0; r < rows; r++) {
      const t = r / (rows - 1)
      const i = r * cols + c
      const p = at((2 * t - 1) * INTERIOR_LAP * lip * round)
      const depth = INTERIOR_DEPTH * g.half * Math.sin(Math.PI * t) * round
      out.position.set(fromPlane(f, [p[0], p[1], z - depth]), i * 3)
      out.color.set(rgb(INTERIOR_COLOURS[r]), i * 3)
      FACE_TARGETS.forEach((target, j) => {
        if (target === 'blink') return
        const [ux, uy] = shift(f, target, seamPt, 0)
        const [lx, ly] = shift(f, target, seamPt, 1)
        put(f, tmp, j, [ux + (lx - ux) * t, uy + (ly - uy) * t], 1)
        out.deltas[j].set(tmp.subarray(j * 3, j * 3 + 3), i * 3)
      })
    }
  }
  return out
}

/**
 * The closed lids: per eye a thin dark arc on its lid line (lidY), just in front of the surface (`zAt`, the front-most
 * skin that closes there; else from the landmark). Its two rows lie on each other (no area) until the blink spreads
 * them to LID_LINE eye widths, thickest in the middle.
 */
export function lidLines(f: FaceFrame, zAt?: (x: number, y: number, r: number) => number | null, cols = 17): Extra {
  const e = f.e
  const out = grid(4, cols)
  const tmp = new Float32Array(FACE_TARGETS.length * 3)
  const b = FACE_TARGETS.indexOf('blink')
  f.eyes.forEach(([ex, , ez], eye) => {
    for (let c = 0; c < cols; c++) {
      const u = (2 * c) / (cols - 1) - 1
      const x = ex + u * LID_HALF * e
      const y = lidY(f, eye, x)
      const z = (zAt?.(x, y, LID_UP * f.browGap[eye]) ?? ez - 0.2 * e * u * u) + 0.02 * e
      const th = LID_LINE * e * Math.sqrt(1 - u * u)
      for (const side of [0, 1]) {
        // Rows 0/1 are the first eye's top/bottom, rows 2/3 the second's (a 4-row grid; the triangles between the
        // eyes' rows are degenerate while open and are dropped below).
        const i = (eye * 2 + side) * cols + c
        out.position.set(fromPlane(f, [x, y, z]), i * 3)
        out.color.set(rgb(LID_COLOUR), i * 3)
        put(f, tmp, b, [0, side ? th / 2 : -th / 2], 1)
        out.deltas[b].set(tmp.subarray(b * 3, b * 3 + 3), i * 3)
      }
    }
  })
  // Only the triangles of each eye's own two rows.
  out.index = out.index.filter((_, k) => Math.floor(Math.floor(k / 6) / (cols - 1)) !== 1)
  return out
}

/** Solves J x = d for a 3x3 matrix in column order (J's columns are where the unit axes go); null when singular. */
export function solve3(j: ArrayLike<number>, d: Vec3): Vec3 | null {
  const [a, b, c, e, f, g, h, i, k] = Array.from(j)
  // Columns (a b c), (e f g), (h i k): x * col0 + y * col1 + z * col2 = d (Cramer's rule).
  const col = (u: Vec3, v: Vec3, w: Vec3) => dot(u, cross(v, w))
  const c0: Vec3 = [a, b, c]
  const c1: Vec3 = [e, f, g]
  const c2: Vec3 = [h, i, k]
  const det = col(c0, c1, c2)
  if (!(Math.abs(det) > 1e-12)) return null
  const x: Vec3 = [col(d, c1, c2) / det, col(c0, d, c2) / det, col(c0, c1, d) / det]
  return x.every(Number.isFinite) ? x : null
}
