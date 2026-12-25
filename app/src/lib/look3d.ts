// Per-character settings of a 3D character (`look3d` in rig.json, edited in Model3dEditor.svelte): which model
// expression drives each animation target, which joint is which bone (plain glTF models), light, outline, shadow, camera
// and the spring-bone collider size. Pure and
// without three.js, so it is unit-tested in node (tests/look3d.test.ts); vrmPuppet.ts applies the result. The limits
// are the same as in `Look3d` in src-tauri/src/model3d.rs, which clamps what is stored.
import type { HumanBone } from './humanoidMap.ts'
import { NEEDED_PRESETS } from './pose3d.ts'
import { FOV, MAX_SPRING_PCT, MIN_DAMPING_PCT, frameCamera, fullBody } from './view3d.ts'

/** Animation targets a model expression can be chosen for (pose3d.ts); lookUp only matters without lookAt bones. */
export type Target = (typeof NEEDED_PRESETS)[number]
export const TARGETS: readonly Target[] = NEEDED_PRESETS
/** Humanoid bones the editor lets the user assign to a joint of a plain glTF model (VRM models name their own). */
export const BONE_TARGETS = ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand'] as const satisfies readonly HumanBone[]
export type BoneTarget = (typeof BONE_TARGETS)[number]
/**
 * Face landmarks the editor lets the user place on a model without expressions (the figure's left and right): from
 * them face3d.ts generates the expressions `tb_<target>` at load. The eyes and the lips (`lipU`/`lipL`: the outer edge
 * of the upper and the lower lip in the middle) are needed; brows are assumed above the eyes, the mouth corners beside
 * the middle and the mouth centre (where the lips meet) between the lips when missing. Faces stored before the lips
 * existed (eyes and mouth centre) still count as complete.
 */
export const FACE_ROLES = ['eyeL', 'eyeR', 'browL', 'browR', 'lipU', 'lipL', 'mouthL', 'mouthR', 'mouth'] as const
export type FaceRole = (typeof FACE_ROLES)[number]
export const FACE_REQUIRED: readonly FaceRole[] = ['eyeL', 'eyeR', 'lipU', 'lipL']
/** Head-bone-local position at rest, in the model's own units. */
export type Vec3 = [number, number, number]
export type Face = Partial<Record<FaceRole, Vec3>>
/** Largest stored landmark coordinate (`MAX_FACE_COORD` in model3d.rs): room for models in millimetres. */
export const MAX_FACE_COORD = 10000
/** Prefix of the generated expressions; targets with one (every target but lookUp). */
export const FACE_PREFIX = 'tb_'
export const FACE_TARGETS = NEEDED_PRESETS.filter((t) => t !== 'lookUp')
/** Kinds of swing zones (swing3d.ts): skin that swings on springs although the model has no bones for it. */
export const SWING_KINDS = ['hair', 'ear', 'tail', 'bust'] as const
export type SwingKind = (typeof SWING_KINDS)[number]
/** One zone: from where it is attached to its free end, both on the model's surface at rest, in the model's own space and units. */
export interface SwingZone {
  kind: SwingKind
  root: Vec3
  tip: Vec3
  /** Radius around the line from root to tip, percent of the figure's height. */
  size: number
}
/** Most zones of a character and the range of their size (`MAX_ZONES`, `ZONE_SIZE` in model3d.rs). */
export const MAX_ZONES = 16
export const ZONE_SIZE = [0.5, 20] as const
/** Parts that move as cloth (cloth3d.ts), with how far down from its top each is held to the body and from where it hangs freely, percent of its height. */
export interface ClothLook {
  parts: string[]
  hold: number
  free: number
}
/** Most cloth parts, the range of the two heights and the least way between them (`MAX_CLOTH_PARTS`, `CLOTH_PCT`, `CLOTH_GAP` in model3d.rs). */
export const MAX_CLOTH_PARTS = 8
export const CLOTH_PCT = [0, 100] as const
export const CLOTH_GAP = 5
export type LightPreset = 'neutral' | 'warm' | 'cool' | 'dim'
export type Framing = 'auto' | 'bust' | 'full'

