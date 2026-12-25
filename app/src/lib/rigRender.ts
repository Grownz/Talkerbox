// Canvas renderer for a rigged character (part editor preview and avatar window) and its pure maths.
// Parts are cut from the source image (part polygon within the mask) and drawn transformed about their pivots on top
// of the base image. With `rig.fill` the area moving parts uncover is cut out or filled in the base layer, which is
// computed once per load (`baseLayer`); with mode `none` it keeps the original pixels.
import { applyFill, dilate, fillPolygons, movingParts, overlayColours, rasterize } from './fillUnder.ts'
import { MAX_BEND, limbGeometry, limbMesh, pastJoint, type LimbGeo } from './limbMesh.ts'
import { exprGeometry, exprMesh, exprOutline, hasMood, moodSmile, type ExprGeo } from './exprWarp.ts'
import { resample } from './maskGeometry.ts'
import { faceDisplace, faceMesh, faceOutline, gapPolygon, growInto, lipMesh, mouthGeometry, mouthMotion, triAffineInto, type Mesh, type MouthGeo, type Motion } from './mouthWarp.ts'
import { DEFAULT_WARP, maskOutline, type PartRole, type Point, type Rig, type RigPart } from './rig.ts'

/**
 * Animation state: `mouth` and `blink` 0..1, `wide` the mouth shape (-1 round .. 1 wide, viseme.ts), limb angles and
 * `sway` in degrees (positive = clockwise), `lift` the whole figure's vertical shift as a share of the image height
 * (positive = down; breathing and the speech bob). The caller moves the picture by `lift`; soft parts lag behind it.
 * `joy`, `sadness`, `anger`, `surprise` and `thinking` 0..1: how much of each mood the face shows (poseGen.ts eases them).
 * `elbowL`, `elbowR`, `kneeL`, `kneeR`: bend in degrees of the limbs that have a joint, 0 straight, positive clockwise
 * like the other angles; `bendSign` turns a flex (towards the body in a frontal picture) into this sign per side.
 */
export interface Pose {
  mouth: number
  wide: number
  blink: number
  armL: number
  armR: number
  legL: number
  legR: number
  sway: number
  lift: number
  joy: number
  sadness: number
  anger: number
  surprise: number
  thinking: number
  /** 1 while a greeting is spoken (3D characters wave). */
  greet: number
  elbowL: number
  elbowR: number
  kneeL: number
  kneeR: number
}
export const REST: Pose = {
  mouth: 0, wide: 0, blink: 0, armL: 0, armR: 0, legL: 0, legR: 0, sway: 0, lift: 0, joy: 0, sadness: 0, anger: 0, surprise: 0, thinking: 0,
  greet: 0, elbowL: 0, elbowR: 0, kneeL: 0, kneeR: 0,
}
export const LIMB_ROLES = ['armL', 'armR', 'legL', 'legR'] as const
/** The pose angle that bends each limb role at its joint. */
export const JOINT_POSE = { armL: 'elbowL', armR: 'elbowR', legL: 'kneeL', legR: 'kneeR' } as const
/**
 * Sign that turns a flex into a pose angle: the limbs on the image's right (armL, legL in a frontal picture) flex
 * towards the body clockwise (positive), those on the image's left anticlockwise.
 */
export const bendSign = (role: PartRole) => (role === 'armR' || role === 'legR' ? -1 : 1)
export const DEFAULT_LID = '#d9a882'
export const DEFAULT_MOUTH = '#3a1016'

/** 2D affine matrix in canvas order [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f. */
export type Mat = [number, number, number, number, number, number]
export const IDENTITY: Mat = [1, 0, 0, 1, 0, 0]

/** m * n: applies n first, then m. */
export function mul(m: Mat, n: Mat): Mat {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ]
}
export const apply = (m: Mat, [x, y]: Point): Point => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
export function rotateAbout(deg: number, [px, py]: Point): Mat {
  const r = (deg * Math.PI) / 180
  const c = Math.cos(r)
  const s = Math.sin(r)
  return [c, s, -s, c, px - c * px + s * py, py - s * px - c * py]
}
export const scaleAbout = (sx: number, sy: number, [px, py]: Point): Mat => [sx, 0, 0, sy, px - sx * px, py - sy * py]
export const isIdentity = (m: Mat) => m.every((v, i) => Math.abs(v - IDENTITY[i]) < 1e-9)

export function bbox(pts: Point[]) {
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}
const centre = (pts: Point[]): Point => {
  const b = bbox(pts)
  return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]
}

