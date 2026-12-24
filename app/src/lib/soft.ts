// Soft bodies: one damped spring per mass with a softer tip riding on it, and a soft contact between two of them.
// Ported from site/js/physics.js of github.com/SlimeCodex/Booboink (MIT, Copyright (c) 2026 SlimeCodex, see
// THIRD_PARTY_NOTICES.md). Metres, seconds, x sideways, y up, z forward, for a figure of FIGURE metres. Pure, so it is
// unit-tested in node (tests/soft.test.ts); softZones.ts moves the bones of a 3D character with it.
import type { Vec3 } from './look3d.ts'

export type { Vec3 }
/** Row-major 3x3 matrix. */
export type Mat3 = number[]

const FREQ_HZ = 2, DAMPING = 0.12, MAX_TRAVEL = 0.035, OVERTRAVEL = 1.3, DEPTH_GAIN = 0.5, PRESS_IN = 0.008
// The second mass is a little faster and more damped, so the two fall out of step.
const FREQ_SPREAD = 0.06, DAMPING_SPREAD = 0.1
const CONTACT_GAP = 0.015, CONTACT_STIFFNESS = 150, CONTACT_SOFT = 0.012, CONTACT_DRAG = 30, CONTACT_MAX = 0.022
/** Height of the figure the lengths here are made for. */
export const FIGURE = 1.6
export const MASS_RADIUS = 0.078
const SQUASH = 0.8, SWING = 2.5, SLIDE = 0.85, SUBSTEP_HZ = 240
const TIP_W = 2 * Math.PI * 3.3, TIP_DAMPING = 0.2, TIP_GAIN = 0.6, TIP_TRAVEL = 0.012, TIP_SWING = 4

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: Vec3, b: Vec3, s: number) => { for (let i = 0; i < 3; i++) a[i] += b[i] * s }
const clampLength = (a: Vec3, max: number) => {
  const l = Math.hypot(...a)
  if (l > max) for (let i = 0; i < 3; i++) a[i] *= max / l
}

/** Turns the way the mass has moved, by gain radians per metre, after scaling. */
function lean(travel: Vec3, gain: number, scale: Vec3): Mat3 {
  const a = -travel[1] * gain, b = travel[0] * gain
  const [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)]
  return [cb, 0, sb, sa * sb, ca, -sa * cb, -ca * sb, sa, ca * cb].map((m, i) => m * scale[i % 3])
}

export interface Mass {
  /** Travel and velocity of the main spring, then of the tip relative to it. */
  x: Vec3; v: Vec3; y: Vec3; u: Vec3
  w: number; zeta: number
}

export interface Pose { move: Vec3; turn: Mat3; tipMove: Vec3; tipTurn: Mat3 }

export class SoftPair {
  /** Acceleration felt by both masses, on top of the gravity they already hang in. */
  drive: Vec3 = [0, 0, 0]
  masses: Mass[]
  /** Factors on the pull back to rest and on the brake. */
  stiffness = 1
  damping = 1
  /** How far the two overlap. */
  press = 0
  private centres: Vec3[]
  /** Distance between the centres below which the two touch. */
  private touch: number
  private apart: Vec3 = [1, 0, 0]

  /** One centre is a mass on its own, without contact. */
  constructor(centres: [Vec3] | [Vec3, Vec3]) {
    this.centres = centres
    this.masses = centres.map((_, i) => ({
      x: [0, 0, 0], v: [0, 0, 0], y: [0, 0, 0], u: [0, 0, 0],
      w: 2 * Math.PI * FREQ_HZ * (1 + FREQ_SPREAD * i), zeta: DAMPING * (1 + DAMPING_SPREAD * i),
    }))
    // Masses that stand further apart than they are wide have more way to go.
    this.touch = centres.length < 2 ? 0 : Math.min(this.separate() - CONTACT_GAP, 2 * MASS_RADIUS)
  }

