import { mmdDrawOrder } from '../src/lib/vrmPuppet.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { VRMSpringBoneJoint, VRMSpringBoneManager } from '@pixiv/three-vrm'
import {
  BodyShift,
  FOV,
  FrameBudget,
  MAX_SHIFT,
  MAX_SPRING_PCT,
  MIN_DAMPING_PCT,
  NUDGE,
  View3dError,
  addReach,
  centreOffset,
  frameCamera,
  isBareMetal,
  shadowFrustum,
  fullBody,
  isSoftwareRenderer,
  notice3d,
  paused,
  pixelRatio,
  scaleSpring,
  springSteps,
  DOCKED_FPS,
  FpsMeter,
} from '../src/lib/view3d.ts'
import { holdCenterChains, release } from '../src/lib/vrmPuppet.ts'

test('a tall view frames the whole figure, a square or wide one the head and chest', () => {
  assert.ok(fullBody(344, 432))
  assert.ok(!fullBody(400, 400))
  assert.ok(!fullBody(600, 300))
})

test('the camera fits the figure: full body by height or width, bust around the head', () => {
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  // 1.6 m tall, 0.5 m wide, in a tall view: the height decides.
  const tall = frameCamera(true, 0, 1.6, 0.5, 1.45, 0.6)
  assert.equal(tall.y, 0.8)
  assert.ok(Math.abs(tall.dist - (1.6 * 1.04) / 2 / tan) < 1e-9)
  // A figure reaching 0.2 m towards the camera stays that much farther away (and the bust is not affected).
  assert.ok(Math.abs(frameCamera(true, 0, 1.6, 0.5, 1.45, 0.6, 0.2).dist - tall.dist - 0.2) < 1e-9)
  assert.equal(frameCamera(false, 0, 1.6, 0.5, 1.45, 1, 0.2).dist, frameCamera(false, 0, 1.6, 0.5, 1.45, 1).dist)
  // A very narrow view: the width decides and the camera moves back.
  assert.ok(frameCamera(true, 0, 1.6, 0.5, 1.45, 0.1).dist > tall.dist)
  const bust = frameCamera(false, 0, 1.6, 0.5, 1.45, 1)
  assert.ok(Math.abs(bust.y - 1.33) < 1e-9)
  assert.ok(bust.dist < tall.dist, 'the bust is closer')
  assert.ok(Number.isFinite(frameCamera(true, 0, 1.6, 0.5, 1.45, 0).dist), 'an empty view does not break the maths')
})

test('pixel ratio is capped at 2, docked at 1.5', () => {
  assert.equal(pixelRatio(1, false), 1)
  assert.equal(pixelRatio(3, false), 2)
  assert.equal(pixelRatio(2, true), 1.5)
  assert.equal(pixelRatio(0, false), 1)
})

test('software WebGL renderers are recognised, hardware ones are not', () => {
  for (const s of [
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Microsoft, WARP Direct3D11)',
    'llvmpipe (LLVM 15.0.7, 256 bits)',
  ])
    assert.ok(isSoftwareRenderer(s), s)
  for (const s of [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 (0x00002786) Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (AMD, AMD Radeon(TM) Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)',
    'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)',
  ])
    assert.ok(!isSoftwareRenderer(s), s)
})

test('the frame budget holds 60 fps on a 144 Hz screen and does not skip frames at 60 Hz', () => {
  const count = (hz: number) => {
    const b = new FrameBudget(60)
    let n = 0
    for (let i = 0; i < hz * 10; i++) if (b.due((i * 1000) / hz)) n++
    return n / 10
  }
  assert.ok(Math.abs(count(144) - 60) <= 1, `144 Hz: ${count(144)}`)
  assert.equal(count(60), 60)
  assert.equal(count(30), 30, 'a slower display (or the docked 33 ms throttle) draws every frame')
  // After a long pause the budget does not burst.
  const b = new FrameBudget(60)
  b.due(0)
  b.due(5000)
  assert.ok(!b.due(5001))
})

test('drawing pauses when hidden, minimised or without room', () => {
  assert.ok(!paused(false, false, 300, 400))
  assert.ok(paused(true, false, 300, 400))
  assert.ok(paused(false, true, 300, 400))
  assert.ok(paused(false, false, 3, 400))
  assert.ok(paused(false, false, 300, 0))
})

