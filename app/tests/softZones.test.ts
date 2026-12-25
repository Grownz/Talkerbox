import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import type { SwingZone, Vec3 } from '../src/lib/look3d.ts'
import { SoftZones, pairSides, softScale, softWeights } from '../src/lib/softZones.ts'
import { addZones, restSkin, withoutZoned, type SwingChain } from '../src/lib/vrmPuppet.ts'

const ZONES: SwingZone[] = [1, -1].map((s) => ({ kind: 'bust', root: [s * 0.075, 1.27, 0.1], tip: [s * 0.075, 1.2, 0.15], size: 5 }))

/** A leaning chest bone at 1.2 m of a 1.6 m figure with a sheet of skin in front, made `k` times as large; `back`: made facing -z and turned round, as VRM 0.x models are. */
function figure(zones = ZONES, k = 1, back = false) {
  const own = ([x, y, z]: Vec3): Vec3 => (back ? [-x * k, y * k, -z * k] : [x * k, y * k, z * k])
  const chest = new THREE.Bone()
  chest.position.set(0, 1.2 * k, 0)
  chest.rotation.set(0.3, 0.2, 0.1)
  const points: number[] = []
  const index: number[] = []
  const [w, h] = [33, 161]
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const [px, py] = [(x - 16) / 80, y / 100]
      const bump = Math.max(0, 1 - Math.hypot(Math.abs(px) - 0.075, py - 1.2) / 0.08)
      points.push(...own([px, py, 0.1 + 0.05 * bump * bump * (3 - 2 * bump)]))
      if (x + 1 < w && y + 1 < h) index.push(y * w + x, y * w + x + 1, y * w + x + w, y * w + x + w, y * w + x + 1, y * w + x + w + 1)
    }
  const count = points.length / 3
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4), 4))
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: count * 4 }, (_, i) => (i % 4 ? 0 : 1)), 4))
  geo.setIndex(index)
  const skin = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial())
  const scene = new THREE.Group()
  scene.rotation.y = back ? Math.PI : 0
  scene.add(chest, skin)
  scene.updateMatrixWorld(true)
  skin.bind(new THREE.Skeleton([chest]))
  const places = () => {
    scene.updateMatrixWorld(true)
    skin.skeleton.update()
    return Array.from({ length: count }, (_, i) => skin.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(skin.matrixWorld).sub(scene.position))
  }
  const before = places()
  const anchor = { bone: chest, inv: chest.matrixWorld.clone().invert().multiply(scene.matrixWorld) }
  const scaled = zones.map((z) => ({ ...z, root: own(z.root), tip: own(z.tip) }))
  const chains = addZones(scene, scaled, { hair: null, ear: null, tail: null, bust: anchor }, restSkin(scene))
  const soft = new SoftZones(chains.map((c) => ({ mass: c.links[0][0], tip: c.links[0][1], scale: c.soft! })), 1.6 * k)
  /** Runs `seconds` at `fps`; `way(t)` moves the figure. Returns the farthest any skin got from its place. */
  const run = (seconds: number, fps = 60, way: (t: number) => Vec3 = () => [0, 0, 0]) => {
    let far = 0
    for (let i = 1; i <= Math.round(seconds * fps); i++) {
      scene.position.set(...way(i / fps)).multiplyScalar(k)
      scene.updateMatrixWorld(true)
      soft.update(1 / fps)
      far = Math.max(far, moved())
    }
    return far / k
  }
  const moved = () => Math.max(...places().map((p, i) => p.distanceTo(before[i])))
  return { scene, chest, soft, chains, skin, before, places, moved, run }
}
const sway = (t: number): Vec3 => [0.03 * Math.sin(10 * t), 0.01 * Math.sin(20 * t), 0]

test('zones on both sides pair up by their mirror image, others swing alone', () => {
  assert.deepEqual(pairSides([]), [])
  assert.deepEqual(pairSides([0.07]), [[0]])
  assert.deepEqual(pairSides([0.07, -0.07]), [[0, 1]])
  assert.deepEqual(pairSides([0.07, 0.08]), [[0], [1]], 'two zones on one side')
  assert.deepEqual(pairSides([0.07, -0.12, -0.075, 0]), [[0, 2], [1], [3]])
})

