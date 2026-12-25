import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import type { VRM } from '@pixiv/three-vrm'
import type { SwingZone, Vec3 } from '../src/lib/look3d.ts'
import { MAX_SPRING_PCT, springSteps } from '../src/lib/view3d.ts'
import { SWING, chainKind, chainWeights, findChains, mixWeights, springOf, surfaceGraph, zoneShape, type ChainJoint } from '../src/lib/swing3d.ts'
import { addSprings, addZones, nameChains, restSkin, swingAnchors } from '../src/lib/vrmPuppet.ts'

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

test('bones are taken for hair, ears, tail, bust, skirt or cloth by English and Japanese names', () => {
  const kinds: Record<string, string[]> = {
    hair: ['Hair_F', 'hair.001', 'J_Sec_Hair1_01', '_yure_hair_h_01b', 'FrontHair_L', 'ponytail_2', 'Pony_Tail', '前髪１', '髪', 'アホ毛', '左もみあげ', 'ツインテ右'],
    tail: ['tail_01', 'BoneTailA', 'Tail.003', '尻尾1', 'しっぽ'],
    ear: ['Ear_L', 'cat_ear.R', 'LeftEar', '左耳', '猫耳右'],
    bust: ['Breast_L', 'bust1_R', '左胸', '右胸操作', '胸'],
    skirt: ['Skirt01_A', 'スカート_0_1', 'dress_front'],
    cloth: ['ribbon_2', 'リボン左', 'マフラー1', 'Scarf', 'BoneRib2L_A_yure_soft_', 'Tie1'],
  }
  for (const [kind, names] of Object.entries(kinds)) for (const n of names) assert.equal(chainKind(n), kind, n)
  const none = ['Head', 'LeftForeArm', 'upper_arm_twist.L', 'Hair_IK', 'スカートＩＫ', '左足D', '胸親', '左腕捩', 'thumb_01', 'Hairband', 'earring_L', 'Heart', 'detail_1', 'Chest', 'UpperChest', 'elbow.L', 'skirt_ctrl', 'bone_12', 'Spine', '髪飾り', '']
  for (const n of none) assert.equal(chainKind(n), null, n)
})

const joints = (list: [name: string, parent: number, weight?: number, human?: boolean][]): ChainJoint[] => list.map(([name, parent, weight = 1, human = false]) => ({ name, parent, weight, human }))

test('chains start at named bones below the humanoid ones; hubs stay still, branches swing on their own', () => {
  const chains = findChains(
    joints([
      ['Hips', -1, 1, true], // 0
      ['Head', 0, 1, true], // 1
      ['Hair', 1], // 2: the hair as a whole
      ['Hair_L', 2], // 3
      ['joint7', 3], // 4: goes on without a name
      ['Hair_L_end', 4, 0], // 5: no skin
      ['Hair_R', 2], // 6
      ['Tail1', 0], // 7
      ['Tail2', 7, 5], // 8
      ['joint9', 7, 1], // 9: a branch without a name
      ['Skirt_IK', 0], // 10
      ['Skirt_empty', 0, 0], // 11
      ['Breast_L', 0, 1, true], // 12: mapped to the humanoid
      ['Skirt_hub', 0], // 13: above a humanoid bone
      ['Leg', 13, 1, true], // 14
      ['Hand', 14], // 15: no kind
    ]),
  )
  assert.deepEqual(chains, [
    { kind: 'hair', links: [[3, 4], [4, 5]] },
    { kind: 'hair', links: [[6, -1]] },
    { kind: 'tail', links: [[7, 8], [8, -1]] },
    { kind: 'tail', links: [[9, -1]] },
  ])
  assert.deepEqual(findChains(joints([['a', 1], ['b', 0]])), [], 'a loop of parents ends')
})

