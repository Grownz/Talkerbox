import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { TEXTURE_KEY, fbxToGlb, placement, shortMorphNames, skeletonSize, weldSkinWeights } from '../src/lib/fbxConvert.ts'
import { autoMap } from '../src/lib/look3d.ts'
import { ARM_DOWN, armRestDown } from '../src/lib/pose3d.ts'
import { glbVrm } from '../src/lib/vrmPuppet.ts'

// GLTFExporter writes binary glTF through FileReader, which the WebView has and node does not.
;(globalThis as { FileReader?: unknown }).FileReader ??= class {
  result: ArrayBuffer | null = null
  onloadend: (() => void) | null = null
  readAsArrayBuffer(blob: Blob) {
    void blob.arrayBuffer().then((r) => {
      this.result = r
      this.onloadend?.()
    })
  }
}

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)
/** A fixture written by the Rust test fbx::tests::ts_fixtures_are_current (which also checks it is current). */
const fixture = (name: string) => {
  const b = readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
}
const json = (glb: ArrayBuffer) => JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, new DataView(glb).getUint32(12, true))))
const load = async (glb: ArrayBuffer) => {
  const gltf = await new GLTFLoader().parseAsync(glb, '')
  const { vrm, missing } = glbVrm(gltf)
  vrm.scene.updateMatrixWorld(true)
  const at = (b: Parameters<typeof vrm.humanoid.getRawBoneNode>[0]) => vrm.humanoid.getRawBoneNode(b)!.getWorldPosition(new THREE.Vector3())
  return { gltf, vrm, missing, at }
}

test('vertices at the same spot share their averaged skin weights, far ones keep theirs', () => {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 0, 0, 5, 0, 0], 3))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0], 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4))
  weldSkinWeights(g, 0.01)
  const w = (v: number) => Object.fromEntries([0, 1, 2, 3].map((c) => [g.getAttribute('skinIndex').getComponent(v, c), g.getAttribute('skinWeight').getComponent(v, c)]).filter(([, x]) => x > 0))
  for (const v of [0, 1]) {
    near(w(v)[0], 0.5)
    near(w(v)[1], 0.5)
  }
  near(w(2)[2], 1)
})

test('morph names lose a blend shape node prefix unless that makes two the same', () => {
  assert.deepEqual(shortMorphNames(['jawOpen', 'blendShape1.eyesClosed', 'a.b.mouthSmile', 'x.']), ['jawOpen', 'eyesClosed', 'mouthSmile', 'x.'])
  assert.deepEqual(shortMorphNames(['head.smile', 'teeth.smile', 'blink']), ['head.smile', 'teeth.smile', 'blink'])
  assert.deepEqual(shortMorphNames(['jawOpen', 'bs.jawOpen']), ['jawOpen', 'bs.jawOpen'])
})

test('a figure in centimetres, lying or facing away, is scaled and turned by quarter turns only', () => {
  const figure = (up: THREE.Vector3, left: THREE.Vector3) => {
    const root = new THREE.Group()
    for (const [name, p] of [['Hips', new THREE.Vector3()], ['Head', up.clone().multiplyScalar(60)], ['LeftArm', left.clone().multiplyScalar(15).addScaledVector(up, 45)], ['RightArm', left.clone().multiplyScalar(-15).addScaledVector(up, 45)]] as const) {
      const b = new THREE.Bone()
      b.name = name
      b.position.copy(p)
      root.add(b)
    }
    return root
  }
  const check = (up: THREE.Vector3, left: THREE.Vector3) => {
    const { scale, turn } = placement(figure(up, left), 1)
    near(scale, 0.01)
    const [u, l] = [up.clone().applyQuaternion(turn), left.clone().applyQuaternion(turn)]
    near(u.y, 1)
    near(l.x, 1)
  }
  check(new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0))
  check(new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)) // z up
  check(new THREE.Vector3(0, 1, 0), new THREE.Vector3(-1, 0, 0)) // facing -z
  check(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1)) // upside down, facing +x
  // A slight lean is kept: the nearest axis is still +y.
  const lean = new THREE.Vector3(0.2, 1, 0).normalize()
  assert.equal(placement(figure(lean, new THREE.Vector3(1, 0, 0)), 100).turn.angleTo(new THREE.Quaternion()), 0)
  assert.equal(placement(figure(lean, new THREE.Vector3(1, 0, 0)), 100).scale, 1)
})