/**
 * Pivot a new part starts with: arms, hands and legs turn about the middle of their top end (shoulder, wrist, hip
 * for a figure standing upright); everything else about the centre of its bounding box.
 */
export function defaultPivot(role: PartRole, polygon: Point[]): Point {
  if (!polygon.length) return [0.5, 0.5]
  const b = bbox(polygon)
  const cx = (b.x0 + b.x1) / 2
  return /^(arm|hand|leg|soft)/.test(role) ? [cx, b.y0 + (b.y1 - b.y0) * 0.08] : [cx, (b.y0 + b.y1) / 2]
}

/** The pose angle that turns a part of this role (hands only follow their parent). */
export const poseAngle = (role: PartRole, pose: Pose) => ((LIMB_ROLES as readonly string[]).includes(role) ? pose[role as (typeof LIMB_ROLES)[number]] : 0)

/** Bend (degrees, clamped to +-MAX_BEND) of a limb part at its joint; 0 without a joint. */
export function jointBend(part: Pick<RigPart, 'role' | 'joint'>, pose: Pose): number {
  const key = part.joint && (JOINT_POSE as Partial<Record<PartRole, keyof Pose>>)[part.role]
  return key ? Math.max(-MAX_BEND, Math.min(MAX_BEND, pose[key] || 0)) : 0
}

/**
 * Bend of a limb as drawn at w*h: jointBend, further limited to what its bend mesh takes without folding
 * (LimbGeo.maxBend). The mesh and the parts hanging on the limb both use this, so they stay together.
 */
export function limbBend(part: RigPart, pose: Pose, w: number, h: number): number {
  const bend = jointBend(part, pose)
  const geo = bend ? limbGeo(part, w, h) : null
  return geo ? Math.max(-geo.maxBend, Math.min(geo.maxBend, bend)) : bend
}

/**
 * Transform of a part in image pixels (w*h): its own rotation about its pivot, then its parents'. A part hanging on a
 * limb past its joint (a hand) also turns with the limb's bend about the joint, before the limb's own rotation.
 */
export function partMatrix(parts: RigPart[], part: RigPart, pose: Pose, w: number, h: number): Mat {
  let m = IDENTITY
  let cur: RigPart | undefined = part
  let child: RigPart | undefined
  for (let depth = 0; cur && depth <= parts.length; depth++) {
    const bend = child ? limbBend(cur, pose, w, h) : 0
    // The chain comes from the cached geometry (per part object and size), not a new scan of the polygon.
    const chain = bend ? limbGeo(cur, w, h)?.chain : null
    if (chain && child && pastJoint(chain, [child.pivot[0] * w, child.pivot[1] * h])) m = mul(rotateAbout(bend, chain[1]), m)
    m = mul(rotateAbout(poseAngle(cur.role, pose), [cur.pivot[0] * w, cur.pivot[1] * h]), m)
    child = cur
    const parent: string | undefined = cur.parent
    cur = parent === undefined ? undefined : parts.find((q) => q.id === parent)
  }
  return m
}

/** Where the closing lids meet, as a fraction of the eye height from its top: the upper lid does 2/3 of the travel. */
export const LID_MEET = 2 / 3

/**
 * Blink of an eye spanning `y0` (top, upper lid) to `y1` (bottom, lower lid), closed 0..1: the eye texture squashes
 * vertically about the line y0 + LID_MEET * (y1 - y0), so the upper lid moves down by 2/3 * closed * height and the
 * lower lid up by 1/3 * closed * height; fully closed they meet 1/3 of the height above the lower lid.
 */
export const blinkMatrix = (y0: number, y1: number, closed: number): Mat =>
  scaleAbout(1, 1 - Math.min(1, Math.max(0, closed)), [0, y0 + LID_MEET * (y1 - y0)])

export const scalePolygon = (pts: Point[], sx: number, sy: number, about: Point) => pts.map((p) => apply(scaleAbout(sx, sy, about), p))

/**
 * Open-mouth area for opening `open` (0..1): the stored open shape scaled vertically about its centre, or without one
 * a shrunk copy of the mouth polygon (80 % wide, up to 70 % high). The viseme shape `wide` (-1..1) makes it up to
 * 20 % wider or narrower (and a wide one a little flatter). Null when closed or without a mouth part.
 */
export function mouthOpenPolygon(rig: Pick<Rig, 'parts' | 'mouth'>, open: number, wide = 0): Point[] | null {
  const m = Math.min(1, Math.max(0, open))
  const part = rig.parts.find((p) => p.role === 'mouth')
  if (!part || m <= 0) return null
  const w = Math.min(1, Math.max(-1, wide || 0))
  const sx = 1 + 0.2 * w
  const sy = 1 - 0.3 * Math.max(0, w)
  const inner = rig.mouth?.interior
  if (inner && inner.length >= 3) return scalePolygon(inner, sx, m * sy, centre(inner))
  return scalePolygon(part.polygon, 0.8 * sx, 0.7 * m * sy, centre(part.polygon))
}