test('small zones move less, large ones not more; the tip takes the skin around the end', () => {
  const z = ZONES[0]
  assert.equal(softScale(z, 1.6), 1)
  assert.equal(softScale({ ...z, size: 2.5 }, 0.8), 0.25)
  assert.equal(softScale({ ...z, size: 20 }, 3.2), 2)
  assert.deepEqual([softWeights(0.03, 1), softWeights(0.05, 1)], [[[0, 0], [1, 1]], [[0, 1], [1, 0]]])
})

test('the skin stays as it is at rest, swings when the figure moves and comes to rest again', () => {
  for (const back of [false, true]) {
    const f = figure(ZONES, 1, back)
    assert.equal(f.soft.size, 1)
    assert.ok(f.moved() < 1e-5)
    const mass = f.chains[0].links[0][0].getWorldPosition(new THREE.Vector3())
    assert.ok(mass.distanceTo(new THREE.Vector3(0.075, 1.2, 0.08)) < 1e-6, 'behind the tip')
    assert.ok(f.run(1) < 1e-5, 'a still figure keeps still')
    const far = f.run(2, 60, sway)
    assert.ok(far > 0.01 && far < 0.09, `${far}`)
    f.run(12)
    assert.ok(f.moved() < 5e-4)
  }
})

test('the swing goes by the size of the figure and hardly by the frame rate', () => {
  const far = figure().run(2, 60, sway)
  assert.ok(Math.abs(figure(ZONES, 0.01).run(2, 60, sway) - far) < 1e-3 * far + 1e-4)
  assert.ok(Math.abs(figure().run(2, 30, sway) - far) < 0.25 * far)
})

test('one zone swings, and next to it the other side stays', () => {
  const f = figure([ZONES[0]])
  assert.ok(f.run(1, 60, sway) > 0.01)
  f.places().forEach((p, i) => f.before[i].x < -0.02 && assert.ok(p.distanceTo(f.before[i]) < 1e-5))
})

test('pauses, jumps and frames without time do not push', () => {
  const f = figure()
  f.run(0.5)
  const go = (dt: number, x: number) => {
    f.scene.position.x = x
    f.scene.updateMatrixWorld(true)
    f.soft.update(dt)
    assert.ok(f.moved() < 1e-5, `${dt} ${x}`)
  }
  go(1 / 60, 2) // a jump
  go(1 / 60, 2)
  go(0.1, 2.05) // after a pause
  go(1 / 60, 2.05)
  go(0, 2.1) // held
  go(1 / 60, 2.1)
  go(1 / 60, 2.1)
  // A window drag that the planted feet stop counts as if the body had moved.
  f.soft.update(1 / 60, 0.02)
  f.soft.update(1 / 60, 0.02)
  assert.ok(f.moved() > 0.005)
})

test('even the hardest pushes hardly fold the skin', () => {
  const f = figure()
  const at = f.skin.geometry.index!.array
  const [a, b, n, m] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
  const normal = (p: THREE.Vector3[], t: number, out: THREE.Vector3) => out.crossVectors(a.subVectors(p[at[t + 1]], p[at[t]]), b.subVectors(p[at[t + 2]], p[at[t]]))
  let worst = 0
  for (let i = 0; i < 120; i++) {
    // The pushes of a window shaken hard, on both axes.
    const s = Math.floor(i / 10) % 2 ? 0.08 : -0.08
    f.scene.position.set(s, i % 40 < 20 ? s : 0, 0)
    f.scene.updateMatrixWorld(true)
    f.soft.update(1 / 60)
    const now = f.places()
    let folded = 0
    for (let t = 0; t < at.length; t += 3) if (!(normal(now, t, n).dot(normal(f.before, t, m)) > 0)) folded++
    worst = Math.max(worst, folded / (at.length / 3))
  }
  assert.ok(worst < 0.01, `${worst}`)
})