export interface Look3d {
  /** Target -> expression name of the model; '' = none. A target without an entry is detected (autoMap). */
  map: Partial<Record<Target, string>>
  /**
   * Bone -> joint of the model (its node name, or `#<n>` for the n-th joint when the name is empty or not unique,
   * vrmPuppet.jointKeys). A bone without an entry is found by name or by the skeleton's shape; unknown joints are ignored.
   */
  bones: Partial<Record<BoneTarget, string>>
  /** Face landmarks for generated expressions (models without their own); empty = none. */
  face: Face
  light: LightPreset
  /** Direction of the key light, degrees: azimuth (0 = from the camera, + from the figure's left) and elevation. */
  lightAzimuth: number
  lightElevation: number
  /** Percent of the preset's light and of its ambient light. */
  lightIntensity: number
  ambient: number
  outline: boolean
  shadow: boolean
  /** Percent darkness of the shadow under the feet and of the self-shadow (shadowLevel). */
  shadowStrength: number
  framing: Framing
  /** Percent: 200 = twice as close. */
  zoom: number
  /** Camera height, percent of the framed view height (+ up). */
  pan: number
  /** Camera sideways, percent of the framed view height (+ to the right, as seen). */
  panX: number
  /** Percent of the model's own spring-bone collider radii; larger lifts hair and clothes off the body. */
  colliderRadius: number
  /**
   * Smooth shading of plain glTF, FBX and MMD models: normals averaged across edges up to this angle (degrees), so a
   * faceted mesh looks round while sharper edges stay hard; 0 = the model's own normals. VRM models keep theirs.
   */
  smooth: number
  /**
   * Parts (meshes of the model) that are switched off: their node name, or `#<n>` for the n-th one when the name is
   * empty or not unique (vrmPuppet.ts). Absent: the model's own default (parts that were hidden in Blender).
   */
  hidden?: string[]
  /** Loose clothes moved by the cloth simulation; absent: none, all clothes only follow the bones. */
  cloth?: ClothLook
  /** This character's own spring stiffness and damping (percent of the model's); absent: the global sliders (Settings.avatar3dStiffness). */
  springs?: Springs
  /** Swing zones placed by the user. */
  zones: SwingZone[]
  /** Models without VRM data: bone chains named as hair, tail, skirt ... swing (swing3d.findChains). */
  autoChains: boolean
}
export interface Springs {
  stiffness: number
  damping: number
}

/** [min, max] of each number; the defaults match the fixed look before the editor (key light at about 27/34 degrees). */
export const LIMITS = {
  lightAzimuth: [-180, 180],
  lightElevation: [-30, 85],
  lightIntensity: [0, 200],
  ambient: [0, 200],
  shadowStrength: [0, 100],
  zoom: [50, 200],
  pan: [-50, 50],
  panX: [-50, 50],
  colliderRadius: [100, 125],
  smooth: [0, 90],
} as const satisfies Partial<Record<keyof Look3d, readonly [number, number]>>
/** Most stored switched-off parts and the longest name of one (`MAX_HIDDEN_PARTS`, `MAX_PART_CHARS` in model3d.rs). */
export const MAX_HIDDEN_PARTS = 1000
export const MAX_PART_CHARS = 128
export const LIGHT_PRESETS: readonly LightPreset[] = ['neutral', 'warm', 'cool', 'dim']
export const FRAMINGS: readonly Framing[] = ['auto', 'bust', 'full']
/** Longest expression or joint name that is stored (`MAX_EXPRESSION_CHARS` in model3d.rs). */
export const MAX_EXPRESSION_CHARS = 128

export const defaultLook3d = (): Look3d => ({
  map: {},
  bones: {},
  face: {},
  light: 'neutral',
  lightAzimuth: 27,
  lightElevation: 34,
  lightIntensity: 100,
  ambient: 100,
  outline: true,
  shadow: true,
  shadowStrength: 100,
  framing: 'auto',
  zoom: 100,
  pan: 0,
  panX: 0,
  colliderRadius: 100,
  smooth: 60,
  zones: [],
  autoChains: true,
})