/** A tube of `rings` rings of 8 along `way`, each ring a separate shell when `split`. */
function tube(way: (t: number) => Vec3, radius: number, rings: number, split = false) {
  const points: number[] = []
  const tris: number[] = []
  const ring = (t: number) => {
    const c = new THREE.Vector3(...way(t))
    const dir = new THREE.Vector3(...way(t + 0.01)).sub(new THREE.Vector3(...way(t - 0.01))).normalize()
    const u = new THREE.Vector3(0, 0, 1)
    const v = u.clone().cross(dir)
    const at = points.length / 3
    for (let i = 0; i < 8; i++) points.push(...c.clone().addScaledVector(u, radius * Math.cos((i * Math.PI) / 4)).addScaledVector(v, radius * Math.sin((i * Math.PI) / 4)))
    return at
  }
  const wall = (a: number, b: number) => {
    for (let i = 0; i < 8; i++) tris.push(a + i, a + ((i + 1) % 8), b + i, b + i, a + ((i + 1) % 8), b + ((i + 1) % 8))
  }
  let last = ring(0)
  for (let r = 1; r <= rings; r++) {
    if (split && r > 1) last = ring((r - 1) / rings)
    const next = ring(r / rings)
    wall(last, next)
    last = next
  }
  return { points, tris }
}
const join = (...parts: { points: number[]; tris: number[] }[]) => {
  const out = { points: [] as number[], tris: [] as number[] }
  for (const p of parts) {
    out.tris.push(...p.tris.map((i) => i + out.points.length / 3))
    out.points.push(...p.points)
  }
  return out
}
const graph = (m: { points: number[]; tris: number[] }, gap = 0.008) => surfaceGraph(Float32Array.from(m.points), Uint32Array.from(m.tris), gap)

test('a tail zone bends with the tail, over all its shells, and leaves the leg beside it alone', () => {
  // A half circle of 0.3 m radius, and a leg 3 cm beside its middle.
  const way = (t: number): Vec3 => [0.3 * Math.sin(Math.PI * t), 0.3 * Math.cos(Math.PI * t), 0]
  const tail = tube(way, 0.04, 40, true)
  const leg = tube((t) => [0.41, 0.5 - t, 0], 0.04, 40)
  const s = graph(join(tail, leg))
  const zone: SwingZone = { kind: 'tail', root: way(0), tip: way(1), size: 5 }
  const shape = zoneShape(s, zone, 1.6)!
  assert.ok(shape.joints.length >= 6)
  // Smoothing cuts the curve a little; every joint stays inside the tail.
  for (const [x, y, z] of shape.joints) assert.ok(Math.abs(Math.hypot(x, y) - 0.3) < 0.04 && Math.abs(z) < 0.02, `${[x, y, z]}`)
  const n = tail.points.length / 3
  assert.ok(shape.vertices.every((v) => v < n), 'only the tail')
  const weight = new Map(shape.vertices.map((v, i) => [v, [shape.weight[i], shape.along[i]]]))
  // The two sides of every seam are the same.
  for (let r = 1; r < 40; r++)
    for (let i = 0; i < 8; i++) {
      const [a, b] = [r * 16 - 8 + i, r * 16 + i].map((v) => weight.get(v) ?? [0, 0])
      near(a[0], b[0])
      near(a[1], b[1])
    }
  const tip = shape.vertices.indexOf(n - 1)
  assert.ok(shape.weight[tip] > 0.6 && shape.along[tip] > shape.joints.length - 1.5)
  assert.ok((weight.get(0)?.[0] ?? 0) < 0.05, 'the root stays with the body')
})

test('the bust zone ends at its points; zones without length, size or surface do nothing', () => {
  const s = graph(tube((t) => [0, 1.6 * t, 0], 0.05, 80))
  const zone: SwingZone = { kind: 'bust', root: [0.05, 1, 0], tip: [0.05, 0.95, 0], size: 5 }
  const { vertices, weight } = zoneShape(s, zone, 1.6)!
  assert.ok(Math.max(...weight) > 0.9)
  for (const v of vertices) assert.ok(s.points[v * 3 + 1] > 0.86 && s.points[v * 3 + 1] < 1.09, 'not up to the face')
  assert.equal(zoneShape(s, { ...zone, tip: zone.root }, 1.6), null)
  assert.equal(zoneShape(s, { ...zone, size: 0 }, 1.6), null)
  assert.equal(zoneShape(graph({ points: [NaN, 0, 0], tris: [] }), zone, 1.6), null)
})

