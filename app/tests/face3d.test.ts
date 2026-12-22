import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { EYE_WIDTH, MAX_SHIFT, faceDeltas, faceFrame, lidLines, lipPos, mouthInterior, solve3 } from '../src/lib/face3d.ts'
import { FACE_PREFIX, FACE_TARGETS, type Face, type Vec3 } from '../src/lib/look3d.ts'
import { addFaceMorphs, showParts, withoutMorphs } from '../src/lib/vrmPuppet.ts'

// A synthetic face in head-bone space (metres): eyes 64 mm apart, the mouth 70 mm lower, facing +z.
const FACE: Face = { eyeL: [0.032, 0.07, 0.09], eyeR: [-0.032, 0.07, 0.09], mouth: [0, 0, 0.095] }
const D = 0.064
const E = EYE_WIDTH * D
const at = (d: Float32Array | null, t: string): Vec3 => {
  const i = FACE_TARGETS.indexOf(t as never)
  return d ? [d[i * 3], d[i * 3 + 1], d[i * 3 + 2]] : [0, 0, 0]
}

test('face frame: axes from the eyes and the mouth; sides swapped by the facing; degenerate faces give none', () => {
  const f = faceFrame(FACE, [0, 0, 1])!
  assert.deepEqual(f.ax.map((v) => Math.round(v * 1e9) / 1e9), [1, 0, 0])
  // Up is orthogonal to the eye line (the mouth lies a little in front of the eyes, so it leans back slightly).
  assert.ok(f.ay[1] > 0.99 && Math.abs(f.ay[0]) < 1e-9)
  assert.ok(f.az[2] > 0.99 && Math.abs(f.az[0]) < 1e-9)
  // Eyes given for the wrong sides: the facing turns the frame back out of the face.
  const swapped = faceFrame({ ...FACE, eyeL: FACE.eyeR, eyeR: FACE.eyeL }, [0, 0, 1])!
  assert.ok(swapped.az[2] > 0.99)
  assert.equal(faceFrame({ eyeL: FACE.eyeL, eyeR: FACE.eyeR }), null, 'the mouth is needed')
  assert.equal(faceFrame({ ...FACE, eyeR: FACE.eyeL }), null, 'eyes on one spot')
  assert.equal(faceFrame({ ...FACE, mouth: [0.1, 0.07, 0.09] }), null, 'mouth on the eye line')
  assert.equal(faceFrame({ ...FACE, mouth: [NaN, 0, 0] }), null)
})

test('face deltas: lids close, the jaw drops, moods move brows and mouth corners; the rest of the head keeps still', () => {
  const f = faceFrame(FACE, [0, 0, 1])!
  // Back of the head, an ear, far below: nothing.
  assert.equal(faceDeltas(f, [0, 0.07, -0.05]), null)
  assert.equal(faceDeltas(f, [0.075, 0.06, 0]), null)
  assert.equal(faceDeltas(f, [0, -0.2, 0.09]), null)
  // Just above the left eye: down to the lid line (just below the eye's middle) on a blink.
  const lid = faceDeltas(f, [0.032, 0.07 + 0.2 * E, 0.09])
  assert.ok(Math.abs(at(lid, 'blink')[1] + 0.26 * E) < 0.02 * E, `lid ${at(lid, 'blink')}`)
  // Below the mouth (chin) the jaw opens down; aa opens more than ou.
  const chin = faceDeltas(f, [0, -0.012, 0.093])
  assert.ok(at(chin, 'aa')[1] < -0.002)
  assert.ok(at(chin, 'aa')[1] < at(chin, 'ou')[1])
  // Mouth corner: up for joy, down for sadness.
  const corner = faceDeltas(f, [0.024, 0, 0.094])
  assert.ok(at(corner, 'happy')[1] > 0 && at(corner, 'sad')[1] < 0)
  // Brow above the eye: up for surprise, down for anger.
  const brow = faceDeltas(f, [0.032, 0.07 + 0.55 * E, 0.09])
  assert.ok(at(brow, 'surprised')[1] > 0 && at(brow, 'angry')[1] < 0)
  // Nothing moves more than MAX_SHIFT eye distances, every number is finite.
  for (let x = -0.08; x <= 0.08; x += 0.004)
    for (let y = -0.06; y <= 0.14; y += 0.004) {
      const d = faceDeltas(f, [x, y, 0.09])
      if (!d) continue
      assert.ok(d.every(Number.isFinite))
      for (const t of FACE_TARGETS) assert.ok(Math.hypot(...at(d, t)) <= MAX_SHIFT * D + 1e-9)
    }
})

