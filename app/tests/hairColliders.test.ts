import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Bone, BufferAttribute, BufferGeometry, Object3D, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { addHairColliders } from '../src/lib/hairColliders.ts'

test('hair joints rest on the skin below the head, shirt over skin first', () => {
  const scene = new Object3D()
  const chest = new Bone()
  const head = new Bone()
  chest.position.set(0, 1.2, 0)
  head.position.set(0, 0.4, 0)
  scene.add(chest)
  chest.add(head)
  // Two sheets in front of the chest bone: skin at z=0.08, a shirt at z=0.1 wound the wrong way round.
  const sheet = (z: number) => [-0.1, -0.1, z, 0.1, -0.1, z, 0.1, 0.1, z, -0.1, -0.1, z, 0.1, 0.1, z, -0.1, 0.1, z].map((n, i) => (i % 3 === 1 ? n + 1.2 : n))
  const skin = sheet(0.08)
  const shirt = sheet(0.1)
  for (let i = 0; i < shirt.length; i += 9) shirt.splice(i + 3, 6, ...shirt.slice(i + 6, i + 9), ...shirt.slice(i + 3, i + 6))
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([...skin, ...shirt]), 3))
  geometry.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(12 * 4), 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(new Float32Array(12 * 4).map((_, i) => (i % 4 ? 0 : 1)), 4))
  const mesh = new SkinnedMesh(geometry)
  scene.add(mesh)
  scene.updateMatrixWorld(true)
  mesh.bind(new Skeleton([chest]))

  const strand = new Object3D()
  head.add(strand)
  const shared: unknown[] = []
  const joints = [strand, new Object3D()].map((bone) => ({ bone, colliderGroups: shared as { colliders: any[] }[] }))
  const vrm = { scene, humanoid: { getRawBoneNode: (n: string) => (({ chest, head }) as Record<string, Object3D>)[n] ?? null }, springBoneManager: { joints: new Set(joints) } }
  addHairColliders(vrm as never)

  assert.equal(joints[1].colliderGroups.length, 0)
  assert.equal(shared.length, 0)
  const [collider] = joints[0].colliderGroups[0].colliders
  const push = new Vector3()
  const ask = (z: number) => collider.shape.calculateCollision(collider.colliderMatrix, new Vector3(0.013, 1.21, z), 0.002, push)
  assert.ok(Math.abs(ask(0.09) - -0.02) < 1e-3, 'between skin and shirt: out of the shirt')
  assert.ok(push.z > 0.99)
  assert.ok(ask(0.13) > 0)
  assert.ok(ask(0.02) > 0, 'the far side of the body is not pulled through')
})
