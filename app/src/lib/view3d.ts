// Pure helpers of the 3D avatar view (vrmPuppet.ts): camera framing, frame budget, pixel ratio and the software
// renderer check. No three.js here, so they are unit-tested in node (tests/view3d.test.ts).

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