  reset() {
    this.press = 0
    for (const m of this.masses) for (const a of [m.x, m.v, m.y, m.u]) a.fill(0)
  }

  advance(dt: number) {
    const n = Math.max(1, Math.round(dt * SUBSTEP_HZ))
    for (let i = 0; i < n; i++) this.step(dt / n)
  }

  private step(dt: number) {
    const push = this.contact(), pull = this.stiffness, brake = 2 * this.damping
    const drive: Vec3 = [this.drive[0], this.drive[1], this.drive[2] * DEPTH_GAIN]
    this.masses.forEach((s, i) => {
      const force: Vec3 = [...drive]
      add(force, s.x, -pull * s.w * s.w * (1 + dot(s.x, s.x) / MAX_TRAVEL ** 2))
      add(force, s.v, -brake * s.zeta * s.w)
      add(force, this.apart, i === 0 ? push : -push)
      // the tip lags behind whatever moves the main mass apart from the drive
      const lag = drive.map((d, a) => (d - force[a]) * TIP_GAIN) as Vec3
      add(lag, s.y, -pull * TIP_W * TIP_W)
      add(lag, s.u, -brake * TIP_DAMPING * TIP_W)
      add(s.u, lag, dt)
      add(s.y, s.u, dt)
      clampLength(s.y, TIP_TRAVEL)
      add(s.v, force, dt)
      add(s.x, s.v, dt)
      clampLength(s.x, OVERTRAVEL * MAX_TRAVEL)
      // the ribcage is behind it: the mass can swing out freely but only press in a little
      if (s.x[2] < -PRESS_IN) {
        s.x[2] = -PRESS_IN
        s.v[2] = Math.max(s.v[2], 0)
      }
    })
    this.settle()
  }

  /** For a pair: points `apart` from the second mass to the first and returns the distance between them. */
  separate(): number {
    const [p, q] = this.centres, [a, b] = this.masses
    const d = p.map((c, i) => c + a.x[i] - q[i] - b.x[i]) as Vec3
    const gap = Math.max(Math.hypot(...d), 1e-6)
    this.apart = d.map((c) => c / gap) as Vec3
    return gap
  }

  private closing() {
    return dot(this.masses[0].v, this.apart) - dot(this.masses[1].v, this.apart)
  }

  /** Soft contact: a force that grows with the overlap, and drag while they touch. */
  private contact() {
    this.press = this.masses.length < 2 ? 0 : Math.max(0, this.touch - this.separate())
    if (this.press === 0) return 0
    return (CONTACT_STIFFNESS * this.press * (1 + (this.press / CONTACT_SOFT) ** 2) - CONTACT_DRAG * this.closing()) / 2
  }

  /** Hard limit behind the soft contact: the overlap stops at CONTACT_MAX and they move together. */
  private settle() {
    if (this.masses.length < 2) return
    const limit = this.touch - CONTACT_MAX, gap = this.separate()
    if (gap >= limit) return
    const [a, b] = this.masses
    add(a.x, this.apart, (limit - gap) / 2)
    add(b.x, this.apart, (gap - limit) / 2)
    const speed = this.closing()
    if (speed < 0) {
      add(a.v, this.apart, -speed / 2)
      add(b.v, this.apart, speed / 2)
    }
  }

  /** The two poses: slide, lean, and a sideways squash that keeps the volume. The tip's is inside its mass's. */
  poses(): Pose[] {
    const narrow = 1 - (SQUASH * Math.min(this.press, CONTACT_MAX)) / MASS_RADIUS, grow = 1 / Math.sqrt(narrow)
    return this.masses.map((s) => ({
      move: s.x.map((c) => c * SLIDE) as Vec3,
      turn: lean(s.x, SWING, [narrow, grow, grow]),
      tipMove: [...s.y],
      tipTurn: lean(s.y, TIP_SWING, [1, 1, 1]),
    }))
  }
}