test('the notice names why the demo figure is shown; unknown errors count as a failed load', () => {
  assert.match(notice3d(new View3dError('software', 'SwiftShader')), /hardware acceleration/)
  assert.match(notice3d(new View3dError('webgl')), /WebGL/)
  assert.match(notice3d(new Error('boom')), /could not be loaded/)
  assert.match(notice3d(null), /could not be loaded/)
  assert.match(new View3dError('load', 'bad glTF').message, /\(bad glTF\)$/)
})

test('release frees every geometry, material, texture and the WebGL context', () => {
  const disposed: string[] = []
  const track = <T extends THREE.EventDispatcher<{ dispose: object }>>(o: T, name: string) => {
    o.addEventListener('dispose', () => disposed.push(name))
    return o
  }
  const scene = new THREE.Scene()
  const map = track(new THREE.Texture(), 'map')
  scene.add(new THREE.Mesh(track(new THREE.BoxGeometry(), 'box'), track(new THREE.MeshBasicMaterial({ map }), 'basic')))
  // MToon is a ShaderMaterial: its textures sit in uniforms.
  const shade = track(new THREE.Texture(), 'uniform map')
  const group = new THREE.Group()
  group.add(new THREE.Mesh(track(new THREE.PlaneGeometry(), 'plane'), track(new THREE.ShaderMaterial({ uniforms: { shade: { value: shade } } }), 'shader')))
  scene.add(group)
  const calls: string[] = []
  const renderer = {
    dispose: () => calls.push('dispose'),
    forceContextLoss: () => calls.push('loss'),
    domElement: { remove: () => calls.push('remove') },
  } as unknown as THREE.WebGLRenderer
  // Switching 2D -> 3D -> 3D frees each model completely.
  for (let i = 0; i < 2; i++) {
    disposed.length = calls.length = 0
    release(renderer, scene)
    assert.deepEqual(disposed.sort(), ['basic', 'box', 'map', 'plane', 'shader', 'uniform map'])
    assert.deepEqual(calls, ['dispose', 'loss', 'remove'])
  }
  calls.length = 0
  release(renderer)
  assert.deepEqual(calls, ['dispose', 'loss', 'remove'], 'without a model (failed load) only the renderer goes')
})

test('the window-drag shift moves the body against the push, is bounded and returns to exactly 0', () => {
  const b = new BodyShift()
  b.push(1, 2)
  assert.deepEqual([b.x, b.y], [-NUDGE, 2 * NUDGE])
  for (let i = 0; i < 50; i++) b.push(4, 0)
  assert.ok(Math.abs(Math.hypot(b.x, b.y) - MAX_SHIFT) < 1e-12, 'bounded')
  // The steps report every move of the body (the pushes included), and after ~1.5 s it is exactly home.
  let sx = 0
  let sy = 0
  for (let i = 0; i < 90; i++) {
    const [dx, dy] = b.step(1 / 60)
    sx += dx
    sy += dy
    assert.ok(Math.abs(sx - b.x) < 1e-12 && Math.abs(sy - b.y) < 1e-12)
  }
  assert.deepEqual([b.x, b.y], [0, 0])
  // Many pushes either way leave no drift.
  for (let i = 0; i < 1000; i++) {
    b.push(i % 2 ? 3 : -2.9, (i % 3) - 1)
    b.step(1 / 60)
  }
  for (let i = 0; i < 120; i++) b.step(1 / 60)
  assert.deepEqual([b.x, b.y], [0, 0])
  assert.deepEqual(b.step(1 / 60), [0, 0])
})

test('spring bones step at most 1/60 s, at most 4 steps a frame', () => {
  assert.equal(springSteps(0), 0, 'a held frame does not swing the hair')
  assert.equal(springSteps(1 / 60), 1)
  assert.equal(springSteps(0.0172), 1, 'rAF jitter is still one step')
  assert.equal(springSteps(1 / 30), 2)
  assert.equal(springSteps(1 / 15), 4)
  assert.equal(springSteps(0.1), 4)
})

