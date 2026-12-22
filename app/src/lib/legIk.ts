// Feet that stay where they are while the hips of a 3D figure move (vrmPuppet.ts): a two-bone IK per leg and the limits
// of how far the hips may go. It works on three-vrm's normalized bones, whose rest rotations are all identity, in the
// space of their rig. Pure (three.js maths only), unit-tested in node (tests/legIk.test.ts). Nothing is kept between
// frames, so nothing can drift.
import { Quaternion, Vector3 } from 'three'

/** One leg at rest: the hip joint from the hips bone, the knee from the hip joint, the ankle from the knee. */
export interface Leg {
  hip: Vector3
  thigh: Vector3
  shin: Vector3
}
/** The hips' offset from rest and, per leg, the local rotations of upper leg, lower leg and foot. */
export interface Stance {
  x: number
  y: number
  legs: { upper: Quaternion; lower: Quaternion; foot: Quaternion }[]
}

/** The leg is never stretched further than this share of its length: near the full length the knee would snap. */
export const LEG_REACH = 0.997
/** The hips move at most this share of the leg length from rest. */
export const HIPS_MOVE = 0.2
/** Room (share of the leg length) in which the hips slow down before the legs would be stretched. */
const SOFT = 0.01
/** Forward share of the leg length in the knee's direction: a straight leg bends forward, a leg bent at rest stays in its plane. */
const FORWARD = 0.1

export const legLength = (l: Leg) => l.thigh.length() + l.shin.length()

/** Whether the figure can stand on these legs: real lengths, feet well below the hips, and room to bend for HIPS_MOVE. */
export function canStand(legs: readonly Leg[]): boolean {
  return legs.every((l) => {
    const len = legLength(l)
    const drop = -(l.thigh.y + l.shin.y)
    return Number.isFinite(len) && len > 0 && drop > 0.5 * len && Math.abs(l.thigh.length() - l.shin.length()) < drop - 1.5 * HIPS_MOVE * len
  })
}

/**
 * Turns (from rest, in the rig's space) of the upper and lower leg that put the ankle at `to`, seen from the hip joint;
 * a point out of reach is aimed at. The knee bends towards `fwd` (1: +z, -1: -z).
 */
export function solveLeg(leg: Leg, to: Vector3, fwd: 1 | -1): { upper: Quaternion; lower: Quaternion } {
  const [a, b] = [leg.thigh.length(), leg.shin.length()]
  const dir = to.clone().normalize()
  if (!(a > 0 && b > 0 && dir.lengthSq() > 0)) return { upper: new Quaternion(), lower: new Quaternion() }
  const d = Math.min(a + b, Math.max(Math.abs(a - b), to.length()))
  // Where the knee points: its offset from the straight line at rest, and forward; square to the new line.
  const line = leg.thigh.clone().add(leg.shin).normalize()
  const pole = leg.thigh.clone().addScaledVector(line, -leg.thigh.dot(line))
  pole.z += fwd * FORWARD * (a + b)
  pole.addScaledVector(dir, -pole.dot(dir)).normalize()
  const along = (a * a - b * b + d * d) / (2 * d)
  const knee = dir.clone().multiplyScalar(along).addScaledVector(pole, Math.sqrt(Math.max(0, a * a - along * along)))
  const turn = (from: Vector3, v: Vector3) => new Quaternion().setFromUnitVectors(from.clone().normalize(), v.normalize())
  return { lower: turn(leg.shin, dir.multiplyScalar(d).sub(knee)), upper: turn(leg.thigh, knee) }
}

/** The smaller of two values, rounded off (never above it) where they are within `k` of each other. */
const softMin = (a: number, b: number, k: number) => Math.min(a, b) - Math.max(0, k - Math.abs(a - b)) ** 2 / (4 * k)

/**
 * The figure with its hips moved by (`x`, `y`) and rolled by `roll` (radians about z) while both feet keep their rest
 * position and rotation. The hips go at most HIPS_MOVE of the leg length, and only as high as both legs reach
 * (LEG_REACH, eased over SOFT): they stand a little lower than at rest when the legs are straight there.
 */
export function stand(legs: readonly Leg[], x: number, y: number, roll: number, fwd: 1 | -1): Stance {
  const len = Math.min(...legs.map(legLength))
  const k = Math.min(1, (HIPS_MOVE * len) / (Math.hypot(x, y) || 1))
  const turn = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), roll)
  const back = turn.clone().invert()
  // The ankles at rest, seen from the hip joints as they are now.
  const to = legs.map((l) => {
    const p = l.hip.clone().add(l.thigh).add(l.shin).sub(l.hip.clone().applyQuaternion(turn))
    p.x -= x * k
    return p
  })
  let up = y * k
  legs.forEach((l, i) => {
    const room = to[i].y + Math.sqrt(Math.max(0, (LEG_REACH * legLength(l)) ** 2 - to[i].x ** 2 - to[i].z ** 2))
    up = softMin(up, room, SOFT * len)
  })
  return {
    x: x * k,
    y: up,
    legs: legs.map((l, i) => {
      const { upper, lower } = solveLeg(l, to[i].setY(to[i].y - up), fwd)
      return { upper: back.clone().multiply(upper), lower: upper.clone().invert().multiply(lower), foot: lower.clone().invert() }
    }),
  }
}
