import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { armPose } from '../src/lib/armPose.ts'

const near = (v: Vector3, x: number, y: number, z: number, slack = 0.02) => assert.ok(v.distanceTo(new Vector3(x, y, z).normalize()) <= slack, `${v.toArray()}`)

/** Directions of forearm and palm in the rig after the pose, for a T-pose rig facing `xz` * z. */
function pose(g: number[], side: -1 | 1, xz = 1) {
  const rest = new Vector3(xz * side, 0, 0)
  const q = armPose(g, 0, side, rest, rest, xz)
  const fore = q.upper.clone().multiply(q.lower)
  const hand = fore.clone().multiply(q.hand)
  const body = (v: Vector3) => new Vector3(xz * v.x, v.y, xz * v.z)
  return {
    upper: body(rest.clone().applyQuaternion(q.upper)),
    fore: body(rest.clone().applyQuaternion(fore)),
    palm: body(new Vector3(0, -1, 0).applyQuaternion(hand)),
  }
}

test('the arm follows the directions with the palm towards the body', () => {
  for (const xz of [1, -1])
    for (const side of [-1, 1] as const) {
      const hanging = pose([0, -1, 0, 0, -1, 0], side, xz)
      near(hanging.upper, 0, -1, 0)
      near(hanging.fore, 0, -1, 0)
      near(hanging.palm, -side, 0, 0)
      // Forearm across the belly, in front of it: the palm faces back.
      const across = pose([0, -1, 0, -side * 0.8, 0, 0.6], side, xz)
      near(across.fore, -side * 0.8, 0, 0.6)
      assert.ok(across.palm.z < -0.6, `${across.palm.toArray()}`)
      // Hand up at the chin: still towards the body.
      assert.ok(pose([side * 0.2, -1, 0.2, -side * 0.4, 1, 0.3], side, xz).palm.z < -0.5)
    }
})