test('the spring sliders scale the model values: 100 % is the model, clamped, never compounding', () => {
  assert.deepEqual(scaleSpring(0.5, 0.4, 100, 100), { stiffness: 0.5, dragForce: 0.4 })
  assert.deepEqual(scaleSpring(0.5, 0.4, 200, 50), { stiffness: 1, dragForce: 0.2 })
  // Stiffness may go down to 0; damping only to MIN_DAMPING_PCT, so the swinging always comes to rest.
  assert.deepEqual(scaleSpring(0.5, 0.4, 0, 0), { stiffness: 0, dragForce: 0.4 * (MIN_DAMPING_PCT / 100) })
  assert.deepEqual(scaleSpring(0.5, 0.4, 0, MIN_DAMPING_PCT), scaleSpring(0.5, 0.4, 0, 0))
  assert.deepEqual(scaleSpring(0.5, 0.4, 999, -5), scaleSpring(0.5, 0.4, MAX_SPRING_PCT, MIN_DAMPING_PCT))
  assert.deepEqual(scaleSpring(0.5, 0.4, NaN, NaN), { stiffness: 0.5, dragForce: 0.4 })
  assert.equal(scaleSpring(0.5, 0.7, 100, 200).dragForce, 1, 'drag stays within 0..1')
  assert.equal(scaleSpring(-1, 0.4, 100, 100).stiffness, 0)
  // Always from the model's own values: moving a slider back and forth ends where it started.
  const own = { stiffness: 0.5, dragForce: 0.4 }
  let s = own
  for (const p of [50, 150, 200, 0, 100]) s = scaleSpring(own.stiffness, own.dragForce, p, p)
  assert.deepEqual(s, own)
})

/** A chain of four 10 cm joints hanging from `hips` at 1 m; with `center`, simulated relative to the hips. */
function chain(center: boolean) {
  const root = new THREE.Object3D()
  const hips = new THREE.Object3D()
  hips.position.y = 1
  root.add(hips)
  const bones: THREE.Object3D[] = []
  let parent = hips
  for (let i = 0; i < 5; i++) {
    const b = new THREE.Object3D()
    b.position.y = i ? -0.1 : 0
    parent.add(b)
    bones.push(b)
    parent = b
  }
  root.updateMatrixWorld(true)
  const m = new VRMSpringBoneManager()
  for (let i = 0; i < 4; i++) {
    const j = new VRMSpringBoneJoint(bones[i], bones[i + 1], { stiffness: 0.5, dragForce: 0.4 })
    if (center) j.center = hips
    m.addJoint(j)
  }
  m.setInitState()
  return { root, bone: bones[0], m }
}

/** Largest swing (degrees) of the top joint after one window-drag push. */
function swing(center: boolean, hold: boolean) {
  const { root, bone, m } = chain(center)
  const b = new BodyShift()
  let most = 0
  for (let f = 0; f < 120; f++) {
    if (f === 10) b.push(4, 0)
    const [dx, dy] = b.step(1 / 60)
    if (hold) holdCenterChains(m.joints, dx, dy)
    root.position.set(b.x, b.y, 0)
    m.update(1 / 60)
    most = Math.max(most, (2 * Math.acos(Math.min(1, Math.abs(bone.quaternion.w))) * 180) / Math.PI)
  }
  return { most, rest: bone.quaternion.angleTo(new THREE.Quaternion()) }
}

test('a window-drag push swings chains with a center node like world-space chains, and they come back to rest', () => {
  const world = swing(false, true)
  assert.ok(world.most > 10, `world chain swings (${world.most.toFixed(1)} deg)`)
  assert.equal(swing(true, false).most, 0, 'without holding, a center chain moves along and does not swing')
  const held = swing(true, true)
  assert.ok(Math.abs(held.most - world.most) < 1e-6, `held center chain ${held.most} vs world ${world.most}`)
  // Planted feet stop the body: a push it does not follow swings world-space chains just the same.
  const { root, bone, m } = chain(false)
  const b = new BodyShift()
  let most = 0
  for (let f = 0; f < 120; f++) {
    if (f === 10) b.push(4, 0)
    holdCenterChains(m.joints, ...b.step(1 / 60), true)
    m.update(1 / 60)
    most = Math.max(most, (2 * Math.acos(Math.min(1, Math.abs(bone.quaternion.w))) * 180) / Math.PI)
  }
  assert.ok(Math.abs(most - world.most) < 1e-6 && root.position.x === 0, `stopped ${most} vs world ${world.most}`)
  assert.ok(held.rest < 0.01 && world.rest < 0.01, 'both settle back')
})