/** Lip geometry of a rig in the pixels of a w*h drawing; null without a mouth part and both lips. */
export function rigMouthGeo(rig: Pick<Rig, 'parts' | 'mouth'>, w: number, h: number): MouthGeo | null {
  const m = rig.mouth
  if (!m?.lipUpper || !m.lipLower || !rig.parts.some((p) => p.role === 'mouth')) return null
  const px = (pts: Point[]) => pts.map(([x, y]): Point => [x * w, y * h])
  return mouthGeometry(px(m.lipUpper), px(m.lipLower), m.corners && (px(m.corners) as [Point, Point]), m.warp ?? DEFAULT_WARP)
}

/** Average colour (`#rrggbb`) just outside a polygon (pixel units of the w*h RGBA image), e.g. the skin around an eye. */
export function sampleRing(rgba: ArrayLike<number>, w: number, h: number, polygon: Point[]): string | null {
  if (polygon.length < 3) return null
  const c = centre(polygon)
  const sum = [0, 0, 0]
  let n = 0
  for (const [x, y] of resample(polygon, 64)) {
    const dx = x - c[0]
    const dy = y - c[1]
    const l = Math.hypot(dx, dy) || 1
    // 15 % farther out plus 2 px, so the sample lands beside the outline, not on it.
    const px = Math.round(x + dx * 0.15 + (dx / l) * 2)
    const py = Math.round(y + dy * 0.15 + (dy / l) * 2)
    if (px < 0 || py < 0 || px >= w || py >= h) continue
    const i = (py * w + px) * 4
    for (let k = 0; k < 3; k++) sum[k] += rgba[i + k]
    n++
  }
  if (!n) return null
  return '#' + sum.map((v) => Math.round(v / n).toString(16).padStart(2, '0')).join('')
}

const isEye = (r: PartRole) => r === 'eyeL' || r === 'eyeR'

function trace(ctx: CanvasRenderingContext2D, pts: Point[], w: number, h: number) {
  ctx.beginPath()
  for (const [x, y] of pts) ctx.lineTo(x * w, y * h)
  ctx.closePath()
}

/** Textures of a rig cut once (base within the mask, each part within mask and outline), drawn at w*h. */
export interface RigSprites {
  base: CanvasImageSource
  parts: Map<string, PartSprite>
}
type PartSprite = { img: CanvasImageSource; x: number; y: number; lid?: CanvasImageSource }

/** A cw*ch canvas showing the w*h drawing of `src` from (x, y), within every (normalised) clip polygon, or a fill. */
function cut(src: CanvasImageSource, w: number, h: number, x: number, y: number, cw: number, ch: number, clip: Point[][], fill?: string) {
  const c = document.createElement('canvas')
  c.width = Math.max(1, cw)
  c.height = Math.max(1, ch)
  const g = c.getContext('2d')!
  g.translate(-x, -y)
  for (const pts of clip) {
    trace(g, pts, w, h)
    g.clip()
  }
  if (fill) {
    g.fillStyle = fill
    g.fillRect(x, y, cw, ch)
  } else g.drawImage(src, 0, 0, w, h)
  return c
}

export type Tex = { img: HTMLCanvasElement; x: number; y: number }

/**
 * How far a moving part's texture reaches beyond its polygon (px at w*h, about 0.25 % of the long side, at least 3): it overlaps
 * its neighbours by this much, so no gap or line opens at a joint. The base layer's hole under the part is grown by the
 * same amount, so no rim of the old picture stays behind when the part moves.
 */
export const featherPx = (w: number, h: number) => Math.max(3, Math.round(Math.max(w, h) / 400))

/**
 * Texture of a part that moves against its neighbours (limb, hand, soft part): its polygon within the mask, but with
 * an edge that fades out over `featherPx` outside the polygon instead of ending sharply. At rest the overlap shows
 * the same picture as under it; when the part turns, the faded edge hides the joint where two sharp edges would show
 * a line (anti-aliased edges that no longer meet) or a gap. The mask outline stays sharp.
 */
