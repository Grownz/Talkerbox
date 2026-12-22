// Avatar character rig (mirror of src-tauri/src/rig.rs, format version 1) and pure helpers.
// Coordinates are normalised to the image: [0, 0] top left, [1, 1] bottom right.

import type { Background } from './background.ts'
import type { Look3d } from './look3d.ts'

export const RIG_VERSION = 1
export const MAX_PARTS = 64
/** Soft parts are simulated and drawn as meshes every frame, so there are fewer of them than parts in all. */
export const MAX_SOFT_PARTS = 16
export const MAX_POLYGON_POINTS = 1024
export type Point = [number, number]
export type RigKind = 'portrait' | 'fullbody'
export type PartRole =
  | 'eyeL' | 'eyeR' | 'browL' | 'browR' | 'mouth' | 'armL' | 'armR' | 'handL' | 'handR' | 'legL' | 'legR' | 'head' | 'body' | 'custom' | 'soft'

export interface RigPart {
  id: string
  role: PartRole
  polygon: Point[]
  pivot: Point
  z: number
  parent?: string
  /** Display name in the part editor; the role name when absent. */
  label?: string
  /** Eyelid colour of an eye part (`#rrggbb`), drawn while blinking. */
  lid?: string
  /** Physics of a `soft` part; the preset values apply when absent. */
  soft?: SoftParams
  /** Elbow (arms) or knee (legs): the limb's lower segment bends about it. Limb roles only. */
  joint?: Point
}

export type SoftPreset = 'hair' | 'ear' | 'lash' | 'chest' | 'custom'
export const SOFT_PRESETS: SoftPreset[] = ['hair', 'ear', 'lash', 'chest', 'custom']
export const MIN_SEGMENTS = 2
export const MAX_SEGMENTS = 12
/** How a soft part bends and swings; all 0..1 except `segments` (mesh rows along the part). */
export interface SoftParams {
  preset: SoftPreset
  /** 0 floppy .. 1 stiff. */
  stiffness: number
  /** 0 swings long .. 1 settles at once. */
  damping: number
  /** Largest deflection as a fraction of the part length. */
  reach: number
  segments: number
}

export interface RigMouth {
  states: { id: string; polygon: Point[] }[]
  /** Open-mouth shape inside the mouth part, scaled vertically with the loudness. */
  interior?: Point[]
  /** Fill of the open mouth (`#rrggbb`). */
  color?: string
  /** Upper and lower lip (both or neither): with them the lips part and the face around the mouth is warped. */
  lipUpper?: Point[]
  lipLower?: Point[]
  /** Left and right mouth corner (image left first); derived from the lips when absent. */
  corners?: [Point, Point]
  /** Face warp strength 0..1 (how far cheeks and chin follow the lips); DEFAULT_WARP when absent. */
  warp?: number
}
export const DEFAULT_WARP = 0.6

/** How the area a moved part uncovers is drawn (see fillUnder.ts); `none` keeps the original pixels. */
export type FillMode = 'none' | 'transparent' | 'classic' | 'ai'
export const FILL_MODES: FillMode[] = ['none', 'transparent', 'classic', 'ai']
export interface RigFill {
  mode: FillMode
  /** Stored AI result (`fill.png` in the character folder) and the image area it covers: [x0, y0, x1, y1], 0..1. */
  image?: 'fill.png'
  rect?: [number, number, number, number]
  /** Signature of the moving parts the AI fill was made for (`regionSig`). */
  sig?: string
}

export interface Rig {
  version: number
  id: string
  name: string
  /** `3d`: drawn from `model.vrm` or `model.glb` (see model3d.ts); the image is its thumbnail and there are no mask, parts or fill.
   *  Absent (2D) in files written before 3D characters. */
  engine?: '2d' | '3d'
  /** Derived from the parts on save: full body iff arm or leg parts exist. */
  kind: RigKind
  image: { file: string; width: number; height: number }
  /** `points`: outline as drawn; `smoothed`: baked Smooth/Snap result (`smooth`, `snap`: 0..1), used for rendering. */
  mask: { points: Point[]; smoothed?: Point[]; smooth?: number; snap?: number }
  parts: RigPart[]
  mouth?: RigMouth
  fill?: RigFill
  /** 3D characters: expression choices, light, camera and colliders from "Edit model" (look3d.ts); absent = defaults. */
  look3d?: Partial<Look3d>
  /** Where the background image lies behind this character (background.ts); absent = covers the view, centred. Out of range is clamped. */
  background?: Partial<Background>
  /** Epoch ms. */
  createdAt: number
  updatedAt: number
}