test('skin weights sum to 1, with at most four bones, and hardly change between close places', () => {
  for (const n of [1, 3, 6])
    for (let a = 0; a <= n; a += 0.05) {
      const w = chainWeights(a, n)
      near(w.reduce((s, [, v]) => s + v, 0), 1)
      assert.ok(w.every(([j, v]) => j >= 0 && j < n && v >= 0))
      const next = new Map(chainWeights(a + 1e-4, n))
      for (const [j, v] of w) assert.ok(v < 1e-3 || Math.abs((next.get(j) ?? 0) - v) < 1e-3)
    }
  assert.deepEqual(mixWeights([[3, 1]], [[9, 0.25]]), [[3, 0.75], [9, 0.25]])
  assert.deepEqual(mixWeights([[3, 1]], [[9, 1], [8, 1]]), [[9, 0.5], [8, 0.5]], 'overlapping zones share')
  assert.deepEqual(
    mixWeights([[0, 0.4], [1, 0.3], [2, 0.2], [3, 0.1]], [[9, 0.3], [8, 0.02]], true).map(([b, w]) => [b, +w.toFixed(3)]),
    [[9, 0.3], [8, 0.02], [0, 0.389], [1, 0.291]],
    'kept zones have all of their share',
  )
  const many = mixWeights([[0, 0.25], [1, 0.25], [2, 0.25], [3, 0.25]], [[9, 0.5]])
  assert.equal(many.length, 4)
  near(many.reduce((s, [, v]) => s + v, 0), 1)
})

test('spring values stay stable for any chain length and slider', () => {
  for (const kind of Object.keys(SWING) as (keyof typeof SWING)[])
    for (const n of [1, 3, 10, 40]) {
      const { stiffness, dragForce } = springOf(kind, 1, n)
      assert.ok(dragForce > 0 && dragForce <= 1)
      // Verlet: stable below 2 (2 - drag) of the pull per step.
      assert.ok((stiffness / 60) * (MAX_SPRING_PCT / 100) <= 1, `${kind} ${n}`)
    }
})

/** A figure of one skinned mesh: a trunk on hips and head, and a tail (bones of its own when `named`). */
function figure(named: string[] = []) {
  const bones = ['hips', 'head', ...named].map((name) => Object.assign(new THREE.Bone(), { name }))
  bones[0].position.set(0, 0.8, 0)
  bones[1].position.set(0, 0.6, 0)
  bones[0].add(bones[1])
  named.forEach((_, i) => {
    bones[2 + i].position.set(0.1, 0, 0)
    bones[i ? 1 + i : 0].add(bones[2 + i])
  })
  const tail = tube((t) => [0.06 + 0.8 * t, 0.8, 0], 0.03, 40)
  const mesh = join(tube((t) => [0, 1.6 * t, 0], 0.08, 80), tail)
  const geo = new THREE.BufferGeometry()
  const count = mesh.points.length / 3
  geo.setAttribute('position', new THREE.Float32BufferAttribute(mesh.points, 3))
  geo.setIndex(mesh.tris)
  const [index, weight] = [new Uint16Array(count * 4), new Float32Array(count * 4)]
  for (let i = 0; i < count; i++) {
    const [x, y] = [mesh.points[i * 3], mesh.points[i * 3 + 1]]
    index[i * 4] = x > 0.1 && named.length ? Math.min(named.length, Math.floor(x / 0.1)) + 1 : y > 1.3 ? 1 : 0
    weight[i * 4] = 1
  }
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(index, 4))
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(weight, 4))
  const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
  const scene = new THREE.Group()
  // Turned and scaled: zone points are in the model's own space.
  scene.rotation.y = 0.5
  scene.scale.setScalar(1.2)
  scene.add(bones[0], skin)
  scene.updateMatrixWorld(true)
  skin.bind(new THREE.Skeleton(bones))
  const raw: Record<string, THREE.Object3D> = { hips: bones[0], head: bones[1] }
  const humanoid = { getRawBoneNode: (n: string) => raw[n] ?? null, humanBones: { hips: { node: bones[0] }, head: { node: bones[1] } } }
  const vrm = { scene, humanoid } as unknown as VRM
  const places = () => {
    scene.updateMatrixWorld(true)
    skin.skeleton.update()
    return Array.from({ length: count }, (_, i) => skin.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(skin.matrixWorld))
  }
  return { vrm, scene, bones, skin, places, trunk: count - tail.points.length / 3 }
}
const farthest = (a: THREE.Vector3[], b: THREE.Vector3[]) => Math.max(...a.map((p, i) => p.distanceTo(b[i])))
/** Moves the hips sideways and lets the springs run; the vertices relative to the hips. */
function shake(f: ReturnType<typeof figure>, seconds: number) {
  const manager = f.vrm.springBoneManager!
  manager.setInitState()
  manager.reset()
  f.scene.position.z += 0.1
  f.scene.updateMatrixWorld(true)
  for (let i = 0; i < seconds * 60; i++) for (let n = springSteps(1 / 60); n > 0; n--) manager.update(1 / 60)
  return f.places()
}