test('solve3 inverts a 3x3 matrix given by columns, and refuses a singular one', () => {
  const m = new THREE.Matrix4().makeRotationY(0.7).scale(new THREE.Vector3(2, 3, 0.5))
  const e = m.elements
  const j = [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]
  const x = solve3(j, new THREE.Vector3(1, 2, 3).applyMatrix4(m).toArray() as Vec3)!
  x.forEach((v, i) => assert.ok(Math.abs(v - [1, 2, 3][i]) < 1e-9))
  assert.equal(solve3([1, 0, 0, 2, 0, 0, 0, 0, 1], [1, 1, 1]), null)
})

/** A grid of vertices over the face plus one at the back of the head, in head space mapped by `toWorld`. */
function headGeometry(toWorld: THREE.Matrix4) {
  const pts: number[] = []
  for (let x = -0.06; x <= 0.06; x += 0.006) for (let y = -0.04; y <= 0.12; y += 0.006) pts.push(x, y, 0.09)
  pts.push(0, 0.07, -0.05)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  geo.applyMatrix4(toWorld)
  return geo
}

test('generated morphs of a skinned head move each vertex by the face delta in head space', () => {
  const root = new THREE.Bone()
  const head = new THREE.Bone()
  root.add(head)
  head.position.set(0, 1.5, 0)
  head.rotation.set(0.2, 0.5, 0)
  head.scale.setScalar(1.3)
  const scene = new THREE.Group()
  scene.add(root)
  scene.updateMatrixWorld(true)
  const geo = headGeometry(head.matrixWorld)
  const n = geo.attributes.position.count
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Array(n * 4).fill(0).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4))
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
  scene.add(mesh)
  mesh.bind(new THREE.Skeleton([root, head]))
  // A pose other than the bind pose: the deltas must still be right in head space.
  head.rotation.set(-0.3, 0.1, 0.4)
  scene.updateMatrixWorld(true)
  const added = addFaceMorphs(scene, head, FACE)
  assert.deepEqual([...added.keys()], FACE_TARGETS.map((t) => FACE_PREFIX + t))
  assert.equal(mesh.morphTargetInfluences!.length, FACE_TARGETS.length)
  assert.equal(mesh.morphTargetDictionary![FACE_PREFIX + 'aa'], 0)
  const toHead = head.matrixWorld.clone().invert().multiply(mesh.matrixWorld)
  const f = faceFrame(FACE, new THREE.Vector3(0, 0, 1).transformDirection(head.matrixWorld.clone().invert()).toArray() as Vec3)!
  const morph = geo.morphAttributes.position[FACE_TARGETS.indexOf('aa')]
  let moved = 0
  for (let i = 0; i < n; i++) {
    const p = mesh.applyBoneTransform(i, new THREE.Vector3().fromBufferAttribute(geo.attributes.position, i)).applyMatrix4(toHead)
    // At the lip line a vertex moves with the lip whose triangles use it (splitLips), not by its own position.
    if (lipPos(f, p.toArray() as Vec3)) continue
    const want = at(faceDeltas(f, p.toArray() as Vec3), 'aa')
    const q = new THREE.Vector3().fromBufferAttribute(geo.attributes.position, i).add(new THREE.Vector3().fromBufferAttribute(morph, i))
    const got = mesh.applyBoneTransform(i, q).applyMatrix4(toHead).sub(p)
    got.toArray().forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-5, `vertex ${i}: ${got.toArray()} vs ${want}`))
    if (want.some((v) => v)) moved++
  }
  assert.ok(moved > 10, 'the face moves')
  assert.deepEqual(new THREE.Vector3().fromBufferAttribute(morph, n - 1).toArray(), [0, 0, 0], 'the back of the head keeps still')
})

