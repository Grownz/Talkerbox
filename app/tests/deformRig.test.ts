import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Object3D, Vector3 } from 'three'
import { joinDeformRig } from '../src/lib/deformRig.ts'

/** Deform bones loose under one trajectory bone, as such a rig comes out of the export. */
function rig(names: string[]) {
  const root = new Object3D()
  const joints = names.map((n, i): [Object3D, string] => {
    const o = new Object3D()
    o.position.set(i, i, 0)
    root.add(o)
    return [o, n]
  })
  root.updateMatrixWorld(true)
  return joints
}

test('loose Auto-Rig Pro bones are joined into one skeleton, each staying where it is', () => {
  const joints = rig(['root.x', 'spine_01.x', 'shoulder.l', 'arm_twist.l', 'arm_stretch.l', 'forearm_stretch.l', 'hand.l', 'c_thumb1.l', 'thigh_twist.l', 'leg_stretch.l', 'foot.l'])
  const at = () => joints.map(([o]) => o.getWorldPosition(new Vector3()).toArray().map(Math.round))
  const before = at()
  const bones = joinDeformRig(joints)!
  assert.deepEqual(at(), before)
  const o = (name: string) => joints.find(([, n]) => n === name)![0]
  assert.equal(joints[bones.leftUpperArm!][1], 'arm_twist.l')
  for (const [child, parent] of [['spine_01.x', 'root.x'], ['shoulder.l', 'spine_01.x'], ['arm_twist.l', 'shoulder.l'], ['arm_stretch.l', 'arm_twist.l'], ['forearm_stretch.l', 'arm_twist.l'], ['hand.l', 'forearm_stretch.l'], ['c_thumb1.l', 'hand.l'], ['thigh_twist.l', 'root.x'], ['foot.l', 'leg_stretch.l']])
    assert.equal(o(child).parent, o(parent), child)
})

test('other skeletons are left alone', () => {
  const joints = rig(['Hips', 'LeftArm', 'arm_stretch.l'])
  assert.equal(joinDeformRig(joints), null)
  assert.ok(joints.every(([o]) => o.parent === joints[0][0].parent))
})
