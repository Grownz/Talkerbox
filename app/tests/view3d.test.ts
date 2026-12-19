import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { FOV, FrameBudget, View3dError, frameCamera, fullBody, isSoftwareRenderer, notice3d, paused, pixelRatio } from '../src/lib/view3d.ts'
import { release } from '../src/lib/vrmPuppet.ts'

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