test('generated morphs are appended after a mesh\'s own; no landmarks or no face vertices add nothing', () => {
  const head = new THREE.Object3D()
  const geo = headGeometry(new THREE.Matrix4())
  geo.morphAttributes.position = [new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3)]
  geo.morphTargetsRelative = true
  const mesh = new THREE.Mesh(geo)
  mesh.morphTargetInfluences = [0.5]
  mesh.morphTargetDictionary = { own: 0 }
  head.add(mesh)
  assert.equal(addFaceMorphs(head, head, { eyeL: FACE.eyeL }).size, 0)
  addFaceMorphs(head, head, FACE)
  assert.equal(geo.morphAttributes.position.length, 1 + FACE_TARGETS.length)
  assert.deepEqual(mesh.morphTargetInfluences.slice(0, 2), [0.5, 0])
  assert.equal(mesh.morphTargetDictionary.own, 0)
  assert.equal(mesh.morphTargetDictionary[FACE_PREFIX + 'blink'], 1 + FACE_TARGETS.indexOf('blink'))
  const far = new THREE.Mesh(headGeometry(new THREE.Matrix4().makeTranslation(0, -1, 0)))
  head.add(far)
  addFaceMorphs(far, head, FACE)
  assert.equal(far.geometry.morphAttributes.position, undefined, 'a mesh away from the face gets no morph targets')
})

// The same face with lips (outer edges of the upper and lower lip) instead of a mouth centre.
const LIPS: Face = { eyeL: FACE.eyeL, eyeR: FACE.eyeR, lipU: [0, 0.008, 0.095], lipL: [0, -0.012, 0.095] }

test('blink closes the eye completely: the lids meet on a lid line just below the eye centre, brow and cheek stay', () => {
  for (const face of [FACE, { ...FACE, browL: [0.032, 0.07 + E, 0.09] as Vec3 }]) {
    const f = faceFrame(face, [0, 0, 1])!
    const gap = face.browL ? E : 0.75 * E
    // The lid line in the middle of the eye: LID_SAG (0.06) eye widths below its centre.
    const line = -0.06 * E
    // On the upper lid edge, well above a tall eye: down onto the lid line at weight 1 (the frame leans back slightly).
    for (const h of [0.2 * E, 0.4 * gap]) {
      const lid = at(faceDeltas(f, [0.032, 0.07 + h, 0.09]), 'blink')
      assert.ok(Math.abs(h + lid[1] - line) <= 0.01 * E, `lid ${h / E} E above ends at ${(h + lid[1]) / E} E`)
      assert.equal(lid[0], 0, 'purely vertical: the painted eye is not smeared sideways')
    }
    // The lower lid comes up to meet it.
    const low = at(faceDeltas(f, [0.032, 0.07 - 0.25 * gap, 0.09]), 'blink')
    assert.ok(Math.abs(-0.25 * gap + low[1] - line) < 0.01 * E)
    // The brow itself does not move with the blink.
    assert.equal(at(faceDeltas(f, [0.032, 0.07 + gap, 0.09]), 'blink')[1], 0)
  }
  // The drawn lid: no area while open, a dark arc of LID_LINE (0.1) eye widths on a full blink, in front of the eye.
  const f = faceFrame(FACE, [0, 0, 1])!
  const l = lidLines(f)
  const b = l.deltas[FACE_TARGETS.indexOf('blink')]
  const cols = l.position.length / 12
  const mid = (cols - 1) / 2
  assert.deepEqual([...l.position.subarray(mid * 3, mid * 3 + 3)], [...l.position.subarray((cols + mid) * 3, (cols + mid) * 3 + 3)])
  assert.ok(Math.abs(b[mid * 3 + 1] - b[(cols + mid) * 3 + 1] - 0.1 * E) < 0.002 * E, `${b[mid * 3 + 1] - b[(cols + mid) * 3 + 1]}`)
  assert.ok(l.position[mid * 3 + 2] > 0.09, 'in front of the closed lid')
  assert.equal(l.index.length, 2 * (cols - 1) * 6, 'only each eye\'s own rows')
  assert.ok(l.deltas[FACE_TARGETS.indexOf('aa')].every((v) => v === 0))
})