test('fine skin does not come through a coarse shirt close over it, which hangs on other bones', () => {
  const bones = ['chest', 'a', 'b', 'c'].map((name) => Object.assign(new THREE.Bone(), { name }))
  bones[0].position.set(0, 1.2, 0)
  bones[0].add(...bones.slice(1))
  const height = (x: number, y: number) => {
    const bump = Math.max(0, 1 - Math.hypot(Math.abs(x) - 0.075, y - 1.2) / 0.08)
    return 0.1 + 0.05 * bump * bump * (3 - 2 * bump)
  }
  /** A sheet over the bust with a vertex every `step` metres, `gap` in front of the skin. */
  const sheet = (step: number, gap: number, weights: number[]) => {
    const n = Math.round(0.4 / step) + 1
    const geo = new THREE.BufferGeometry()
    const points: number[] = []
    const index: number[] = []
    for (let r = 0; r < n; r++)
      for (let c = 0; c < n; c++) {
        const [x, y] = [c * step - 0.2, r * step + 1]
        points.push(x, y, height(x, y) + gap)
        const v = r * n + c
        if (r + 1 < n && c + 1 < n) index.push(v, v + 1, v + n, v + n, v + 1, v + n + 1)
      }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Array.from({ length: n * n * 4 }, (_, i) => i % 4), 4))
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * n * 4 }, (_, i) => weights[i % 4]), 4))
    geo.setIndex(index)
    return { mesh: new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial()), n }
  }
  const [skin, shirt] = [sheet(0.004, 0, [1, 0, 0, 0]), sheet(0.02, 0.006, [0.4, 0.3, 0.2, 0.1])]
  const scene = new THREE.Group()
  // A foot and a head: the figure is 1.6 m high.
  const ends = sheet(0.4, 0, [1, 0, 0, 0])
  ends.mesh.geometry.attributes.position.setY(0, 0).setY(3, 1.6)
  scene.add(bones[0], skin.mesh, shirt.mesh, ends.mesh)
  scene.updateMatrixWorld(true)
  const skeleton = new THREE.Skeleton(bones)
  for (const { mesh } of [skin, shirt, ends]) mesh.bind(skeleton)
  const anchor = { bone: bones[0], inv: bones[0].matrixWorld.clone().invert() }
  const chains = addZones(scene, ZONES, { hair: null, ear: null, tail: null, bust: anchor }, restSkin(scene))
  const soft = new SoftZones(chains.map((c) => ({ mass: c.links[0][0], tip: c.links[0][1], scale: c.soft! })), 1.6)
  const [p, q] = [new THREE.Vector3(), new THREE.Vector3()]
  const shirtNormal = new THREE.Vector3()
  /** How far each skin vertex is behind the shirt's triangle that is in front of it at rest. */
  const gaps = () => {
    scene.updateMatrixWorld(true)
    skeleton.update()
    const out: number[] = []
    for (let r = 0; r < skin.n; r++)
      for (let c = 0; c < skin.n; c++) {
        skin.mesh.getVertexPosition(r * skin.n + c, p)
        const [x, y] = [c / 5, r / 5]
        const [i, j] = [Math.min(shirt.n - 2, Math.floor(x)), Math.min(shirt.n - 2, Math.floor(y))]
        const [u, v] = [x - i, y - j]
        const at = j * shirt.n + i
        const corners = u + v <= 1 ? [at, at + 1, at + shirt.n] : [at + shirt.n + 1, at + 1, at + shirt.n]
        const [s, t, w] = corners.map((k) => shirt.mesh.getVertexPosition(k, new THREE.Vector3()))
        THREE.Triangle.getNormal(s, t, w, shirtNormal).multiplyScalar(u + v <= 1 ? 1 : -1)
        out.push(q.copy(s).sub(p).dot(shirtNormal))
      }
    return out
  }
  assert.ok(Math.min(...gaps()) > 0.001, `${Math.min(...gaps())} behind the shirt at rest`)
  let worst = Infinity
  for (let i = 0; i < 60; i++) {
    const s = Math.floor(i / 10) % 2 ? 0.01 : -0.01
    scene.position.set(s, i % 40 < 20 ? s : 0, 0)
    scene.updateMatrixWorld(true)
    soft.update(1 / 60)
    if (i % 5 === 4) worst = Math.min(worst, ...gaps())
  }
  assert.ok(worst > -0.0005, `${worst}`)
})

test("a zone takes over from the model's own bust bones on its side, and only there", () => {
  const f = figure([ZONES[0]])
  const own = (kind: SwingChain['kind'], x: number): SwingChain => {
    const bone = new THREE.Bone()
    bone.position.set(x, 1.2, 0.05)
    bone.updateMatrixWorld()
    return { kind, name: kind, links: [[bone, bone]] }
  }
  const found = [own('bust', 0.05), own('bust', -0.05), own('cloth', 0.05)]
  assert.deepEqual(withoutZoned(found, f.chains), found.slice(1))
  assert.deepEqual(withoutZoned(found, []), found)
})
