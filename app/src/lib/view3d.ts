// Pure helpers of the 3D avatar view (vrmPuppet.ts): camera framing, frame budget, pixel ratio, the software
// renderer check, the window-drag body shift and spring-bone stepping and scaling. No three.js here, so they are
// unit-tested in node (tests/view3d.test.ts).

/** Vertical field of view of the camera, degrees: narrow, so the figure is not distorted. */
export const FOV = 25
/** A view at least this much taller than wide shows the whole figure; a squarer or wider one the head and chest. */
export const FULL_BODY_RATIO = 1.2
/** Room around the full figure. */
const MARGIN = 1.08
/** Frame rate cap of the 3D view: a 144 Hz screen must not make it render (and cost) more than 60 fps. */
export const MAX_FPS = 60

/** Whole figure or head and chest, chosen by the shape of the view (`w`, `h` CSS px). */
export const fullBody = (w: number, h: number) => h >= w * FULL_BODY_RATIO

/**
 * Camera height and distance (metres) for a figure whose rest-pose bounds are `minY..maxY` high and `width` wide,
 * head at `headY`, in a view of `aspect` (w / h). Full body: the bounds with a margin; bust: a fixed window around
 * the head, as VRM models are in metres at human scale.
 */
export function frameCamera(full: boolean, minY: number, maxY: number, width: number, headY: number, aspect: number) {
  const [cy, height, wide] = full ? [(minY + maxY) / 2, (maxY - minY) * MARGIN, width * MARGIN] : [headY - 0.12, 0.65, 0.55]
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  const a = aspect > 0 ? aspect : 1
  return { y: cy, dist: Math.max(height / 2 / tan, wide / 2 / (tan * a)) }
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

/** Spring-bone steps of at most one 60 Hz frame: three-vrm's inertia is per step, so 15-30 fps (docked) swings like 60. */
export const springSteps = (dt: number) => Math.min(4, Math.max(1, Math.round(dt * 60)))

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
