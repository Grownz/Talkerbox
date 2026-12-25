// Turns the directions of a gesture frame (gesturePlayer.ts) into rotations of one arm's normalized bones, palm towards
// the body. Pure (three.js maths only), unit-tested in node (tests/armPose.test.ts).
import { Matrix4, Quaternion, Vector3 } from 'three'

/** Rough place of a shoulder and length of the two bones, metres; only used to tell where the body is from the hand. */
const SHOULDER = 0.17
const UPPER = 0.27
const FOREARM = 0.25

/** The turn that takes the direction `d0` to `d` and, as far as square to `d`, `s0` to `s`. */
function frame(d0: Vector3, s0: Vector3, d: Vector3, s: Vector3): Quaternion {
  const basis = (x: Vector3, y: Vector3) => {
    const a = x.clone().normalize()
    const b = y.clone().addScaledVector(a, -y.dot(a)).normalize()
    return new Matrix4().makeBasis(a, b, a.clone().cross(b))
  }
  return new Quaternion().setFromRotationMatrix(basis(d, s).multiply(basis(d0, s0).transpose()))
}

/**
 * Local rotations of upper arm, forearm and hand that point the arm along `g[at..at+5]` (upper arm, forearm: x to the
 * picture's right, y up, z to the viewer). `side` -1 is the figure's right arm, 1 its left. `upperRest` and
 * `foreRest` are the child bone's positions (normalized bones rest unturned, so that is each bone's direction at rest);
 * `xz` -1 for a rig that faces -z (VRM 0). `show` 0..1 turns the palm from the body towards the viewer (a wave).
 */
export function armPose(g: ArrayLike<number>, at: number, side: -1 | 1, upperRest: Vector3, foreRest: Vector3, xz: number, show = 0) {
  const vec = (i: number) => new Vector3(g[i], g[i + 1], g[i + 2]).normalize()
  const rig = (v: Vector3) => new Vector3(xz * v.x, v.y, xz * v.z)
  const u = vec(at)
  const f = vec(at + 3)
  const forward = new Vector3(0, 0, 1)
  // The elbow's hinge: the way the forearm leaves the upper arm, forwards where the arm is nearly straight.
  const bend = f.clone().addScaledVector(u, -f.dot(u)).addScaledVector(forward, 0.3)
  // Palm towards the body's middle line, and a little inwards so that it stays defined with the arm aimed at the body.
  const hand = new Vector3(side * SHOULDER, 0, 0).addScaledVector(u, UPPER).addScaledVector(f, FOREARM)
  const palm = new Vector3(-hand.x, 0, -hand.z).normalize().add(new Vector3(-side * 0.5, 0, 0))
  // At rest: the elbow bends forwards and the palm faces down in a T-pose, inwards with the arm hanging.
  const u0 = upperRest.clone().normalize()
  const f0 = foreRest.clone().normalize()
  const down = new Vector3(0, -1, 0).applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(Math.sign(f0.x) || 1, 0, 0), f0))

  const upper = frame(u0, rig(forward), rig(u), rig(bend))
  const wrist = frame(f0, down, rig(f), rig(palm))
  // The forearm takes half the twist and the hand the rest, as real forearm bones do; the skin does not wring at the elbow.
  const swing = new Quaternion().setFromUnitVectors(f0.clone().applyQuaternion(upper), rig(f)).multiply(upper)
  const fore = swing.slerp(wrist, 0.5)
  const lower = upper.clone().invert().multiply(fore)
  const turned = fore.clone().invert().multiply(wrist)
  if (show > 0) {
    // Forearm and hand twist about the bone by half the angle each, on top of the pose above.
    const axis = f0.clone().applyQuaternion(wrist)
    const flat = (v: Vector3) => v.addScaledVector(axis, -v.dot(axis))
    const now = flat(down.clone().applyQuaternion(wrist)).normalize()
    const want = flat(rig(forward))
    // Only for a raised forearm (a hanging one keeps its palm), and not where it points at the viewer: the palm would spin.
    const fade = (v: number) => Math.min(1, Math.max(0, v))
    const share = (Math.min(1, show) * fade(f.y * 2) * fade((want.length() - 0.3) * 2)) / 2
    let angle = Math.atan2(now.clone().cross(want).dot(axis), now.dot(want))
    // From the body to the viewer the palm turns one way per side; a palm facing back must not pick the other one.
    if (angle * side < -Math.PI / 2) angle += side * 2 * Math.PI
    const twist = new Quaternion().setFromAxisAngle(f0, angle * share)
    lower.multiply(twist)
    turned.premultiply(twist)
  }
  return { upper, lower, hand: turned }
}