function featheredPart(src: CanvasImageSource, w: number, h: number, p: RigPart, outline: Point[] | null): Tex {
  const d = featherPx(w, h)
  const pad = d * 3
  const b = bbox(p.polygon)
  const x = Math.floor(b.x0 * w) - pad
  const y = Math.floor(b.y0 * h) - pad
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(b.x1 * w) + pad - x)
  c.height = Math.max(1, Math.ceil(b.y1 * h) + pad - y)
  const g = c.getContext('2d')!
  g.translate(-x, -y)
  g.save()
  if (outline) {
    trace(g, outline, w, h)
    g.clip()
  }
  g.drawImage(src, 0, 0, w, h)
  g.restore()
  // Keep the picture where the polygon, grown by d and blurred, is opaque (one mask, drawn once: two destination-in
  // passes would keep only what both cover).
  const m = document.createElement('canvas')
  m.width = c.width
  m.height = c.height
  const mg = m.getContext('2d')!
  mg.translate(-x, -y)
  mg.filter = `blur(${d / 4}px)`
  trace(mg, p.polygon, w, h)
  mg.fillStyle = '#fff'
  mg.strokeStyle = '#fff'
  mg.lineWidth = 2 * d
  mg.lineJoin = 'round'
  mg.fill()
  mg.stroke()
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.globalCompositeOperation = 'destination-in'
  g.drawImage(m, 0, 0)
  return { img: c, x, y }
}
interface MouthTex {
  key: string
  rig: Rig
  w: number
  h: number
  geo: MouthGeo
  /** Base texture around the mouth for the face warp (null with warp 0), and the two lips. */
  face: Tex | null
  upper: Tex
  lower: Tex
}
// Lip and face textures are cut once per source image and lip definition, in the editor preview as well.
const mouthCache = new WeakMap<object, MouthTex>()

function mouthTextures(rig: Rig, src: CanvasImageSource, w: number, h: number): MouthTex | null {
  const m = rig.mouth
  if (!m?.lipUpper || !m.lipLower || !rig.parts.some((p) => p.role === 'mouth')) return null
  const hit = mouthCache.get(src as object)
  if (hit?.rig === rig && hit.w === w && hit.h === h) return hit // same rig object: no need to compare its data
  const outline = maskOutline(rig)
  const key = JSON.stringify([m.lipUpper, m.lipLower, m.corners, m.warp, outline, w, h])
  if (hit?.key === key) {
    hit.rig = rig
    return hit
  }
  const geo = rigMouthGeo(rig, w, h)
  if (!geo) return null
  const clip = outline ? [outline] : []
  const tex = (pts: Point[], poly?: Point[]): Tex => {
    const b = bbox(pts)
    const x = Math.max(0, Math.floor(b.x0))
    const y = Math.max(0, Math.floor(b.y0))
    const cw = Math.min(w, Math.ceil(b.x1)) - x
    const ch = Math.min(h, Math.ceil(b.y1)) - y
    return { img: cut(src, w, h, x, y, cw, ch, poly ? [...clip, poly] : clip), x, y }
  }
  // The lips from the geometry (pixels), which puts lips outlined the wrong way round in order.
  const lip = (pts: Point[]) => tex(pts, pts.map(([x, y]): Point => [x / w, y / h]))
  const t: MouthTex = {
    key,
    rig,
    w,
    h,
    geo,
    face: geo.radius > 0 ? tex(faceOutline(geo)) : null,
    upper: lip(geo.upper),
    lower: lip(geo.lower),
  }
  mouthCache.set(src as object, t)
  return t
}

/**
 * Draws `tex` through every mesh triangle with its affine map; triangles grow by ~0.75 device px against seams. Each
 * triangle blits only the texture pixels under it (plus a margin), not the whole texture, which keeps the ~450
 * triangles of a large face cheap.
 */