const LIMBS: PartRole[] = ['armL', 'armR', 'legL', 'legR']
export const deriveKind = (parts: { role: PartRole }[]): RigKind => (parts.some((p) => LIMBS.includes(p.role)) ? 'fullbody' : 'portrait')

/**
 * The head-and-chest area of a `w` x `h` px character, shown instead of the whole figure in a view that is not tall
 * (view3d.fullBody): from the top of the figure to one head height below the chin, as wide as it is high at most. The
 * head is the `head` part, else it is estimated from the eyes and the mouth. Null when neither says where the head is,
 * or when the picture is about head and chest already.
 */
export function headAndChest(rig: Rig, w: number, h: number): { x: number; y: number; w: number; h: number } | null {
  const bounds = (pts: Point[]) => {
    const xs = pts.map((p) => p[0] * w)
    const ys = pts.map((p) => p[1] * h)
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) }
  }
  const of = (...roles: PartRole[]) => rig.parts.filter((p) => roles.includes(p.role)).flatMap((p) => p.polygon)
  const figure = bounds(maskOutline(rig) ?? [[0, 0], [1, 1]])
  const head = of('head')
  let cx: number
  let bottom: number
  if (head.length) {
    const b = bounds(head)
    cx = (b.x0 + b.x1) / 2
    bottom = b.y1 + (b.y1 - b.y0)
  } else {
    const eyes = of('eyeL', 'eyeR')
    const mouth = of('mouth')
    if (!eyes.length || !mouth.length) return null
    const e = bounds(eyes)
    const m = bounds(mouth)
    const mouthY = (m.y0 + m.y1) / 2
    const face = mouthY - (e.y0 + e.y1) / 2
    if (face <= 0) return null
    cx = (e.x0 + e.x1) / 2
    // The chin is about one eye-to-mouth distance below the mouth, a head about four of them high.
    bottom = mouthY + 5 * face
  }
  const height = Math.min(bottom, figure.y1) - figure.y0
  if (height <= 0 || height > 0.8 * (figure.y1 - figure.y0)) return null
  const width = Math.min(height, figure.x1 - figure.x0)
  return { x: Math.min(figure.x1 - width, Math.max(figure.x0, cx - width / 2)), y: figure.y0, w: width, h: height }
}

/** Image pixel position -> normalised point, clamped into the image. */
export function normalizePoint(x: number, y: number, width: number, height: number): Point {
  const c = (v: number) => (Number.isNaN(v) ? 0 : Math.min(1, Math.max(0, v)))
  return [c(x / width), c(y / height)]
}

export const validId = (id: string) => /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(id)
export const validColor = (c: string) => /^#[0-9a-fA-F]{6}$/.test(c)
const validName = (s: string) => {
  const n = s.trim()
  return !!n && [...n].length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(n)
}

/** Every point is a finite pair inside the image (0..1). */
export const inImage = (pts: Point[]) => pts.every((p) => p.length === 2 && p.every((v) => Number.isFinite(v) && v >= 0 && v <= 1))
const polygonOk = (pts: Point[], max: number) => pts.length >= 3 && pts.length <= max && inImage(pts)

/** Whether giving `child` the parent `parent` would create a loop (or hang it on a chain that already loops). */
export function wouldLoop(parts: { id: string; parent?: string }[], child: string, parent: string): boolean {
  const byId = new Map(parts.map((p) => [p.id, p.parent]))
  let cur: string | undefined = parent
  for (let steps = 0; cur !== undefined && steps <= parts.length; steps++) {
    if (cur === child) return true
    cur = byId.get(cur)
  }
  return cur !== undefined
}

