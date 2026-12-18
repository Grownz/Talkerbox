// Physics of the soft parts (hair, ears, lashes, chest): a chain of nodes along the part, each a damped spring that
// follows where the part's own motion would put it, so a moving head makes the tip lag, overshoot and settle.
// Pure maths, no DOM. Units are the caller's, as long as x and y use the same one (e.g. image pixels).
import { MAX_SEGMENTS, MIN_SEGMENTS, type Point, type SoftParams, type SoftPreset } from './rig.ts'

export const SOFT_DEFAULTS: Record<Exclude<SoftPreset, 'custom'>, Omit<SoftParams, 'preset'>> = {
  hair: { stiffness: 0.35, damping: 0.3, reach: 0.4, segments: 6 },
  ear: { stiffness: 0.6, damping: 0.5, reach: 0.25, segments: 4 },
  lash: { stiffness: 0.8, damping: 0.6, reach: 0.15, segments: 3 },
  chest: { stiffness: 0.5, damping: 0.45, reach: 0.12, segments: 3 },
}

/** The part's physics, or the hair preset for a soft part without its own settings. */
export const softParams = (part: { soft?: SoftParams | null }): SoftParams => part.soft ?? { preset: 'hair', ...SOFT_DEFAULTS.hair }

const STEP = 1 / 120
const MAX_STEPS = 10
const TIP_FREQ = 0.55 // the tip swings at this fraction of the root's frequency: it is the floppiest
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

export class SoftChain {
  readonly n: number
  /** Node positions, 2 numbers per node; node 0 (the root) always sits on its target. */
  readonly pos: Float64Array
  private vel: Float64Array
  private prev: Float64Array
  // Scratch for step (reused every frame): the previous and the new targets, flat.
  private from: Float64Array
  private to: Float64Array
  private maxDev: number
  private omega: Float64Array
  private zeta: number
  private acc = 0

  /** `targets`: where the nodes are with no lag, root first; `length`: the part's length, which `reach` is relative to. */
  constructor(params: SoftParams, targets: Point[], length: number) {
    const seg = Math.round(Math.min(MAX_SEGMENTS, Math.max(MIN_SEGMENTS, params.segments)))
    if (targets.length !== seg + 1) throw new Error(`A chain of ${seg} segments needs ${seg + 1} targets`)
    this.n = targets.length
    this.pos = new Float64Array(this.n * 2)
    this.vel = new Float64Array(this.n * 2)
    this.prev = new Float64Array(this.n * 2)
    this.from = new Float64Array(this.n * 2)
    this.to = new Float64Array(this.n * 2)
    targets.forEach((p, i) => this.pos.set(p, i * 2))
    this.prev.set(this.pos)
    this.maxDev = Math.max(0, params.reach) * length
    const hz = lerp(1.2, 9, Math.min(1, Math.max(0, params.stiffness)))
    this.omega = Float64Array.from({ length: this.n }, (_, i) => 2 * Math.PI * hz * lerp(1, TIP_FREQ, i / (this.n - 1)))
    this.zeta = lerp(0.04, 1, Math.min(1, Math.max(0, params.damping)))
  }

  /** Jump to rest at `targets` without swinging. */
  reset(targets: Point[]) {
    targets.forEach((p, i) => this.pos.set(p, i * 2))
    this.prev.set(this.pos)
    this.vel.fill(0)
    this.acc = 0
  }

  /** Pushes every node (not the root) by `v` units per second, e.g. a nod or a breath. */
  kick(vx: number, vy: number) {
    for (let i = 1; i < this.n; i++) {
      this.vel[i * 2] += vx
      this.vel[i * 2 + 1] += vy
    }
  }

  /** Advances `dt` seconds towards `targets` (the lagless positions now); the previous targets are blended in over the step. */
  step(dt: number, targets: Point[]) {
    if (!(dt > 0) || targets.length !== this.n) return
    const { from, to } = this
    from.set(this.prev)
    for (let i = 0; i < this.n; i++) {
      to[i * 2] = targets[i][0]
      to[i * 2 + 1] = targets[i][1]
    }
    this.acc += dt
    const steps = Math.min(MAX_STEPS, Math.floor(this.acc / STEP))
    // A long stall (window dragged, tab asleep) must not replay hundreds of steps.
    this.acc = steps === MAX_STEPS ? 0 : this.acc - steps * STEP
    const total = steps
    for (let s = 1; s <= total; s++) this.sub(from, to, s / total)
    if (total) this.prev.set(to) // without a whole step this frame the blend keeps starting from the old targets
  }

  private sub(from: Float64Array, to: Float64Array, t: number) {
    const { pos, vel, n, maxDev, zeta } = this
    for (let i = 0; i < n; i++) {
      const k = i * 2
      const tx = lerp(from[k], to[k], t)
      const ty = lerp(from[k + 1], to[k + 1], t)
      if (i === 0) {
        pos[k] = tx
        pos[k + 1] = ty
        vel[k] = vel[k + 1] = 0
        continue
      }
      const w = this.omega[i]
      for (let a = 0; a < 2; a++) {
        const target = a ? ty : tx
        vel[k + a] += (w * w * (target - pos[k + a]) - 2 * zeta * w * vel[k + a]) * STEP
        pos[k + a] += vel[k + a] * STEP
      }
      // Keep the swing within `reach`: stop at the limit and drop the outward speed.
      const dx = pos[k] - tx
      const dy = pos[k + 1] - ty
      const d = Math.hypot(dx, dy)
      if (d > maxDev) {
        const f = d ? maxDev / d : 0
        pos[k] = tx + dx * f
        pos[k + 1] = ty + dy * f
        const out = d ? (vel[k] * dx + vel[k + 1] * dy) / d : 0
        if (out > 0) {
          vel[k] -= (out * dx) / d
          vel[k + 1] -= (out * dy) / d
        }
      }
    }
  }
}