test('lips: the open mouth parts them along the lip line; old faces with only a mouth centre still work', () => {
  assert.ok(faceFrame(FACE), 'eyes and mouth centre (stored before the lips existed)')
  assert.equal(faceFrame({ eyeL: FACE.eyeL, eyeR: FACE.eyeR, lipU: LIPS.lipU }), null, 'one lip is not enough')
  const f = faceFrame(LIPS, [0, 0, 1])!
  // Where the lips meet (0.45 of the way down): on the line; the same point opens up as upper lip, down as lower lip.
  const seam: Vec3 = [0, 0.008 - 0.45 * 0.02, 0.095]
  assert.ok(Math.abs(lipPos(f, seam)!.off) < 1e-6)
  assert.ok(lipPos(f, [0, 0.008, 0.095])!.off < 0, 'the upper lip edge lies above the line')
  assert.equal(lipPos(f, [0.06, seam[1], 0.095]), null, 'well beyond the corners')
  const up = at(faceDeltas(f, seam, 0), 'aa')
  const down = at(faceDeltas(f, seam, 1), 'aa')
  assert.ok(up[1] > 0 && down[1] < 0 && up[1] - down[1] > 0.005, `gap ${up[1] - down[1]}`)
  // The interior: behind the surface, closed at the rounded corners, opening with the lips, deepest in the middle.
  const m = mouthInterior(f)
  const cols = m.position.length / 21
  const aa = m.deltas[FACE_TARGETS.indexOf('aa')]
  const mid = (cols - 1) / 2
  const pt = (r: number, c: number) => [...m.position.subarray((r * cols + c) * 3, (r * cols + c) * 3 + 3)]
  for (let k = 2; k < m.position.length; k += 3) assert.ok(m.position[k] < 0.095)
  for (let r = 1; r < 7; r++) assert.deepEqual(pt(r, 0).slice(0, 2), pt(0, 0).slice(0, 2), 'the corner narrows to a point')
  assert.ok(pt(3, mid)[2] < pt(0, mid)[2] - 0.005, 'deeper in the middle')
  assert.ok(aa[mid * 3 + 1] - aa[(6 * cols + mid) * 3 + 1] > 0.005)
  assert.ok(m.deltas[FACE_TARGETS.indexOf('blink')].every((v) => v === 0))
})

/** A dense flat grid over the mouth (x, y in metres, z 0.095); `dy` shifts its rows against the lip line. */
function mouthGrid(seamY: number, dy: number) {
  const xs = Array.from({ length: 81 }, (_, i) => -0.04 + i * 0.001)
  const ys = Array.from({ length: 41 }, (_, i) => seamY + dy + 0.02 - i * 0.001)
  const geo = new THREE.BufferGeometry()
  const pts = ys.flatMap((y) => xs.flatMap((x) => [x, y, 0.095]))
  const index: number[] = []
  for (let r = 0; r + 1 < ys.length; r++)
    for (let c = 0; c + 1 < xs.length; c++) {
      const a = r * xs.length + c
      // Alternating diagonals, as real meshes have.
      if ((r + c) % 2) index.push(a, a + xs.length, a + 1, a + 1, a + xs.length, a + xs.length + 1)
      else index.push(a, a + xs.length, a + xs.length + 1, a, a + xs.length + 1, a + 1)
    }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(pts.map((_, i) => i % 3), 3))
  geo.setIndex(index)
  return geo
}