function drawMesh(ctx: CanvasRenderingContext2D, tex: Tex, mesh: Mesh) {
  const t = ctx.getTransform()
  const growBy = 0.75 / (Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1)
  const m = meshScratch.m
  const g = meshScratch.g
  const tx1 = tex.x + tex.img.width
  const ty1 = tex.y + tex.img.height
  for (const [a, b, c] of mesh.tris) {
    const [sax, say] = mesh.src[a]
    const [sbx, sby] = mesh.src[b]
    const [scx, scy] = mesh.src[c]
    const [dax, day] = mesh.dst[a]
    const [dbx, dby] = mesh.dst[b]
    const [dcx, dcy] = mesh.dst[c]
    if (!triAffineInto(m, sax, say, sbx, sby, scx, scy, dax, day, dbx, dby, dcx, dcy)) continue
    growInto(g, dax, day, dbx, dby, dcx, dcy, growBy)
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(g[0], g[1])
    ctx.lineTo(g[2], g[3])
    ctx.lineTo(g[4], g[5])
    ctx.closePath()
    ctx.clip()
    ctx.transform(m[0], m[1], m[2], m[3], m[4], m[5])
    const x0 = Math.max(tex.x, Math.floor(Math.min(sax, sbx, scx)) - 4)
    const y0 = Math.max(tex.y, Math.floor(Math.min(say, sby, scy)) - 4)
    const x1 = Math.min(tx1, Math.ceil(Math.max(sax, sbx, scx)) + 4)
    const y1 = Math.min(ty1, Math.ceil(Math.max(say, sby, scy)) + 4)
    if (x1 > x0 && y1 > y0) ctx.drawImage(tex.img, x0 - tex.x, y0 - tex.y, x1 - x0, y1 - y0, x0, y0, x1 - x0, y1 - y0)
    ctx.restore()
  }
}
// Per-triangle matrix and grown corners, reused (drawMesh allocates nothing per triangle).
const meshScratch = { m: new Float64Array(6), g: new Float64Array(6) }

/** Lip-driven mouth: warped face around it, `over` (the upper face), the opening in the mouth colour, then both lips. */
function drawLips(ctx: CanvasRenderingContext2D, t: MouthTex, motion: Motion, colour: string, over?: () => void) {
  if (t.face) drawMesh(ctx, t.face, faceMesh(t.geo, motion))
  over?.()
  ctx.beginPath()
  for (const p of gapPolygon(t.geo, motion)) ctx.lineTo(...p)
  ctx.closePath()
  ctx.fillStyle = colour
  ctx.fill()
  drawMesh(ctx, t.lower, lipMesh(t.geo, motion, 'lower'))
  drawMesh(ctx, t.upper, lipMesh(t.geo, motion, 'upper'))
}

interface ExprTex {
  key: string
  rig: Rig
  w: number
  h: number
  geo: ExprGeo | null
  /** The base picture over the upper-face mesh (null without a geometry). */
  tex: Tex | null
}
// Upper-face textures, cut once per base picture, eyes, brows and lip region (like mouthCache).
const exprCache = new WeakMap<object, ExprTex>()

/** Upper-face geometry of a rig in the pixels of a w*h drawing; null without eyes and brows. */
export function rigExprGeo(rig: Pick<Rig, 'parts'>, w: number, h: number): ExprGeo | null {
  const px = (r: PartRole) => rig.parts.find((p) => p.role === r)?.polygon.map(([x, y]): Point => [x * w, y * h])
  return exprGeometry({ eyeL: px('eyeL'), eyeR: px('eyeR'), browL: px('browL'), browR: px('browR') }, w, h)
}

function exprTextures(rig: Rig, base: CanvasImageSource, w: number, h: number): ExprTex | null {
  const hit = exprCache.get(base as object)
  if (hit?.rig === rig && hit.w === w && hit.h === h) return hit
  const feats = rig.parts.filter((p) => /^(eye|brow)[LR]$/.test(p.role))
  if (!feats.length) return null
  const outline = maskOutline(rig)
  const key = JSON.stringify([feats.map((p) => [p.role, p.polygon]), outline, w, h])
  if (hit?.key === key) return Object.assign(hit, { rig })
  const geo = rigExprGeo(rig, w, h)
  let tex: Tex | null = null
  if (geo) {
    const [x, y] = [Math.floor(geo.x0), Math.floor(geo.y0)]
    tex = { img: cut(base, w, h, x, y, Math.ceil(geo.x1) - x, Math.ceil(geo.y1) - y, outline ? [outline] : []), x, y }
  }
  const t: ExprTex = { key, rig, w, h, geo, tex }
  exprCache.set(base as object, t)
  return t
}

// Base layers with the fill applied, computed once per source image, size, fill and geometry.
const baseCache = new WeakMap<
  object,
  { key: string; fillImage: CanvasImageSource | null; canvas: HTMLCanvasElement | null; rig: Rig; w: number; h: number }
>()

/**
 * The base layer (image within the mask) with the area under moving parts cut out or filled per `rig.fill`, for a
 * w*h drawing (computed at most 2048 px on the long side; draw it scaled to w*h); null when nothing changes (mode `none` or no moving part). The AI image (`fillImage`, covering `rig.fill.rect`)
 * colours the classic fill; without it mode `ai` falls back to the classic fill.
 */