test('spring slider bounds agree with config.rs', () => {
  const rs = readFileSync(new URL('../src-tauri/src/config.rs', import.meta.url), 'utf8')
  assert.match(rs, new RegExp(`const MAX_SPRING_PCT: u32 = ${MAX_SPRING_PCT};`))
  assert.match(rs, new RegExp(`const MIN_DAMPING_PCT: u32 = ${MIN_DAMPING_PCT};`))
})

test('the whole figure is framed by how it reaches towards the camera: the same small margin above and below', () => {
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  // A 2 m figure centred on 0 (as some generated models are) whose feet and tail reach 0.45 m forward and back, its
  // ears at the top level with the face: the box would centre on 0 and keep 0.45 m more distance for the whole height.
  const pts: [number, number][] = [[1, 0], [0.95, 0.1], [-1, 0.45], [-0.98, 0.3], [0, -0.45], [0.2, 0.3]]
  const r = { up: -Infinity, down: -Infinity }
  for (const [y, z] of pts) addReach(r, y, z)
  const c = frameCamera(true, -1, 1, 0.8, 0.65, 0.6, 0.45, r)
  // Seen from the camera, the highest and the lowest point are the same share of the half view from its edge.
  const seen = pts.map(([y, z]) => (y - c.y) / (c.dist - z) / tan)
  const [top, bottom] = [Math.max(...seen), -Math.min(...seen)]
  assert.ok(Math.abs(top - bottom) < 1e-9, `${top} ${bottom}`)
  assert.ok(Math.abs(top - 1 / 1.04) < 1e-9, 'about 2 % room on each side')
  // Closer than the box framing, which leaves more room (uneven: the feet reach forward).
  assert.ok(c.dist < frameCamera(true, -1, 1, 0.8, 0.65, 0.6, 0.45).dist)
  // A narrow view: the width still decides; without vertices (none read) the box framing stays.
  assert.ok(frameCamera(true, -1, 1, 0.8, 0.65, 0.1, 0.45, r).dist > c.dist)
  assert.deepEqual(frameCamera(true, -1, 1, 0.8, 0.65, 0.6, 0.45, { up: -Infinity, down: -Infinity }), frameCamera(true, -1, 1, 0.8, 0.65, 0.6, 0.45))
})

test('the head-and-chest framing scales with the figure and always shows the top of the head', () => {
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  const view = (c: { dist: number }) => 2 * c.dist * tan
  // A 1.6 m figure: 0.65 m around 0.12 m below the head bone, as before.
  const b = frameCamera(false, 0, 1.6, 0.5, 1.45, 1)
  assert.ok(Math.abs(view(b) - 0.65) < 1e-9 && Math.abs(b.y - 1.33) < 1e-9)
  // A 2 m figure centred on 0 with tall ears (top 0.35 m above the head bone): larger, moved up to show the ears.
  const big = frameCamera(false, -1, 1, 0.8, 0.65, 1)
  assert.ok(Math.abs(view(big) - 0.65 * 1.25) < 1e-9)
  assert.ok(big.y + view(big) / 2 >= 1, `top ${big.y + view(big) / 2}`)
  // A small (1 m) figure gets a smaller window.
  assert.ok(view(frameCamera(false, 0, 1, 0.4, 0.8, 1)) < 0.65)
})

test('the shadow camera of the key light fits the figure (padded) from any light direction, tightly', () => {
  const min = [-0.4, 0, -0.2]
  const max = [0.4, 1.7, 0.25]
  for (const dir of [[1.2, 1.4, 2.1], [-2.7, 0.2, 0.1], [0, 2.6, 0.3], [0.5, -0.9, -2]]) {
    const f = shadowFrustum(min, max, dir)!
    const cam = new THREE.OrthographicCamera(f.left, f.right, f.top, f.bottom, f.near, f.far)
    cam.position.set(...(f.position as [number, number, number]))
    cam.lookAt(...(f.target as [number, number, number]))
    cam.updateMatrixWorld()
    // Every corner of the box grown by 15 % lies inside, and some reach the edges (no wasted texels).
    let edge = 0
    for (const x of [-0.52, 0.52]) for (const y of [-0.255, 1.955]) for (const z of [-0.2675, 0.3175]) {
      const p = new THREE.Vector3(x, y, z).project(cam)
      for (const c of [p.x, p.y, p.z]) assert.ok(c >= -1 - 1e-9 && c <= 1 + 1e-9, `${dir}: ${p.toArray()}`)
      edge = Math.max(edge, Math.abs(p.x), Math.abs(p.y))
    }
    assert.ok(edge > 0.999, `${dir}: ${edge}`)
    // The light shines from `dir`: the camera sits on that side of the figure.
    const toLight = new THREE.Vector3(...(f.position as [number, number, number])).sub(new THREE.Vector3(...(f.target as [number, number, number]))).normalize()
    assert.ok(toLight.angleTo(new THREE.Vector3(...dir)) < 1e-6)
    // About 1.5 texels of a 1024 map as normal bias: a few millimetres here.
    assert.ok(f.normalBias > 0.001 && f.normalBias < 0.01, `${f.normalBias}`)
  }
  assert.equal(shadowFrustum(min, max, [0, 0, 0]), null)
  assert.equal(shadowFrustum([0, 0, 0], [0, 0, 0], [1, 1, 1]), null)
  assert.equal(shadowFrustum([0, 0, 0], [NaN, 1, 1], [1, 1, 1]), null)
})