export const validName = (v: unknown, max = MAX_EXPRESSION_CHARS): v is string =>
  // Counted in characters (code points) like Rust's chars().count(), not UTF-16 units.
  typeof v === 'string' && [...v].length <= max && !/[\u0000-\u001f\u007f-\u009f]/.test(v)

/** A complete, clamped look from whatever is stored (missing, older or hand-edited): unknown values become defaults. */
export function normLook3d(raw?: Partial<Look3d> | null): Look3d {
  const d = defaultLook3d()
  if (!raw || typeof raw !== 'object') return d
  const out: Look3d = { ...d }
  for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
    const v = raw[k]
    const [lo, hi] = LIMITS[k]
    out[k] = typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d[k]
  }
  for (const k of ['outline', 'shadow', 'autoChains'] as const) if (typeof raw[k] === 'boolean') out[k] = raw[k]
  if (LIGHT_PRESETS.includes(raw.light as LightPreset)) out.light = raw.light as LightPreset
  if (FRAMINGS.includes(raw.framing as Framing)) out.framing = raw.framing as Framing
  const map = raw.map && typeof raw.map === 'object' ? raw.map : {}
  out.map = {}
  for (const t of TARGETS) if (validName(map[t])) out.map[t] = map[t]
  const bones = raw.bones && typeof raw.bones === 'object' ? raw.bones : {}
  out.bones = {}
  for (const b of BONE_TARGETS) if (validName(bones[b]) && bones[b] !== '') out.bones[b] = bones[b]
  out.face = normFace(raw.face)
  if (Array.isArray(raw.hidden)) out.hidden = [...new Set(raw.hidden.filter((v) => validName(v, MAX_PART_CHARS) && v !== ''))].slice(0, MAX_HIDDEN_PARTS)
  if (raw.springs && typeof raw.springs === 'object') {
    const pct = (v: unknown, lo: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(MAX_SPRING_PCT, Math.max(lo, v)) : 100)
    out.springs = { stiffness: pct(raw.springs.stiffness, 0), damping: pct(raw.springs.damping, MIN_DAMPING_PCT) }
  }
  const cloth = normCloth(raw.cloth)
  if (cloth) out.cloth = cloth
  out.zones = normZones(raw.zones)
  return out
}

/** Undefined without a usable part; the heights in their range with CLOTH_GAP between them. */
function normCloth(raw: unknown): ClothLook | undefined {
  const c = raw as Partial<ClothLook> | null | undefined
  const parts = Array.isArray(c?.parts) ? [...new Set(c.parts.filter((v) => validName(v, MAX_PART_CHARS) && v !== ''))].slice(0, MAX_CLOTH_PARTS) : []
  if (!parts.length || typeof c!.hold !== 'number' || typeof c!.free !== 'number' || !Number.isFinite(c!.hold + c!.free)) return
  const hold = Math.min(CLOTH_PCT[1] - CLOTH_GAP, Math.max(CLOTH_PCT[0], c!.hold))
  return { parts, hold, free: Math.min(CLOTH_PCT[1], Math.max(hold + CLOTH_GAP, c!.free)) }
}

/** What a model is built from at load: the bones, the swinging parts and, once complete, the face landmarks. The rest of a look applies live (VrmPuppet.setLook). */
export const buildKey = (l: Pick<Look3d, 'bones' | 'face' | 'zones' | 'autoChains'>) => JSON.stringify([l.bones, faceReady(l.face), l.zones, l.autoChains])

/**
 * The editor's state after a save: the stored look, unless the draft was changed while it was saved (`now` differs from
 * `sent`, both JSON), which is kept and stays unsaved. `clean` is what counts as saved.
 */
export function afterSave(draft: Look3d, now: string, sent: string, stored?: Partial<Look3d> | null): { draft: Look3d; clean: string } {
  const saved = normLook3d(stored)
  return { draft: now === sent ? saved : draft, clean: JSON.stringify(saved) }
}

/** A part of the model that can be switched on and off: one whole mesh; `off`: hidden in Blender. */
export interface Part {
  key: string
  label: string
  off: boolean
}