export function baseLayer(rig: Rig, src: CanvasImageSource, w: number, h: number, fillImage?: CanvasImageSource | null): HTMLCanvasElement | null {
  const mode = rig.fill?.mode ?? 'none'
  const polys = mode === 'none' ? [] : fillPolygons(rig.parts)
  if (!polys.length) return null
  const outline = maskOutline(rig)
  const hit = baseCache.get(src as object)
  const img = mode === 'ai' && rig.fill?.rect ? (fillImage ?? null) : null
  // The same rig object at the same size skips serialising the geometry every frame (callers never mutate a rig
  // in place: the editors build a new one on every change).
  if (hit && hit.rig === rig && hit.w === w && hit.h === h && hit.fillImage === img) return hit.canvas
  const key = JSON.stringify([mode, rig.fill?.rect, polys, outline, w, h])
  if (hit && hit.key === key && hit.fillImage === img) return Object.assign(hit, { rig, w, h }).canvas
  const [rw, rh] = [w, h]
  // shortcut: the editor draws full-size images (up to 8192 px); the fill is computed at 2048 px at most there.
  const s = Math.min(1, 2048 / Math.max(w, h))
  ;[w, h] = [Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s))]
  const c = cut(src, w, h, 0, 0, w, h, outline ? [outline] : [])
  const g = c.getContext('2d', { willReadFrequently: true })!
  const data = g.getImageData(0, 0, w, h)
  // Grown as far as the moving parts' textures reach (featherPx; one more when it is filled, which hides the seam), so no rim of the old picture stays behind.
  const hole = dilate(rasterize(polys, w, h), w, h, Math.max(1, Math.round(featherPx(rw, rh) * s) + (mode === 'transparent' ? 0 : 1)))
  applyFill(data.data, hole, w, h, mode === 'ai' ? 'classic' : mode)
  if (img && rig.fill?.rect) {
    const [x0, y0, x1, y1] = rig.fill.rect
    const t = document.createElement('canvas')
    t.width = w
    t.height = h
    const tg = t.getContext('2d', { willReadFrequently: true })!
    tg.imageSmoothingQuality = 'high'
    tg.drawImage(img, x0 * w, y0 * h, (x1 - x0) * w, (y1 - y0) * h)
    overlayColours(data.data, tg.getImageData(0, 0, w, h).data, hole)
  }
  g.putImageData(data, 0, 0)
  baseCache.set(src as object, { key, fillImage: img, canvas: c, rig, w: rw, h: rh })
  return c
}

// The editor preview has no sprites: moving parts get their feathered textures here, per source image and drawn size.
// The editors build a new rig on every change, so a part's texture is kept while its polygon and the mask outline are
// unchanged (compared by value when the arrays are new), and entries of parts that are gone are dropped.
type PreviewEntry = { polygon: Point[]; key: string; tex: Tex }
const previewTex = new WeakMap<object, { w: number; h: number; rig: Rig | null; outline: string; parts: Map<string, PreviewEntry> }>()
function previewTexture(rig: Rig, p: RigPart, src: CanvasImageSource, w: number, h: number): Tex {
  let c = previewTex.get(src as object)
  if (!c || c.w !== w || c.h !== h) previewTex.set(src as object, (c = { w, h, rig: null, outline: '', parts: new Map() }))
  if (c.rig !== rig) {
    const outline = JSON.stringify(maskOutline(rig))
    if (outline !== c.outline) c.parts.clear()
    const ids = new Set(rig.parts.map((q) => q.id))
    for (const id of c.parts.keys()) if (!ids.has(id)) c.parts.delete(id)
    Object.assign(c, { rig, outline })
  }
  let e = c.parts.get(p.id)
  if (e && e.polygon !== p.polygon) {
    const key = JSON.stringify(p.polygon)
    e = key === e.key ? Object.assign(e, { polygon: p.polygon }) : undefined
  }
  if (!e) c.parts.set(p.id, (e = { polygon: p.polygon, key: JSON.stringify(p.polygon), tex: featheredPart(src, w, h, p, maskOutline(rig)) }))
  return e.tex
}

// Bend meshes of jointed limbs, built once per part object (the editors build new parts on every change) and size.
const limbCache = new WeakMap<RigPart, { w: number; h: number; geo: LimbGeo | null }>()
function limbGeo(p: RigPart, w: number, h: number): LimbGeo | null {
  let c = limbCache.get(p)
  // The grid reaches as far as the feathered texture does (featheredPart: grown by featherPx, then blurred).
  if (!c || c.w !== w || c.h !== h) limbCache.set(p, (c = { w, h, geo: limbGeometry(p, w, h, Math.ceil(featherPx(w, h) * 1.5)) }))
  return c.geo
}

