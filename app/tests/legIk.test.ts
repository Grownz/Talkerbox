import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { HIPS_MOVE, LEG_REACH, canStand, legLength, solveLeg, stand, type Leg } from '../src/lib/legIk.ts'
import { PoseGen, seeded } from '../src/lib/poseGen.ts'
import { pose3d } from '../src/lib/pose3d.ts'
import { glbVrm, legRig, standOn, type LegRig } from '../src/lib/vrmPuppet.ts'

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z)
const leg = (s: number, thigh = v(s * 0.02, -0.42, 0.01), shin = v(s * 0.01, -0.4, -0.02)): Leg => ({ hip: v(s * 0.09, -0.05, 0), thigh, shin })
/** Rest legs: nearly straight, straight, an A-stance and bent knees, all in metres. */
const REST_LEGS: Record<string, Leg[]> = {
  nearly: [leg(1), leg(-1)],
  straight: [1, -1].map((s) => leg(s, v(0, -0.42, 0), v(0, -0.4, 0))),
  apart: [1, -1].map((s) => leg(s, v(s * 0.15, -0.4, 0), v(s * 0.15, -0.38, 0))),
  bent: [1, -1].map((s) => leg(s, v(0, -0.38, 0.15), v(0, -0.36, -0.16))),
}

/** Knee and ankle (from the hips at rest), the foot's turn and the knee's bend of leg `i`, by forward kinematics. */
function pose(l: Leg, s: ReturnType<typeof stand>, i: number, roll: number) {
  const q = new THREE.Quaternion().setFromAxisAngle(v(0, 0, 1), roll)
  const at = v(s.x, s.y, 0).add(l.hip.clone().applyQuaternion(q))
  const knee = at.clone().add(l.thigh.clone().applyQuaternion(q.multiply(s.legs[i].upper)))
  const ankle = knee.clone().add(l.shin.clone().applyQuaternion(q.multiply(s.legs[i].lower)))
  return { hip: at, knee, ankle, foot: q.clone().multiply(s.legs[i].foot), bend: l.thigh.clone().applyQuaternion(s.legs[i].upper).angleTo(l.shin.clone().applyQuaternion(s.legs[i].upper.clone().multiply(s.legs[i].lower))) }
}

test('the feet keep place and turn over many frames, whatever the hips do, for either facing', () => {
  const rng = seeded(7)
  for (const [name, legs] of Object.entries(REST_LEGS))
    for (const fwd of [1, -1] as const)
      for (let f = 0; f < 2000; f++) {
        // Slow sways, bobs and rolls with pushes far beyond what the legs reach.
        const push = f % 100 < 5 ? 2 * rng() - 1 : 0
        const [x, y, roll] = [0.05 * Math.sin(f / 30) + push, 0.01 * Math.sin(f / 17) + 0.3 * push, 0.07 * Math.sin(f / 23)]
        const s = stand(legs, x, y, roll, fwd)
        legs.forEach((l, i) => {
          const p = pose(l, s, i, roll)
          const rest = l.hip.clone().add(l.thigh).add(l.shin)
          assert.ok(p.ankle.distanceTo(rest) < 1e-9, `${name} ${fwd} frame ${f}: the foot moved ${p.ankle.distanceTo(rest)}`)
          assert.ok(p.foot.angleTo(new THREE.Quaternion()) < 1e-6, `${name}: the foot turned`)
          assert.ok(p.hip.distanceTo(p.ankle) <= LEG_REACH * legLength(l) + 1e-9, `${name}: stretched`)
        })
        assert.ok(Math.hypot(s.x) <= HIPS_MOVE * legLength(legs[0]) + 1e-9)
      }
})

test('knees bend forward, never backwards or sideways', () => {
  for (const [name, legs] of Object.entries(REST_LEGS))
    for (const fwd of [1, -1] as const) {
      if (name === 'bent' && fwd < 0) continue // bent the other way at rest: it keeps its own plane (below)
      for (const y of [0, -0.02, -0.1]) {
        const s = stand(legs, 0, y, 0, fwd)
        legs.forEach((l, i) => {
          const p = pose(l, s, i, 0)
          const line = p.ankle.clone().sub(p.hip).normalize()
          const off = p.knee.clone().sub(p.hip)
          off.addScaledVector(line, -off.dot(line))
          assert.ok(off.z * fwd > 0.01 && Math.abs(off.x) < 0.2 * Math.abs(off.z), `${name} ${fwd} ${y}: knee offset ${off.toArray()}`)
        })
      }
    }
  const back = stand(REST_LEGS.bent, 0, -0.05, 0, -1)
  assert.ok(pose(REST_LEGS.bent[0], back, 0, 0).knee.z > 0.1, 'a leg clearly bent at rest bends on in that direction')
})