/** Whether each part is shown: not in `hidden`, or without a stored list the model's default. */
export const shownParts = (parts: readonly Part[], hidden?: readonly string[]): boolean[] => parts.map((p) => (hidden ? !hidden.includes(p.key) : !p.off))

/** Three finite numbers, clamped to MAX_FACE_COORD, or null. */
const normPoint = (v: unknown): Vec3 | null =>
  Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v.map((x: number) => Math.min(MAX_FACE_COORD, Math.max(-MAX_FACE_COORD, x))) as Vec3) : null

/** Known roles with a valid point; anything else is dropped. */
export function normFace(raw: unknown): Face {
  const out: Face = {}
  if (!raw || typeof raw !== 'object') return out
  for (const r of FACE_ROLES) {
    const p = normPoint((raw as Record<string, unknown>)[r])
    if (p) out[r] = p
  }
  return out
}

/** At most MAX_ZONES zones of a known kind with valid points and a size, clamped to ZONE_SIZE; anything else is dropped. */
export function normZones(raw: unknown): SwingZone[] {
  if (!Array.isArray(raw)) return []
  return raw
    .flatMap((z: Partial<SwingZone> | null): SwingZone[] => {
      const [root, tip] = [normPoint(z?.root), normPoint(z?.tip)]
      if (!z || !root || !tip || !SWING_KINDS.includes(z.kind as SwingKind) || typeof z.size !== 'number' || !Number.isFinite(z.size)) return []
      return [{ kind: z.kind as SwingKind, root, tip, size: Math.min(ZONE_SIZE[1], Math.max(ZONE_SIZE[0], z.size)) }]
    })
    .slice(0, MAX_ZONES)
}

/** The landmarks to generate expressions from, or null while a needed one is missing. */
export const faceReady = (f: Face): Face | null => (f.eyeL && f.eyeR && ((f.lipU && f.lipL) || f.mouth) ? f : null)

/**
 * Names that stand for each target in other conventions, tried in this order after the exact VRM 1.0 preset: VRM 0.x
 * blend shapes (A I U E O, Joy, Sorrow, Angry, Blink), Oculus visemes, ARKit-style names where one name means the same
 * thing, VRoid morph targets (`Fcl_*`, as plain glTF models exported from VRoid have them) and MMD's standard morph
 * names (あ い う え お, まばたき, 笑い, 悲しい/困る, 怒り, びっくり/驚き, and `smile` of English names). Matching ignores case;
 * a name with a mesh prefix (`Face.Fcl_MTH_A`, as morph targets of exported models are often called) counts last.
 * Also Daz's `facs_ctrl_v*` visemes, Character Creator's `V_*`/`Eye_Blink`, MetaHuman's `CTRL_expressions_*` where one
 * curve is enough, and `Fac_Mth_*`/`E_Close` names of game rips; a number at the end (`Angry_01`) counts last.
 * No mixes: a target with no 1:1 counterpart stays unmapped (ARKit's eyeBlinkLeft/Right are two separate choices).
 * The expressions generated from face landmarks (`tb_aa` ...) are tried last.
 */
const CANDIDATES: Record<Target, string[]> = {
  aa: ['aa', 'a', 'viseme_aa', 'facs_ctrl_vAA', 'Fac_Mth_Aa1', 'V_Open', 'jawOpen', 'mouthOpen', 'Jaw_Open', 'Mouth_Open', 'CTRL_expressions_jawOpen', 'facs_jnt_JawOpen', 'Fcl_MTH_A', 'あ'],
  ih: ['ih', 'i', 'viseme_I', 'facs_ctrl_vIY', 'facs_ctrl_vIH', 'Fac_Mth_Ii', 'V_Wide', 'Fcl_MTH_I', 'い'],
  ee: ['ee', 'e', 'viseme_E', 'facs_ctrl_vEH', 'Fac_Mth_Ee', 'Fcl_MTH_E', 'え'],
  oh: ['oh', 'o', 'viseme_O', 'facs_ctrl_vOW', 'V_Tight_O', 'mouthFunnel', 'Fac_Mth_UuOo', 'Fcl_MTH_O', 'お'],
  ou: ['ou', 'u', 'viseme_U', 'facs_ctrl_vUW', 'Fac_Mth_Uu', 'V_Tight', 'mouthPucker', 'Fcl_MTH_U', 'う'],
  blink: ['blink', 'eyeBlink', 'eyesClosed', 'facs_ctrl_EyeBlink', 'facs_ctrl_EyesBlink', 'Fac_Eye_Close', 'E_Close', 'Eye_Blink', 'Fcl_EYE_Close', 'まばたき'],
  happy: ['happy', 'joy', 'mouthSmile', 'Fcl_ALL_Joy', '笑い', 'smile'],
  sad: ['sad', 'sorrow', 'Fcl_ALL_Sorrow', '悲しい', '困る'],
  angry: ['angry', 'Fcl_ALL_Angry', '怒り'],
  surprised: ['surprised', 'surprise', 'Fcl_ALL_Surprised', 'びっくり', '驚き'],
  lookUp: ['lookUp'],
}
// Generated expressions (face3d.ts) come last: a model's own expression always wins.
for (const t of FACE_TARGETS) CANDIDATES[t].push(FACE_PREFIX + t)