/** Textures of the soft parts alone (the editor preview has no sprites): each part's polygon within the mask. */
export function softTextures(rig: Rig, src: CanvasImageSource, w: number, h: number): Map<string, Tex> {
  const outline = maskOutline(rig)
  const out = new Map<string, Tex>()
  for (const p of rig.parts) {
    if (p.role !== 'soft') continue
    out.set(p.id, featheredPart(src, w, h, p, outline))
  }
  return out
}

/** Cuts the textures for `drawRig` once per rig load, so each frame only transforms and blits (avatar window). */
export function rigSprites(rig: Rig, src: CanvasImageSource, w: number, h: number, fillImage?: CanvasImageSource | null): RigSprites {
  const outline = maskOutline(rig)
  const layer = (x: number, y: number, cw: number, ch: number, clip: Point[][], fill?: string) => cut(src, w, h, x, y, cw, ch, clip, fill)
  const parts: RigSprites['parts'] = new Map()
  const moving = movingParts(rig.parts)
  for (const p of rig.parts) {
    if (moving.has(p.id)) {
      parts.set(p.id, featheredPart(src, w, h, p, outline))
      continue
    }
    const b = bbox(p.polygon)
    const x = Math.floor(b.x0 * w)
    const y = Math.floor(b.y0 * h)
    const cw = Math.ceil(b.x1 * w) - x
    const ch = Math.ceil(b.y1 * h) - y
    const clip = outline ? [outline, p.polygon] : [p.polygon]
    parts.set(p.id, { img: layer(x, y, cw, ch, clip), x, y, lid: isEye(p.role) ? layer(x, y, cw, ch, clip, p.lid ?? DEFAULT_LID) : undefined })
  }
  return { base: baseLayer(rig, src, w, h, fillImage) ?? layer(0, 0, w, h, outline ? [outline] : []), parts }
}

/**
 * Draws the character in image pixel space (0..w, 0..h); the caller sets the transform for zoom and position.
 * Order: base image within the mask, then every part by z: eyes squashed over their lid colour, the mouth's open area,
 * moved limbs as textures cut from the source. Sway turns everything about the bottom centre.
 * With a mood in the pose the brows, lids and cheeks bend with the expression warp (exprWarp.ts), the mouth corners
 * with the lip warp.
 * With `sprites` (from `rigSprites` at the same w*h) the textures are blitted instead of clipped from `src`.
 * `fillImage`: the AI fill image for `rig.fill` (editor preview; the sprites already contain it).
 * `soft`: meshes of the swinging soft parts by part id (`SoftBodies.step`); each carries its texture, or `sprites` has it.
 */