test('the FBX test figure converts to a skinned glTF that binds, faces the camera and stands in metres', async () => {
  const glb = await fbxToGlb(fixture('fbx-figure.fbx'))
  // Read by src-tauri fbx.rs tests (finish with textures, import checks, fuzzing). Rewrite with TALKERBOX_WRITE_FIXTURES=1.
  const path = new URL('./fixtures/fbx-figure.glb', import.meta.url)
  if (process.env.TALKERBOX_WRITE_FIXTURES) writeFileSync(path, new Uint8Array(glb))
  assert.deepEqual(new Uint8Array(readFileSync(path)), new Uint8Array(glb), 'tests/fixtures/fbx-figure.glb is outdated')
  const g = json(glb)
  // One skin of all 22 bones, the original names; no lights or cameras (the file's ambient colour made one).
  assert.equal(g.skins.length, 1)
  assert.equal(g.skins[0].joints.length, 22)
  assert.ok(g.nodes.some((n: { name?: string }) => n.name === 'mixamorig:LeftForeArm'))
  assert.equal(g.extensionsUsed?.includes('KHR_lights_punctual') ?? false, false)
  assert.equal(g.animations, undefined)
  // Materials name the FBX ids of their textures (ids above 2^32 survive as numbers); no images are embedded here.
  const mats = Object.fromEntries(g.materials.map((m: { name: string; extras?: Record<string, unknown> }) => [m.name, m.extras?.[TEXTURE_KEY]]))
  const id = (k: number) => 2_000_000_000_000 + k
  assert.deepEqual(mats, { Body: { base: id(20) }, Arms: { base: id(22), normal: id(21) }, Legs: { base: id(23) }, Eyes: { base: id(24) } })
  assert.equal(g.images, undefined)
  assert.ok(g.materials.every((m: { emissiveFactor?: number[] }) => !m.emissiveFactor || m.emissiveFactor.every((c) => c === 0)))
  // Vertices shared by the quads' corners are merged: 14 boxes of 6 faces with 4 corners each (normals differ per face).
  assert.equal(g.accessors[g.meshes[0].primitives[0].attributes.POSITION].count, 14 * 24)
  // Texture coordinates in glTF's convention (v down the image; Rust embeds the images unflipped): the fixture's
  // v = y / 180 cm, so the top of the head (y 180) is at the top of the image (v 0), the soles at the bottom (v 1).
  const { gltf, vrm, missing, at } = await load(glb)
  let body: THREE.SkinnedMesh | undefined
  gltf.scene.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh && (body ??= o as THREE.SkinnedMesh)))
  const [pos, uv] = [body!.geometry.attributes.position, body!.geometry.attributes.uv]
  const top = [...Array(pos.count).keys()].reduce((a, i) => (pos.getY(i) > pos.getY(a) ? i : a), 0)
  const low = [...Array(pos.count).keys()].reduce((a, i) => (pos.getY(i) < pos.getY(a) ? i : a), 0)
  near(uv.getY(top), 0)
  near(uv.getY(low), 1)

  assert.deepEqual(missing, [])
  assert.equal(vrm.humanoid.getRawBoneNode('hips')!.name, 'mixamorigHips')
  // The blend shapes are expressions; autoMap finds jawOpen, eyesClosed (its Maya prefix dropped) and mouthSmile.
  const auto = autoMap(Object.keys(vrm.expressionManager!.expressionMap))
  assert.deepEqual([auto.aa, auto.blink, auto.happy], ['jawOpen', 'eyesClosed', 'mouthSmile'])
  // Centimetres became metres; the left arm is at +x and the toes point to +z (the camera).
  near(at('head').y, 1.6)
  near(at('hips').y, 1.0)
  assert.ok(at('leftUpperArm').x > 0.1 && at('rightUpperArm').x < -0.1)
  const toe = gltf.scene.getObjectByName('mixamorigLeftToeBase')!.getWorldPosition(new THREE.Vector3())
  assert.ok(toe.z > 0.1, `toes at z ${toe.z}`)
  // The arms' pre-rotation was applied: the forearm sits 25 cm along the arm, not below it; the T-pose is measured.
  const [a, b] = [at('leftUpperArm'), at('leftLowerArm')]
  near(b.x - a.x, 0.25)
  near(b.y - a.y, 0)
  near(armRestDown(b.x - a.x, b.y - a.y, -1), ARM_DOWN)
  // Skinned vertices stay where the file put them (the bind pose matches the rest pose): the figure is 1.8 m tall.
  const box = new THREE.Box3().setFromObject(vrm.scene, true)
  near(box.max.y, 1.8, 1e-4)
  near(box.min.y, 0, 1e-4)
})