/** The model expression each target would use without a stored choice; null when nothing matches. */
export function autoMap(names: readonly string[]): Record<Target, string | null> {
  const out = {} as Record<Target, string | null>
  const bare = (n: string) => n.slice(Math.max(n.lastIndexOf('.'), n.lastIndexOf(':')) + 1).trim().toLowerCase()
  for (const t of TARGETS) {
    out[t] = null
    for (const c of CANDIDATES[t]) {
      const lc = c.toLowerCase()
      const hit = names.find((n) => n === c) ?? names.find((n) => n.toLowerCase() === lc) ?? names.find((n) => bare(n) === lc) ?? names.find((n) => bare(n).replace(/_0*1$/, '') === lc)
      if (hit) {
        out[t] = hit
        break
      }
    }
  }
  return out
}

/**
 * The expression that drives each target: the stored choice ('' = none) if the model has it, else the detected one
 * (a stored name the model does not have, e.g. from an edited file, falls back to detection).
 */
export function resolveMap(map: Look3d['map'], names: readonly string[]): Record<Target, string | null> {
  const auto = autoMap(names)
  const out = {} as Record<Target, string | null>
  for (const t of TARGETS) {
    const v = map[t]
    out[t] = v === '' ? null : v !== undefined && names.includes(v) ? v : auto[t]
  }
  return out
}

/** Colours (sRGB hex) and overall gain of each light preset. */
export const PRESET_LIGHT: Record<LightPreset, { key: number; fill: number; ambient: number; gain: number }> = {
  neutral: { key: 0xffffff, fill: 0xffffff, ambient: 0xffffff, gain: 1 },
  warm: { key: 0xffd8b0, fill: 0xffe6cc, ambient: 0xfff0e0, gain: 1 },
  cool: { key: 0xd6e4ff, fill: 0xdfe9ff, ambient: 0xe6eeff, gain: 1 },
  dim: { key: 0xffffff, fill: 0xffffff, ambient: 0xffffff, gain: 0.55 },
}
/** Intensities at 100 %: ambient, key, fill (front left) and rim (behind), as the fixed light before the editor. */
const AMBIENT = 0.5
const KEY = 1.6
const FILL = 0.5
const RIM = 0.6
const KEY_DIST = 2.7
const RAD = Math.PI / 180

type Light = { color: number; intensity: number; position: [number, number, number] }
/** The scene's lights for a look: the key light turns with azimuth/elevation; fill and rim stay where they are. */
export function lighting(l: Look3d): { ambient: { color: number; intensity: number }; key: Light; fill: Light; rim: Light } {
  const p = PRESET_LIGHT[l.light] ?? PRESET_LIGHT.neutral
  const k = (p.gain * l.lightIntensity) / 100
  const az = l.lightAzimuth * RAD
  const el = l.lightElevation * RAD
  return {
    ambient: { color: p.ambient, intensity: (AMBIENT * p.gain * l.ambient) / 100 },
    key: { color: p.key, intensity: KEY * k, position: [Math.sin(az) * Math.cos(el) * KEY_DIST, Math.sin(el) * KEY_DIST, Math.cos(az) * Math.cos(el) * KEY_DIST] },
    fill: { color: p.fill, intensity: FILL * k, position: [-1.5, 0.5, 1] },
    rim: { color: 0xffffff, intensity: RIM * k, position: [0, 1, -2] },
  }
}