test('no popping where the legs become straight: small hip moves give small knee moves', () => {
  for (const [name, legs] of Object.entries(REST_LEGS)) {
    let last = NaN
    for (let y = -0.05; y < 0.05; y += 0.0005) {
      const { bend } = pose(legs[0], stand(legs, 0.02, y, 0, 1), 0, 0)
      assert.ok(!(Math.abs(bend - last) > 0.03), `${name} at ${y.toFixed(4)}: knee jumps ${Math.abs(bend - last)} rad for 0.5 mm`)
      last = bend
    }
  }
})

test('a figure at rest hardly changes: bent legs not at all, straight ones by well under a percent of their length', () => {
  assert.ok(Math.abs(stand(REST_LEGS.bent, 0, 0, 0, 1).y) < 1e-9)
  for (const q of stand(REST_LEGS.bent, 0, 0, 0, 1).legs) assert.ok(q.upper.angleTo(new THREE.Quaternion()) < 1e-6)
  const { y } = stand(REST_LEGS.straight, 0, 0, 0, 1)
  assert.ok(y < 0 && y > -0.008 * 0.82, `${y}`)
})

test('out of reach, too near and degenerate targets give finite turns', () => {
  const finite = (r: ReturnType<typeof solveLeg>) => [...r.upper.toArray(), ...r.lower.toArray()].every(Number.isFinite)
  const l = leg(1)
  const far = solveLeg(l, v(0, -5, 0), 1)
  const knee = l.thigh.clone().applyQuaternion(far.upper)
  assert.ok(finite(far) && knee.clone().add(l.shin.clone().applyQuaternion(far.lower)).normalize().distanceTo(v(0, -1, 0)) < 1e-6, 'aims at it, straight')
  for (const to of [v(0, 0, 0), v(0, -1e-9, 0), v(0, 0, 1), v(0, 0, -1), v(0, 2, 0)]) assert.ok(finite(solveLeg(l, to, 1)), `${to.toArray()}`)
  for (const bad of [leg(1, v(0, 0, 0)), leg(1, undefined, v(0, 0, 0)), leg(1, v(0, 0, 0), v(0, 0, 0)), leg(1, v(NaN, -1, 0))]) {
    assert.ok(!canStand([bad, l]))
    if (!Number.isNaN(bad.thigh.x)) assert.ok(finite(solveLeg(bad, v(0, -0.5, 0), 1)))
  }
  assert.ok(!canStand([leg(1, v(0, 0, 0.4), v(0, -0.4, 0)), l]), 'a sitting figure does not stand on its legs')
  assert.ok(!canStand([leg(1, v(0, -0.75, 0), v(0, -0.05, 0)), l]), 'a shin too short to bend')
  for (const legs of Object.values(REST_LEGS)) assert.ok(canStand(legs))
})

/** The MMD fixture; `edit` changes the file before three-vrm sees it. */
async function mmd(edit: (scene: THREE.Object3D, skin: THREE.SkinnedMesh[]) => void = () => {}) {
  const bytes = readFileSync(new URL('./fixtures/mmd-figure.glb', import.meta.url))
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  const skin: THREE.SkinnedMesh[] = []
  gltf.scene.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh && skin.push(o as THREE.SkinnedMesh)))
  edit(gltf.scene, skin)
  gltf.scene.updateMatrixWorld(true)
  const { vrm } = glbVrm(gltf)
  vrm.scene.updateMatrixWorld(true)
  return vrm
}
type Vrm = Awaited<ReturnType<typeof mmd>>
const world = (o: THREE.Object3D) => ({ p: o.getWorldPosition(v(0, 0, 0)), q: o.getWorldQuaternion(new THREE.Quaternion()) })