test('a zone gives a stiff model bones that swing: the rest pose is unchanged, the body does not follow', () => {
  const f = figure()
  const before = f.places()
  const zones: SwingZone[] = [
    { kind: 'tail', root: [0.09, 0.8, 0], tip: [0.86, 0.8, 0], size: 4 },
    { kind: 'bust', root: [0, 1.1, 0.08], tip: [0, 1, 0.08], size: 4 }, // no chest or spine bone: skipped
  ]
  const chains = addZones(f.scene, zones, swingAnchors(f.vrm), restSkin(f.scene))
  assert.equal(chains.length, 1)
  assert.equal(chains[0].links[0][0].parent, f.bones[0], 'hangs on the hips')
  assert.ok(farthest(before, f.places()) < 1e-5)
  addSprings(f.vrm, chains, new THREE.Box3().setFromPoints(before))
  assert.equal(f.vrm.springBoneManager!.joints.size, chains[0].links.length)
  const rest = before.map((p) => p.clone().add(new THREE.Vector3(0, 0, 0.1)))
  const swung = shake(f, 0.1)
  assert.ok(farthest(swung.slice(f.trunk), rest.slice(f.trunk)) > 0.03, 'the tail stays behind')
  assert.ok(farthest(swung.slice(0, f.trunk), rest.slice(0, f.trunk)) < 0.01, 'the trunk does not')
  for (let i = 0; i < 180; i++) f.vrm.springBoneManager!.update(1 / 60)
  assert.ok(farthest(f.places(), rest) < 0.003, 'and it comes to rest')
})

test("a model's own named bones swing, and a long chain comes to rest too", () => {
  const names = Array.from({ length: 8 }, (_, i) => `Tail_${i + 1}`)
  const f = figure(names)
  const before = f.places()
  const joints = f.bones.map((b): [THREE.Object3D, string] => [b, b.name])
  const chains = nameChains(f.vrm, joints)
  assert.deepEqual(chains.map((c) => [c.kind, c.name, c.links.length]), [['tail', 'Tail_1', 8]])
  assert.ok(farthest(before, f.places()) < 1e-5)
  addSprings(f.vrm, chains, new THREE.Box3().setFromPoints(before))
  const rest = before.map((p) => p.clone().add(new THREE.Vector3(0, 0, 0.1)))
  assert.ok(farthest(shake(f, 0.1), rest) > 0.03)
  for (let i = 0; i < 180; i++) f.vrm.springBoneManager!.update(1 / 60)
  assert.ok(farthest(f.places(), rest) < 0.003)
  assert.deepEqual(nameChains(figure().vrm, figure().bones.map((b) => [b, b.name])), [], 'no named bones, nothing found')
})
