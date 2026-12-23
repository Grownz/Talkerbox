// Pure helpers of the 3D avatar view (vrmPuppet.ts): camera framing, frame budget, pixel ratio, the software
// renderer check, the window-drag body shift and spring-bone stepping and scaling. No three.js here, so they are
// unit-tested in node (tests/view3d.test.ts).

/** Vertical field of view of the camera, degrees: narrow, so the figure is not distorted. */
export const FOV = 25
/** A view at least this much taller than wide shows the whole figure; a squarer or wider one the head and chest. */
export const FULL_BODY_RATIO = 1.2
/** Room around the full figure: the view is this much higher than the figure (about 2 % above and below). */
const MARGIN = 1.04
/** Figure height (metres) the head-and-chest framing is made for: 0.65 m high around the head; other figures scale it. */
const BUST_FIGURE = 1.6
/** Frame rate cap of the avatar views: a 144 Hz screen must not make them render (and cost) more than 60 fps. */
export const MAX_FPS = 60
/** Rate of the docked view: it shares the main window's thread with the chat. */
export const DOCKED_FPS = 30

/** Whole figure or head and chest, chosen by the shape of the view (`w`, `h` CSS px). */
export const fullBody = (w: number, h: number) => h >= w * FULL_BODY_RATIO

/**
 * Camera height and distance (metres) for a figure whose rest-pose bounds are `minY..maxY` high and `width` wide,
 * head at `headY`, in a view of `aspect` (w / h). Full body: the bounds with a margin; bust: a fixed window around
 * the head, as VRM models are in metres at human scale. `front` is how far the figure reaches towards the camera: parts
 * that near look larger, so the full figure keeps that much more distance (no cut-off hands or toes, and no more
 * empty space than the margin above and below).
 */
export function frameCamera(full: boolean, minY: number, maxY: number, width: number, headY: number, aspect: number, front = 0, reach?: Reach) {
  // The bust is made for a figure of BUST_FIGURE metres and scales with the figure; it always shows the top of the head.
  const k = Math.min(2, Math.max(0.5, (maxY - minY) / BUST_FIGURE || 1))
  const bustY = Math.max(headY - 0.12 * k, maxY - 0.48 * 0.65 * k)
  const [cy, height, wide] = full ? [(minY + maxY) / 2, (maxY - minY) * MARGIN, width * MARGIN] : [Number.isFinite(bustY) ? bustY : headY - 0.12, 0.65 * k, 0.55 * k]
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  const a = aspect > 0 ? aspect : 1
  const near = full ? Math.max(0, front) : 0
  const across = wide / 2 / (tan * a) + near
  // The vertices' reach: the height and its centre exactly as the camera sees them, so the margin is even.
  if (full && reach && Number.isFinite(reach.up + reach.down) && reach.up + reach.down > 0)
    return { y: (reach.up - reach.down) / 2, dist: Math.max(((reach.up + reach.down) / 2) * (MARGIN / tan), across) }
  return { y: cy, dist: Math.max(height / 2 / tan + near, across) }
}

/**
 * How high and how low a figure reaches as the camera sees it: the largest `y + t z` and `t z - y` over its points
 * (`y` up, `z` towards the camera, t = tan(FOV / 2) / MARGIN), since a point that reaches forward looks larger. With
 * them frameCamera puts the camera at (up - down) / 2 and as far back as (up + down) / 2 / t needs, which fits every
 * point with the same margin above and below; the bounding box alone would centre on its middle and assume its
 * front-most point at the very top (`front`), leaving uneven room.
 */
export interface Reach {
  up: number
  down: number
}
export function addReach(r: Reach, y: number, z: number) {
  const tz = (z * Math.tan(((FOV / 2) * Math.PI) / 180)) / MARGIN
  r.up = Math.max(r.up, y + tz)
  r.down = Math.max(r.down, tz - y)
}

/** A figure standing at most this far (metres, x or z) from the origin stays where its author put it. */
const OFF_CENTRE = 0.05
/**
 * How far to move a model (x, z) so that its figure stands at the origin, where the camera looks: by `anchor` (the hips,
 * so a tail or a prop does not pull it aside) if that lies within the bounds `min` .. `max`, else by their middle.
 */
export function centreOffset(min: { x: number; z: number }, max: { x: number; z: number }, anchor?: { x: number; z: number }): { x: number; z: number } {
  const inside = anchor && anchor.x >= min.x && anchor.x <= max.x && anchor.z >= min.z && anchor.z <= max.z
  const [x, z] = inside ? [anchor.x, anchor.z] : [(min.x + max.x) / 2, (min.z + max.z) / 2]
  return Number.isFinite(x + z) && Math.max(Math.abs(x), Math.abs(z)) > OFF_CENTRE ? { x: -x, z: -z } : { x: 0, z: 0 }
}