test('the mouth is cut along the whole lip line, corner to corner: no vertex joins the lips, and they part everywhere', () => {
  // Mouth corners 4 mm higher than the middle: a curved lip line.
  const face: Face = { ...LIPS, mouthL: [0.025, 0.003, 0.09], mouthR: [-0.025, 0.003, 0.09] }
  const f = faceFrame(face, [0, 0, 1])!
  const seamY = 0.008 - 0.45 * 0.02
  // A row exactly on the line in the middle, and rows half a millimetre off it.
  for (const dy of [0, 0.0005]) {
    const geo = mouthGrid(seamY, dy)
    const n = geo.attributes.position.count
    const head = new THREE.Object3D()
    head.add(new THREE.Mesh(geo))
    const added = addFaceMorphs(head, head, face)
    assert.ok(geo.attributes.position.count > n + 30, 'vertices were split')
    assert.equal(geo.attributes.uv.count, geo.attributes.position.count, 'every attribute is copied')
    const p = (i: number): Vec3 => [geo.attributes.position.getX(i), geo.attributes.position.getY(i), geo.attributes.position.getZ(i)]
    const ix = geo.index!.array
    const aa = geo.morphAttributes.position[FACE_TARGETS.indexOf('aa')]
    const kind = new Map<number, number>()
    for (let k = 0; k < ix.length; k += 3) {
      const tri = [ix[k], ix[k + 1], ix[k + 2]]
      const c = [0, 1, 2].map((d) => (p(tri[0])[d] + p(tri[1])[d] + p(tri[2])[d]) / 3) as Vec3
      const l = lipPos(f, c)
      if (!l) continue
      const lower = l.off > 0 ? 1 : 0
      for (const i of tri) {
        const v = lipPos(f, p(i))
        if (!v || Math.abs(v.along) >= v.half) continue
        // Inside the corners no vertex is used by both lips...
        assert.notEqual(kind.get(i), 1 - lower, `vertex ${i} joins the lips at ${p(i)}`)
        kind.set(i, lower)
        // ...and at full aa each moves with its own lip, so no triangle bridges the opening.
        if (Math.abs(v.off) < 0.002 && Math.abs(v.along) < 0.8 * v.half) assert.ok(lower ? aa.getY(i) < 0 : aa.getY(i) > 0, `vertex ${i} ${p(i)} lower ${lower} moves ${aa.getY(i)}`)
      }
    }
    assert.ok([...kind.values()].includes(0) && [...kind.values()].includes(1))
    // The interior is a child of the head driven by the same expressions, so are the lid lines.
    for (const name of ['mouth', 'lids']) {
      const m = head.children.find((c) => c.name === FACE_PREFIX + name) as THREE.Mesh
      assert.ok(m && added.get(`${FACE_PREFIX}aa`)!.includes(m), name)
    }
  }
})

test('the lip cut keeps normalized integer attributes (skin weights, vertex colours) as they are', () => {
  const geo = mouthGrid(0.008 - 0.45 * 0.02, 0)
  const n = geo.attributes.position.count
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Uint8Array(n * 4).map((_, i) => [128, 127, 0, 0][i % 4]), 4, true))
  geo.setAttribute('color', new THREE.BufferAttribute(new Uint16Array(n * 4).fill(40000), 4, true))
  const head = new THREE.Object3D()
  head.add(new THREE.Mesh(geo))
  addFaceMorphs(head, head, LIPS)
  const { skinWeight, color } = geo.attributes
  assert.ok(skinWeight.count > n, 'vertices were split')
  assert.ok(skinWeight.array instanceof Uint8Array && skinWeight.normalized)
  for (let i = 0; i < skinWeight.count; i++) assert.deepEqual([...skinWeight.array.slice(i * 4, i * 4 + 4)], [128, 127, 0, 0])
  assert.ok(color.array.every((v) => v === 40000))
})

test('the generated mouth and lids are hidden with the skin they belong to, not with other meshes at the face', () => {
  const head = new THREE.Object3D()
  const skin = new THREE.Mesh(mouthGrid(0.008 - 0.45 * 0.02, 0))
  // Something at the brow only: it moves with the face but has no lips.
  const hair = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.004, 8, 2).translate(0, 0.095, 0.09))
  head.add(skin, hair)
  assert.ok([...addFaceMorphs(head, head, LIPS).values()][0].includes(hair))
  const faceExtras = head.children.filter((c) => c.name.startsWith(FACE_PREFIX)) as THREE.Mesh[]
  assert.equal(faceExtras.length, 2)
  const part = (key: string, m: THREE.Mesh) => ({ key, label: key, off: false, meshes: [m], box: new THREE.Box3(), reach: { up: 0, down: 0 } })
  const v = { parts: [part('skin', skin), part('hair', hair)], faceExtras, box: new THREE.Box3(), reach: { up: 0, down: 0 } }
  const on = (hidden: string[]) => (showParts(v, hidden), faceExtras.map((m) => !!m.layers.mask))
  assert.deepEqual([on([]), on(['skin']), on(['hair'])], [[true, true], [false, false], [true, true]])
})

test('picking sees the face at rest and puts the morph weights back, also after an error', () => {
  const m = new THREE.Mesh()
  m.morphTargetInfluences = [0.4, 1]
  const own = m.morphTargetInfluences
  assert.deepEqual(withoutMorphs(m, () => [...own]), [0, 0])
  assert.deepEqual(own, [0.4, 1])
  assert.throws(() => withoutMorphs(m, () => { throw new Error('x') }))
  assert.deepEqual(own, [0.4, 1])
})
