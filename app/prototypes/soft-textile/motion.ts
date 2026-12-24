// What moves: the body's sway, the two springs that feel it, and the packed time step the cloth solver gets from both.
import { packStep, type Optimiser, type Shape } from './cloth.ts'
import { CENTRES, REST_POSES, shapes } from './figure.ts'
import { SoftPair, type Pose, type Vec3 } from '../../src/lib/soft.ts'

/** Sway: sideways reach and hop in metres, rate, and Booboink's gain on the felt acceleration. */
const SWAY = 0.03, HOP = 0.012, SWAY_HZ = 1.7, SHAKE_GAIN = 1.5

/** Body and cloth at one time step; `x` is null while there is no cloth. */
export interface Moment { time: number; x: Float32Array | null; poses: Pose[]; offset: Vec3 }

/** What to draw between two neighbouring time steps. Further apart the straight line would cut through the curved motion. */
export function between(a: Moment, b: Moment, t: number): Moment {
  const mix = <T extends ArrayLike<number>>(p: T, q: T) => Array.from(p, (v, i) => v + t * (q[i] - v))
  return {
    time: a.time + t * (b.time - a.time), offset: mix(a.offset, b.offset) as Vec3,
    x: a.x && b.x ? a.x.map((v, i) => v + t * (b.x![i] - v)) : b.x ?? a.x,
    poses: a.poses.map((p, i) => Object.fromEntries((['move', 'turn', 'tipMove', 'tipTurn'] as const).map((k) => [k, mix(p[k], b.poses[i][k])])) as unknown as Pose),
  }
}

export class Motion {
  soft = new SoftPair(CENTRES)
  softOn = true
  shaking = false
  /** Keep the cloth out of the body and the drawn body within reach of its ellipsoids. */
  guard = true
  /** Multiplies the sway. */
  strength = 1
  offset: Vec3 = [0, 0, 0]
  poses: Pose[] = REST_POSES
  private amount = 0
  private phase = 0
  private speed: Vec3 = [0, 0, 0]
  private body: Shape[] = shapes(REST_POSES, [0, 0, 0])

  /** Moves everything on by one cloth time step. */
  advance(dt: number, optimiser: Optimiser): Float32Array {
    this.amount += Math.min(Math.max((this.shaking ? 1 : 0) - this.amount, -2 * dt), 2 * dt)
    this.phase = this.amount > 0 ? this.phase + 2 * Math.PI * SWAY_HZ * dt : 0
    const reach = this.amount * this.strength
    const offset: Vec3 = [SWAY * reach * Math.sin(this.phase), HOP * reach * Math.sin(2 * this.phase), 0]
    const speed = offset.map((v, a) => (v - this.offset[a]) / dt) as Vec3
    this.soft.drive = speed.map((v, a) => (-SHAKE_GAIN * (v - this.speed[a])) / dt) as Vec3
    this.offset = offset
    this.speed = speed
    if (this.softOn) {
      this.soft.advance(dt)
      this.poses = this.soft.poses()
    } else {
      this.soft.reset()
      this.poses = REST_POSES
    }
    const before = this.body
    this.body = shapes(this.poses, offset)
    return packStep(before, this.body, offset, dt, optimiser, this.guard)
  }
}