test('a z-up FBX 7.5 file facing away is stood up and turned to the camera', async () => {
  const { gltf, at, missing } = await load(await fbxToGlb(fixture('fbx-figure-zup.fbx')))
  assert.deepEqual(missing, [])
  near(at('head').y, 1.6)
  assert.ok(at('leftUpperArm').x > 0.1 && at('rightUpperArm').x < -0.1)
  near(at('leftLowerArm').x - at('leftUpperArm').x, 0.25)
  assert.ok(gltf.scene.getObjectByName('mixamorigLeftToeBase')!.getWorldPosition(new THREE.Vector3()).z > 0.1)
  const box = new THREE.Box3().setFromObject(gltf.scene, true)
  near(box.max.y - box.min.y, 1.8, 1e-4)
})

test('files FBXLoader cannot read are refused with its error', async () => {
  await assert.rejects(fbxToGlb(new TextEncoder().encode('not an fbx file').buffer as ArrayBuffer))
})

test('a figure whose bones have no meaningful names is bound by its shape; the editor choice overrides a bone', async () => {
  // The converted test figure with every node renamed bone_N (the JSON chunk rebuilt, the binary chunk kept).
  const glb = fixture('fbx-figure.glb')
  const g = json(glb)
  g.nodes.forEach((n: { name?: string }, i: number) => (n.name = `bone_${i}`))
  const jl = new DataView(glb).getUint32(12, true)
  const bin = new Uint8Array(glb, 20 + jl)
  let text = new TextEncoder().encode(JSON.stringify(g))
  text = Uint8Array.from({ length: Math.ceil(text.length / 4) * 4 }, (_, i) => text[i] ?? 0x20)
  const out = new Uint8Array(20 + text.length + bin.length)
  const dv = new DataView(out.buffer)
  out.set(new TextEncoder().encode('glTF'))
  dv.setUint32(4, 2, true)
  dv.setUint32(8, out.length, true)
  dv.setUint32(12, text.length, true)
  out.set(new TextEncoder().encode('JSON'), 16)
  out.set(text, 20)
  out.set(bin, 20 + text.length)
  const load = async (bones = {}) => glbVrm(await new GLTFLoader().parseAsync(out.buffer, ''), bones)
  const name = (v: Awaited<ReturnType<typeof load>>['vrm'], b: Parameters<typeof v.humanoid.getRawBoneNode>[0]) => v.humanoid.getRawBoneNode(b)?.name
  const { vrm, missing, skeleton } = await load()
  assert.deepEqual(missing, [])
  // Joints in hierarchy order as the fixture writes them: hips first, LeftArm is joint 7, LeftForeArm 8, Head 5.
  const node = (i: number) => skeleton.joints[i].key
  assert.equal(name(vrm, 'leftUpperArm'), node(7))
  assert.equal(name(vrm, 'leftLowerArm'), node(8))
  assert.equal(name(vrm, 'head'), node(5))
  assert.ok((skeleton.guessed.head ?? 0) > 0.5, 'found by shape, with a confidence')
  assert.equal(skeleton.auto.head, node(5))
  assert.match(skeleton.joints[8].label, /^bone_\d+ \(child of bone_\d+\)$/)
  // The user's choice: the neck joint as the head; the old head joint is then no bone; unknown joints are ignored.
  const o = await load({ head: node(4), leftHand: 'gone' })
  assert.equal(name(o.vrm, 'head'), node(4))
  assert.equal(name(o.vrm, 'neck'), undefined)
  assert.equal(name(o.vrm, 'leftHand'), node(9))
})

test('a dense mesh within one weld radius is done in bounded time, and copies at one place still get equal weights', () => {
  const n = 40_000
  const g = new THREE.BufferGeometry()
  // Every place twice, with different bones, all within a tenth of the radius.
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => Math.floor(i / 6) * 1e-6), 3))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 8 === 4 ? 1 : 0)), 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 ? 0 : 1)), 4))
  const t = performance.now()
  weldSkinWeights(g, 0.5)
  assert.ok(performance.now() - t < 10_000, `${performance.now() - t} ms`)
  const [idx, wgt] = [g.getAttribute('skinIndex').array, g.getAttribute('skinWeight').array]
  for (let v = 0; v < n; v += 2) {
    assert.deepEqual([...idx.slice(v * 4, v * 4 + 4)], [...idx.slice(v * 4 + 4, v * 4 + 8)])
    near(wgt[v * 4], 0.5)
    near(wgt[v * 4 + 1], 0.5)
  }
})

test('the weld radius goes by the skeleton: its size is that of the bones, whatever the meshes', () => {
  const root = new THREE.Group()
  const [hips, head] = [new THREE.Bone(), new THREE.Bone()]
  head.position.set(0, 0.8, 0)
  root.add(hips.add(head), new THREE.Mesh(new THREE.BoxGeometry(500, 1, 1)))
  assert.equal(skeletonSize(new THREE.Group()), 0)
  near(skeletonSize(root), 0.8)
})