test('only the bare glTF default is taken for an unread material, not a real metal', () => {
  const bare = { metalness: 1, roughness: 1, color: { r: 1, g: 1, b: 1 }, map: null, metalnessMap: null, roughnessMap: null }
  assert.ok(isBareMetal(bare))
  assert.ok(!isBareMetal({ ...bare, roughness: 0.8 }), 'polished metal')
  assert.ok(!isBareMetal({ ...bare, color: { r: 1, g: 0.8, b: 0.3 } }), 'gold')
  assert.ok(!isBareMetal({ ...bare, metalness: 0 }))
  for (const k of ['map', 'metalnessMap', 'roughnessMap']) assert.ok(!isBareMetal({ ...bare, [k]: {} }), k)
})

test('a figure away from the origin is moved in front of the camera by its hips; one at the origin stays', () => {
  const box = (x: number, z: number) => [{ x: x - 0.5, z: z - 0.2 }, { x: x + 1.5, z: z + 0.2 }] as const
  const none = { x: 0, z: 0 }
  assert.deepEqual(centreOffset(...box(0, 0), { x: 0.01, z: -0.04 }), none, 'as its author placed it')
  // A prop on one side widens the box: the hips count, not its middle.
  assert.deepEqual(centreOffset(...box(2, 3), { x: 2, z: 3 }), { x: -2, z: -3 })
  // No hips, or hips outside the figure (a wrong bone): the middle of the box.
  assert.deepEqual(centreOffset(...box(2, 3)), { x: -2.5, z: -3 })
  assert.deepEqual(centreOffset(...box(2, 3), { x: 9, z: 3 }), { x: -2.5, z: -3 })
  assert.deepEqual(centreOffset({ x: Infinity, z: Infinity }, { x: -Infinity, z: -Infinity }), none, 'nothing measured')
})

test('an MMD model keeps its material order and its blended materials write depth', () => {
  const root = new THREE.Group()
  const mesh = (transparent: boolean) => new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ transparent, depthWrite: !transparent }))
  const [body, clothes, solid] = [mesh(true), mesh(true), mesh(false)]
  root.add(new THREE.Object3D(), body, clothes, solid)
  mmdDrawOrder(root)
  assert.deepEqual([body, clothes, solid].map((m) => m.renderOrder), [1, 2, 3])
  assert.deepEqual([clothes.material.depthWrite, clothes.material.alphaTest, solid.material.alphaTest], [true, 1 / 255, 0])
})

test('the FPS figure counts drawn frames and starts over after a pause', () => {
  const meter = new FpsMeter()
  const run = (from: number, step: number, n: number) => Array.from({ length: n }, (_, i) => meter.tick(from + i * step)).filter((v) => v !== null)
  assert.deepEqual(run(0, 20, 51), [50, 50])
  assert.deepEqual(run(60_000, 100, 6), [10])
})

test('the docked view draws 30 frames a second on 60 and 144 Hz screens', () => {
  for (const hz of [60, 144]) {
    const budget = new FrameBudget(DOCKED_FPS)
    const drawn = Array.from({ length: hz * 10 }, (_, i) => budget.due((i * 1000) / hz)).filter(Boolean).length
    assert.ok(Math.abs(drawn - 300) <= 3, `${hz} Hz: ${drawn}`)
  }
})
