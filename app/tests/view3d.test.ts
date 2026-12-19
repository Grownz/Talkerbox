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
  frameCamera,
  fullBody,
  isSoftwareRenderer,
  notice3d,
  paused,
  pixelRatio,
  scaleSpring,
  springSteps,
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
  assert.ok(Math.abs(tall.dist - (1.6 * 1.08) / 2 / tan) < 1e-9)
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
  assert.equal(springSteps(0), 1)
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
  assert.ok(held.rest < 0.01 && world.rest < 0.01, 'both settle back')
})

test('spring slider bounds agree with config.rs', () => {
  const rs = readFileSync(new URL('../src-tauri/src/config.rs', import.meta.url), 'utf8')
  assert.match(rs, new RegExp(`const MAX_SPRING_PCT: u32 = ${MAX_SPRING_PCT};`))
  assert.match(rs, new RegExp(`const MIN_DAMPING_PCT: u32 = ${MIN_DAMPING_PCT};`))
})