/** Runs the speech animation with window drags on a rig and returns the largest foot move (m) and turn, and hip move. */
function walk(vrm: Vrm, r: LegRig, xz: number, feet: THREE.Object3D[]) {
  const rest = feet.map(world)
  const hips = vrm.humanoid.getRawBoneNode('hips')!
  const from = world(hips).p
  const gen = new PoseGen(seeded(3))
  let [move, turn, hip] = [0, 0, 0]
  for (let f = 0; f < 1500; f++) {
    const pose = gen.step(f * 16, f % 300 < 200 ? 0.9 : 0)
    const p = pose3d(pose)
    const push = f % 200 < 20 ? 0.1 * (1 - (f % 200) / 20) : 0
    standOn(r, vrm.scene.scale.x, xz, -pose.lift * 1.6, p.lean, p.hipRoll, push, -push)
    vrm.humanoid.update()
    vrm.scene.updateMatrixWorld(true)
    feet.forEach((o, i) => {
      const now = world(o)
      move = Math.max(move, now.p.distanceTo(rest[i].p))
      turn = Math.max(turn, now.q.angleTo(rest[i].q))
    })
    hip = Math.max(hip, world(hips).p.distanceTo(from))
  }
  return { move, turn, hip }
}

test('the real bones of a converted model: planted at any scale, place and facing (VRM 0.x turned round)', async () => {
  for (const [scale, turned] of [[1, false], [0.01, false], [2.5, true]] as const) {
    const vrm = await mmd()
    const r = legRig(vrm)
    assert.ok(r, 'the fixture stands on its legs')
    vrm.scene.scale.setScalar(scale)
    vrm.scene.position.set(0.7, 0, -0.3)
    if (turned) vrm.scene.rotation.y = Math.PI
    vrm.scene.updateMatrixWorld(true)
    const feet = (['leftFoot', 'rightFoot'] as const).map((b) => vrm.humanoid.getRawBoneNode(b)!)
    const { move, turn, hip } = walk(vrm, r, turned ? -1 : 1, feet)
    assert.ok(move < 1e-5 * Math.max(1, scale), `feet moved ${move} m at scale ${scale}`)
    assert.ok(turn < 1e-5, `feet turned ${turn}`)
    assert.ok(hip > 0.01 * Math.min(1, scale), `the hips move (${hip} m)`)
  }
})

/** Moves the leg skin to `左足D`-style bones beside the leg, as most current MMD models have it. */
function dBones(scene: THREE.Object3D, skin: THREE.SkinnedMesh[], shift = 0) {
  for (const s of ['左', '右']) {
    let parent = scene.getObjectByName('センター')!
    for (const n of ['足', 'ひざ', '足首', 'つま先']) {
      const src = scene.getObjectByName(s + n)
      if (!src) continue // only the left foot has a toe
      const d = new THREE.Bone()
      d.name = `${s}${n}D`
      scene.updateMatrixWorld(true)
      src.matrixWorld.decompose(d.position, d.quaternion, d.scale)
      d.position.x += shift
      scene.add(d)
      d.updateMatrixWorld(true)
      parent.attach(d)
      parent = d
      for (const m of skin) m.skeleton.bones = m.skeleton.bones.map((b) => (b === src ? d : b))
    }
  }
}

test('MMD "D" bones that carry the leg skin follow the legs; a mesh on unrelated bones turns the planting off', async () => {
  let d: THREE.Object3D[] = []
  const vrm = await mmd((scene, skin) => {
    dBones(scene, skin)
    d = ['左足首D', '右足首D'].map((n) => scene.getObjectByName(n)!)
  })
  assert.deepEqual(d.map((o) => o.parent!.name), ['左足首', '右足首'], 'joined by glbVrm (followLegs)')
  const r = legRig(vrm)
  assert.ok(r)
  const { move, turn } = walk(vrm, r, 1, d)
  assert.ok(move < 1e-5 && turn < 1e-5, `the skinned ankles moved ${move}, turned ${turn}`)
  const off = await mmd((scene, skin) => dBones(scene, skin, 0.1))
  assert.ok(!legRig(off), 'D bones elsewhere are not joined: the skin would stay behind')
})

test('incomplete legs, or a head that does not hang on the hips, keep the figure moving as a whole', async () => {
  const vrm = await mmd()
  assert.ok(legRig(vrm))
  for (const gone of ['hips', 'leftLowerLeg', 'rightFoot'])
    assert.ok(!legRig({ ...vrm, humanoid: { getRawBoneNode: (n: string) => (n === gone ? null : vrm.humanoid.getRawBoneNode(n as 'hips')), getNormalizedBoneNode: (n: string) => (n === gone ? null : vrm.humanoid.getNormalizedBoneNode(n as 'hips')) }, scene: vrm.scene } as never), gone)
  vrm.scene.attach(vrm.humanoid.getRawBoneNode('head')!)
  assert.ok(!legRig(vrm))
})