/** Same rules as `rig::validate` in Rust (which has the final say); returns the first problem or null. */
export function validateRig(r: Rig): string | null {
  if (r.version !== RIG_VERSION) return `Unsupported format version ${r.version}`
  if (!validId(r.id)) return 'Invalid character id'
  if (!validName(r.name)) return 'Invalid name'
  if (!['image.png', 'image.jpg', 'image.webp'].includes(r.image.file)) return 'Invalid image file name'
  const side = (v: number) => Number.isInteger(v) && v >= 1 && v <= 8192
  if (!side(r.image.width) || !side(r.image.height)) return 'Invalid image size'
  if (r.mask.points.length && !polygonOk(r.mask.points, 4096)) return 'Invalid mask'
  if (r.mask.smoothed && (r.mask.smoothed.length > 4096 || !inImage(r.mask.smoothed))) return 'Invalid smoothed mask'
  if (!inImage([[r.mask.smooth ?? 0, r.mask.snap ?? 0]])) return 'Invalid mask smoothing'
  if (r.parts.length > MAX_PARTS) return 'Too many parts'
  if (r.parts.filter((p) => p.role === 'soft').length > MAX_SOFT_PARTS) return `More than ${MAX_SOFT_PARTS} soft parts`
  const ids = new Set<string>()
  const roles = new Set<PartRole>()
  for (const p of r.parts) {
    if (!validId(p.id) || ids.has(p.id)) return `Invalid or duplicate part id '${p.id}'`
    ids.add(p.id)
    if (!polygonOk(p.polygon, MAX_POLYGON_POINTS) || !inImage([p.pivot])) return `Part '${p.id}': invalid polygon or pivot`
    if (!Number.isInteger(p.z) || Math.abs(p.z) > 1000) return `Part '${p.id}': invalid z`
    if (p.role !== 'custom' && p.role !== 'soft' && roles.has(p.role)) return `Part '${p.id}': only one part per role (except custom)`
    roles.add(p.role)
    if (p.label !== undefined && !validName(p.label)) return `Part '${p.id}': invalid label`
    if (p.lid !== undefined && !validColor(p.lid)) return `Part '${p.id}': eyelid colour must be #rrggbb`
    if (p.soft) {
      const { stiffness, damping, reach, segments, preset } = p.soft
      if (p.role !== 'soft') return `Part '${p.id}': physics settings need the soft role`
      if (!SOFT_PRESETS.includes(preset) || !inImage([[stiffness, damping], [reach, 0]]) || !Number.isInteger(segments) || segments < MIN_SEGMENTS || segments > MAX_SEGMENTS)
        return `Part '${p.id}': physics values out of range`
    }
    if (p.joint !== undefined) {
      if (!LIMBS.includes(p.role)) return `Part '${p.id}': only arms and legs have an elbow or knee`
      if (!inImage([p.joint])) return `Part '${p.id}': invalid joint`
    }
  }
  const byId = new Map(r.parts.map((p) => [p.id, p]))
  for (const p of r.parts) {
    let cur = p.parent
    for (let steps = 0; cur !== undefined; steps++) {
      const next = byId.get(cur)
      if (!next) return `Part '${p.id}': unknown parent '${cur}'`
      if (steps >= r.parts.length) return `Part '${p.id}': parent chain loops`
      cur = next.parent
    }
  }
  const states = r.mouth?.states ?? []
  if (states.length > 8) return 'Too many mouth states'
  if (new Set(states.map((s) => s.id)).size !== states.length || states.some((s) => !validId(s.id) || !polygonOk(s.polygon, MAX_POLYGON_POINTS)))
    return 'Invalid mouth state'
  if (r.mouth?.interior && !polygonOk(r.mouth.interior, MAX_POLYGON_POINTS)) return 'Invalid open mouth shape'
  if (r.mouth?.color !== undefined && !validColor(r.mouth.color)) return 'Mouth colour must be #rrggbb'
  const { lipUpper, lipLower, corners, warp } = r.mouth ?? {}
  if (!lipUpper !== !lipLower) return 'Define both lips or neither'
  if ((lipUpper && !polygonOk(lipUpper, MAX_POLYGON_POINTS)) || (lipLower && !polygonOk(lipLower, MAX_POLYGON_POINTS))) return 'Invalid lip shape'
  if (corners && (corners.length !== 2 || !inImage(corners))) return 'Invalid mouth corners'
  if (warp !== undefined && !inImage([[warp, 0]])) return 'Face warp must be from 0 to 1'
  const f = r.fill
  if (f) {
    if (!FILL_MODES.includes(f.mode)) return 'Invalid fill mode'
    if (!f.image !== !f.rect) return 'A fill image needs its area and the other way round'
    if (f.image !== undefined && f.image !== 'fill.png') return 'Invalid fill image file name'
    if (f.rect && (f.rect.length !== 4 || !inImage([[f.rect[0], f.rect[1]], [f.rect[2], f.rect[3]]]) || f.rect[0] >= f.rect[2] || f.rect[1] >= f.rect[3]))
      return 'Invalid fill area'
    if (f.sig !== undefined && !/^[0-9a-fA-F]{1,16}$/.test(f.sig)) return 'Invalid fill signature'
  }
  return null
}

/** Mask outline to render: the baked smoothed one if present, else the drawn one; null without a usable mask. */
export function maskOutline(r: Rig): Point[] | null {
  const m = r.mask.smoothed && r.mask.smoothed.length >= 3 ? r.mask.smoothed : r.mask.points
  return m.length >= 3 ? m : null
}