/**
 * Whether a glTF material is the format's bare default, which the exporter wrote because it could not read the
 * material: fully metallic and rough, white, without any texture. Drawn as it is, the part is a silver mirror of the
 * room; vrmPuppet.ts shows it as a plain non-metal instead. A real metal has a colour, a texture or a lower roughness.
 */
export const isBareMetal = (m: { metalness: number; roughness: number; color: { r: number; g: number; b: number }; map: unknown; metalnessMap: unknown; roughnessMap: unknown }) =>
  m.metalness === 1 && m.roughness === 1 && m.color.r === 1 && m.color.g === 1 && m.color.b === 1 && !m.map && !m.metalnessMap && !m.roughnessMap

/** Side (px) of the key light's shadow map without graphics settings: about 2 mm per texel on a 1.6 m figure. */
export const SHADOW_MAP = 1024

/**
 * The orthographic shadow camera of a directional light shining from `dir` (towards the light) onto the box `min` ..
 * `max`, grown by `pad` of its size on every side (gestures, sway, swinging hair): its bounds in the light's view (as
 * three's DirectionalLightShadow camera looks from `position` at `target`, up +y), so the shadow map covers just the
 * figure whatever the window, and `normalBias` (1.5 texels of a `map` px wide map) against shadow acne. Null for an empty
 * box or no direction.
 */
export function shadowFrustum(min: readonly number[], max: readonly number[], dir: readonly number[], pad = 0.15, map = SHADOW_MAP) {
  const len = Math.hypot(dir[0], dir[1], dir[2])
  const size = [0, 1, 2].map((i) => max[i] - min[i])
  if (!(len > 0) || !size.every((s) => Number.isFinite(s) && s >= 0) || !size.some((s) => s > 0)) return null
  const lo = [0, 1, 2].map((i) => min[i] - pad * size[i])
  const hi = [0, 1, 2].map((i) => max[i] + pad * size[i])
  const target = [0, 1, 2].map((i) => (lo[i] + hi[i]) / 2)
  const z = dir.map((v) => v / len)
  const far = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
  const position = [0, 1, 2].map((i) => target[i] + z[i] * far)
  // x = up x z, y = z x x (Matrix4.lookAt); straight up or down (not reachable with the light sliders) takes +z as up.
  let x = [z[2], 0, -z[0]]
  if (Math.hypot(x[0], x[2]) < 1e-6) x = [1, 0, 0]
  const xl = Math.hypot(x[0], x[1], x[2])
  x = x.map((v) => v / xl)
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]]
  const b = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity, near: Infinity, far: -Infinity }
  for (const cx of [lo[0], hi[0]])
    for (const cy of [lo[1], hi[1]])
      for (const cz of [lo[2], hi[2]]) {
        const v = [cx - position[0], cy - position[1], cz - position[2]]
        const [px, py, depth] = [v[0] * x[0] + v[1] * x[1] + v[2] * x[2], v[0] * y[0] + v[1] * y[1] + v[2] * y[2], -(v[0] * z[0] + v[1] * z[1] + v[2] * z[2])]
        b.left = Math.min(b.left, px)
        b.right = Math.max(b.right, px)
        b.bottom = Math.min(b.bottom, py)
        b.top = Math.max(b.top, py)
        b.near = Math.min(b.near, depth)
        b.far = Math.max(b.far, depth)
      }
  const normalBias = (1.5 * Math.max(b.right - b.left, b.top - b.bottom)) / map
  return { ...b, near: Math.max(0.001, b.near), position, target, normalBias }
}

/**
 * Side (px) of the shadow map for the small docked view: `preset` halved while two texels still fit into every pixel of
 * the picture, so the edges look the same. The map covers `extent` metres; the view is `height` px high and the nearest
 * part of the figure `dist` metres from the camera.
 */
export function dockedShadowMap(preset: number, extent: number, dist: number, height: number) {
  const need = (2 * extent * height) / (2 * Math.max(dist, 1e-3) * Math.tan(((FOV / 2) * Math.PI) / 180))
  let map = preset
  while (map / 2 >= Math.max(need, SHADOW_MAP)) map /= 2
  return map
}

/** Frames per second of what is drawn: `tick` per drawn frame (ms clock) answers about twice a second, else null. */
export class FpsMeter {
  private since = -1
  private frames = 0

  tick(now: number): number | null {
    // The first frame, and the first after a pause (hidden, minimised): the gap says nothing about the speed.
    if (this.since < 0 || now - this.since > 1500) {
      this.since = now
      this.frames = 0
      return null
    }
    this.frames++
    if (now - this.since < 500) return null
    const fps = Math.round((1000 * this.frames) / (now - this.since))
    this.since = now
    this.frames = 0
    return fps
  }
}

/** Device pixel ratio for the canvas: at most 2 (no visible gain above), docked at most 1.5 (it shares the chat's thread). */
export const pixelRatio = (dpr: number, docked: boolean) => Math.min(dpr > 0 ? dpr : 1, docked ? 1.5 : 2)

