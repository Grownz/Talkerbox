// The scripted motion of the figure on the page for a real model.
import { Vector3 } from 'three'
import { standOn, type Vrm3d } from '../../src/lib/vrmPuppet.ts'

/** Sideways way of the hips and how far they sink (metres), their roll and the figure's turn (radians). */
export type Stance = [x: number, y: number, roll: number, turn: number]
const SWAY: Stance = [0.05, 0.02, 0.06, 0.35]
/** Turns per second of the sway and of the turning. */
const SWAY_HZ = 0.9, TURN_HZ = 0.55

/** What the figure does, by time alone, so that every run gets the same motion. */
export class Script {
  sway = false
  turn = false
  /** Multiplies all ways and angles. */
  strength = 1
  private amount = [0, 0]
  private time = 0

  advance(dt: number): Stance {
    this.time += dt
    const [s, t] = [this.sway, this.turn].map((on, i) => (this.amount[i] += Math.min(Math.max((on ? this.strength : 0) - this.amount[i], -2 * dt), 2 * dt)))
    const a = 2 * Math.PI * SWAY_HZ * this.time
    return [SWAY[0] * s * Math.sin(a), -SWAY[1] * s * Math.sin(a) ** 2, SWAY[2] * s * Math.sin(a + 0.6), SWAY[3] * t * Math.sin(2 * Math.PI * TURN_HZ * this.time)]
  }
}

/** Puts the figure's humanoid bones there, over planted feet as in the app where its legs allow that. */
export function pose(v: Vrm3d, [x, y, roll, turn]: Stance) {
  const { vrm, legs, offset, xz } = v, scene = vrm.scene
  if (legs) standOn(legs, scene.scale.x, xz, y, 0, roll, x, 0)
  const spine = vrm.humanoid.getNormalizedBoneNode('spine')
  if (legs && spine) spine.rotation.z = -xz * roll
  const [dx, dy] = legs ? [0, 0] : [x, y]
  scene.position.set(offset.x + dx, dy, offset.z).applyAxisAngle(new Vector3(0, 1, 0), turn)
  scene.rotation.y = turn + (xz < 0 ? Math.PI : 0)
  vrm.humanoid.update()
  scene.updateMatrixWorld(true)
}