/**
 * How dark the shadows are (0..1): the contact shadow under the feet and the shadow the model casts on itself (the
 * key light's shadow intensity) follow the same slider; 0 when shadows are off (no shadow map is rendered then).
 */
export const shadowLevel = (l: Pick<Look3d, 'shadow' | 'shadowStrength'>) => (l.shadow && l.shadowStrength > 0 ? Math.min(1, l.shadowStrength / 100) : 0)

/** Whole figure for `framing` in a view of `w` x `h` px; auto picks by the shape of the view (view3d.fullBody). */
export const framingFull = (framing: Framing, w: number, h: number) => (framing === 'auto' ? fullBody(w, h) : framing === 'full')

/** Side (px) of the preview image rendered for a 3D character without one (rig.rs allows up to 1024). */
export const THUMB_SIZE = 256

/**
 * The look of a rendered preview image (a square view): the character's light and expressions, with the bust framing
 * (view3d.frameCamera, `view` high) zoomed and panned onto head and shoulders: from the top of the figure `maxY` (a
 * little room above) down to 0.385 `view` below the head bone, 0.46 to 1 `view` in all (0.25, 0.3 and 0.65 m for a
 * figure of 1.6 m); the figure reaches down to `minY`.
 */
export function thumbLook(look: Look3d, minY: number, maxY: number, headY: number): Look3d {
  const bust = frameCamera(false, minY, maxY, 0, headY, 1)
  const view = 2 * bust.dist * Math.tan((FOV / 2) * RAD)
  const span = maxY - headY + 0.385 * view
  const h = Number.isFinite(span) ? Math.min(view, Math.max(0.46 * view, span)) : view
  const y = maxY - 0.46 * h
  const zoom = Math.min(LIMITS.zoom[1], Math.max(LIMITS.zoom[0], (100 * view) / h))
  const pan = Math.min(LIMITS.pan[1], Math.max(LIMITS.pan[0], ((y - bust.y) / ((view * 100) / zoom)) * 100))
  return { ...look, framing: 'bust', zoom: Number.isFinite(zoom) ? zoom : 100, pan: Number.isFinite(pan) ? pan : 0, panX: 0 }
}

/** Pixel size of a `w` x `h` picture scaled down (never up) to at most `side` px per side. */
export function fitSide(w: number, h: number, side: number): [number, number] {
  const k = Math.min(1, side / Math.max(w, h, 1))
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))]
}

/** The framed camera (view3d.frameCamera) moved by zoom (closer), pan (up) and panX (right), shares of the view height there. */
export function adjustCamera(c: { y: number; dist: number }, zoom: number, pan: number, panX = 0) {
  const z = Math.min(LIMITS.zoom[1], Math.max(LIMITS.zoom[0], Number.isFinite(zoom) ? zoom : 100))
  const by = (k: 'pan' | 'panX', v: number) => Math.min(LIMITS[k][1], Math.max(LIMITS[k][0], Number.isFinite(v) ? v : 0)) / 100
  const dist = (c.dist * 100) / z
  const view = 2 * dist * Math.tan((FOV / 2) * RAD)
  return { x: by('panX', panX) * view, y: c.y + by('pan', pan) * view, dist }
}

/** A collider radius at `pct` of the model's own `radius` (captured at load, so values never compound), 100-125 %. */
export const colliderRadius = (radius: number, pct: number) =>
  (radius * Math.min(LIMITS.colliderRadius[1], Math.max(LIMITS.colliderRadius[0], Number.isFinite(pct) ? pct : 100))) / 100

// shortcut: judged by the name only; measure the gap to the skin when models with meaningless names matter.
export const looksLoose = (label: string) => /skirt|dress|gown|cape|cloak|robe|スカート|ドレス|マント|裙/i.test(label)