/** Renderer names of software WebGL (SwiftShader, WARP, llvmpipe, Microsoft Basic Render Driver): about 7 CPU cores for one figure. */
export const isSoftwareRenderer = (name: string) => /swiftshader|\bwarp\b|llvmpipe|basic render|software/i.test(name)

/** Frame budget: `due(now)` is true at most `fps` times a second on average, on any display rate (60, 144 Hz ...). */
export class FrameBudget {
  private acc = 0
  private last = -1
  private step: number
  constructor(fps: number) {
    this.step = 1000 / fps
  }
  due(now: number): boolean {
    this.acc += this.last < 0 ? this.step : now - this.last
    this.last = now
    // 1 ms slack: rAF timestamps jitter, a 16.6 ms frame must still count for a 16.7 ms step.
    if (this.acc < this.step - 1) return false
    // Carry the rest for an even rate, but not more than half a frame: after a pause no second frame follows at once.
    this.acc = Math.min(this.acc - this.step, this.step / 2)
    return true
  }
}

/** Body shift (metres) per unit of window-drag push (moveImpulse.ts): the body moves, hair and clothes lag behind. */
export const NUDGE = 0.015
export const MAX_SHIFT = 0.1
/** Time constant (s) in which the shifted body returns to its place; below `REST` (0.01 mm) it is back exactly. */
export const SHIFT_TAU = 0.12
const REST = 1e-5

/** The body's sideways shift from window-drag pushes: bounded, decays back to exactly 0, so many pushes never drift. */
export class BodyShift {
  x = 0
  y = 0
  private lx = 0
  private ly = 0
  /** A push from MoveImpulse (x right, y down): where the soft parts should go, so the body moves the other way. */
  push(sx: number, sy: number) {
    this.x -= sx * NUDGE
    this.y += sy * NUDGE
    const len = Math.hypot(this.x, this.y)
    if (len > MAX_SHIFT) {
      this.x *= MAX_SHIFT / len
      this.y *= MAX_SHIFT / len
    }
  }
  /** Lets the shift return for `dt` s; returns how far the body moved since the last step [dx, dy]. */
  step(dt: number): [number, number] {
    const k = Math.exp(-Math.max(0, dt) / SHIFT_TAU)
    this.x = Math.abs(this.x * k) < REST ? 0 : this.x * k
    this.y = Math.abs(this.y * k) < REST ? 0 : this.y * k
    const d: [number, number] = [this.x - this.lx, this.y - this.ly]
    this.lx = this.x
    this.ly = this.y
    return d
  }
}

/** Spring-bone steps of at most one 60 Hz frame: three-vrm's inertia is per step, so 30 fps (docked) swings like 60; none at all while time stands still. */
export const springSteps = (dt: number) => (dt > 0 ? Math.min(4, Math.max(1, Math.round(dt * 60))) : 0)

/** Highest value of the global spring sliders (percent; 100 = the model's own settings). */
export const MAX_SPRING_PCT = 200
/** Lowest damping (percent): without drag hair and clothes would never come to rest (`MIN_DAMPING_PCT` in config.rs). */
export const MIN_DAMPING_PCT = 10
/**
 * A joint's stiffness and drag scaled by the global sliders, always from the model's own values (never compounding):
 * stiffness percent is clamped to 0..MAX_SPRING_PCT, damping to MIN_DAMPING_PCT..MAX_SPRING_PCT (NaN counts as 100);
 * stiffness stays >= 0 and drag within 0..1.
 */
export function scaleSpring(stiffness: number, dragForce: number, stiffPct: number, dampPct: number) {
  const k = (p: number, min: number) => (Number.isFinite(p) ? Math.min(MAX_SPRING_PCT, Math.max(min, p)) : 100) / 100
  return { stiffness: Math.max(0, stiffness * k(stiffPct, 0)), dragForce: Math.min(1, Math.max(0, dragForce * k(dampPct, MIN_DAMPING_PCT))) }
}

/** Why a 3D character is shown as the demo figure instead. */
export type Why3d = 'webgl' | 'software' | 'load'
const NOTICES: Record<Why3d, string> = {
  webgl: '3D view unavailable: WebGL could not be started',
  software: '3D view unavailable: no graphics hardware acceleration (software rendering would use several CPU cores)',
  load: '3D view unavailable: the model could not be loaded',
}
export class View3dError extends Error {
  why: Why3d
  constructor(why: Why3d, detail?: string) {
    super(detail ? `${NOTICES[why]} (${detail})` : NOTICES[why])
    this.why = why
  }
}
/** The short notice shown over the demo figure; any unexpected error counts as a failed load. */
export const notice3d = (e: unknown) => NOTICES[e instanceof View3dError ? e.why : 'load']

/** The figure is not drawn while the page is hidden or minimised, or its box has no room (docked in a short sidebar). */
export const paused = (hidden: boolean, minimized: boolean, w: number, h: number) => hidden || minimized || w < 4 || h < 4