export function drawRig(
  ctx: CanvasRenderingContext2D,
  rig: Rig,
  src: CanvasImageSource,
  w: number,
  h: number,
  pose: Pose,
  sprites?: RigSprites,
  fillImage?: CanvasImageSource | null,
  soft?: Map<string, Mesh & { tex?: Tex }>,
) {
  const outline = maskOutline(rig)
  const path = (pts: Point[]) => trace(ctx, pts, w, h)
  const sway = rotateAbout(pose.sway, [w / 2, h])
  // With both lips defined the lips part and the face around them is warped instead of the Phase 4 mouth fill.
  const lips = mouthTextures(rig, src, w, h)
  const mood = hasMood(pose)
  const smile = mood ? moodSmile(pose) : 0
  const motion =
    lips && (pose.mouth > 0.002 || Math.abs(pose.wide) > 0.002 || Math.abs(smile) > 0.002) ? mouthMotion(lips.geo, pose.mouth, pose.wide, smile) : null
  const filled = sprites ? null : baseLayer(rig, src, w, h, fillImage)
  // The upper face is warped from the base as drawn (with the fill), so it agrees with the base around it.
  const expr = mood ? exprTextures(rig, sprites?.base ?? filled ?? src, w, h) : null
  const exprTex = expr?.geo && expr.tex ? { geo: expr.geo, tex: expr.tex } : null
  ctx.save()
  ctx.transform(...sway)
  // The warped meshes replace the base there; their outlines never move, so they fit. The base is cut out 2 device
  // px smaller, so its anti-aliased edge lies under the mesh and no hairline shows. One even-odd clip per region:
  // their intersection leaves both out even where the two overlap.
  const t = ctx.getTransform()
  const inset = 2 / (Math.sqrt(Math.abs(t.a * t.d - t.b * t.c)) || 1)
  const cutOut = (pts: Point[]) => {
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    // moveTo, not lineTo: rect() leaves the pen at (0, 0), and a lineTo would join the image corner to the outline,
    // cutting a triangle from the top left corner to the face out of the base.
    pts.forEach((p, i) => (i ? ctx.lineTo(...p) : ctx.moveTo(...p)))
    ctx.closePath()
    ctx.clip('evenodd')
  }
  if (motion && lips?.face) cutOut(faceOutline(lips.geo, inset))
  if (exprTex) cutOut(exprOutline(exprTex.geo, inset))
  if (sprites) ctx.drawImage(sprites.base, 0, 0, w, h)
  else if (filled) ctx.drawImage(filled, 0, 0, w, h)
  else {
    if (outline) {
      path(outline)
      ctx.clip()
    }
    ctx.drawImage(src, 0, 0, w, h)
  }
  ctx.restore()
  if (exprTex || (motion && lips)) {
    ctx.save()
    ctx.transform(...sway)
    // The upper face goes over the lip warp's face mesh where the two overlap and carries its displacement there too,
    // so both show the same; the lips go over everything.
    const upper = exprTex && (() => drawMesh(ctx, exprTex.tex, exprMesh(exprTex.geo, pose, motion && lips ? (p) => faceDisplace(lips.geo, motion, p) : undefined)))
    if (motion && lips) drawLips(ctx, lips, motion, rig.mouth?.color ?? DEFAULT_MOUTH, upper ?? undefined)
    else upper?.()
    ctx.restore()
  }
  // With a fill the base no longer shows the moving parts, so they are drawn even at rest.
  const moving = sprites ? null : movingParts(rig.parts)
  const always = (rig.fill?.mode ?? 'none') !== 'none' ? (moving ?? movingParts(rig.parts)) : null
  for (const p of [...rig.parts].sort((a, b) => a.z - b.z)) {
    const bent = p.role === 'soft' ? soft?.get(p.id) : undefined
    const bentSprite = bent && (bent.tex ?? sprites?.parts.get(p.id))
    if (bent && bentSprite) {
      // A swinging soft part: its texture follows the simulated mesh, which already includes the parents' motion.
      ctx.save()
      ctx.transform(...sway)
      drawMesh(ctx, { img: bentSprite.img as HTMLCanvasElement, x: bentSprite.x, y: bentSprite.y }, bent)
      ctx.restore()
      continue
    }
    const m = partMatrix(rig.parts, p, pose, w, h)
    // A limb bent at its joint: its texture follows the bent grid (straight, it is the rigid sprite below).
    const bend = limbBend(p, pose, w, h)
    const geo = Math.abs(bend) > 0.05 ? limbGeo(p, w, h) : null
    if (geo) {
      const tex = sprites?.parts.get(p.id) ?? previewTexture(rig, p, src, w, h)
      ctx.save()
      ctx.transform(...sway)
      drawMesh(ctx, { img: tex.img as HTMLCanvasElement, x: tex.x, y: tex.y }, limbMesh(geo, bend, (q) => apply(m, q)))
      ctx.restore()
      continue
    }
    const eye = isEye(p.role) && pose.blink > 0
    const mouth = p.role === 'mouth' && !lips ? mouthOpenPolygon(rig, pose.mouth, pose.wide) : null
    if (!eye && !mouth && isIdentity(m) && !always?.has(p.id)) continue // unmoved: the base image already shows it
    const sp: PartSprite | undefined = sprites?.parts.get(p.id) ?? (moving?.has(p.id) ? previewTexture(rig, p, src, w, h) : undefined)
    const texture = () => (sp ? ctx.drawImage(sp.img, sp.x, sp.y) : ctx.drawImage(src, 0, 0, w, h))
    ctx.save()
    ctx.transform(...sway)
    ctx.transform(...m)
    // The texture of a part is its polygon within the mask, so moved parts carry no background along.
    if (!sp) {
      if (outline) {
        path(outline)
        ctx.clip()
      }
      path(p.polygon)
      ctx.clip()
    }
    if (eye) {
      if (sp?.lid) ctx.drawImage(sp.lid, sp.x, sp.y)
      else {
        ctx.fillStyle = p.lid ?? DEFAULT_LID
        ctx.fill()
      }
      // Lid positions from the eye outline (formerly the pivot line), so saved rigs need no new field.
      const b = bbox(p.polygon)
      ctx.transform(...blinkMatrix(b.y0 * h, b.y1 * h, pose.blink))
    }
    if (!mouth) texture()
    else {
      if (!isIdentity(m)) texture()
      if (sp) {
        path(p.polygon)
        ctx.clip()
      }
      path(mouth)
      ctx.fillStyle = rig.mouth?.color ?? DEFAULT_MOUTH
      ctx.fill()
    }
    ctx.restore()
  }
}
