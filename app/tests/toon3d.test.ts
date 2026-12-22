import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MToonMaterial } from '@pixiv/three-vrm'
import * as THREE from 'three'
import { Toon, vertexColours } from '../src/lib/toon3d.ts'

const mesh = (m: THREE.Material, g: THREE.BufferGeometry = new THREE.BoxGeometry()) => {
  g.clearGroups()
  return new THREE.Mesh(g, m)
}
const pairOf = (m: THREE.Mesh) => m.material as unknown as [MToonMaterial, MToonMaterial]

test('PBR materials become MToon with an outline and come back as they were', () => {
  const map = new THREE.Texture()
  const cutout = new THREE.MeshStandardMaterial({ map, color: 0x808080, alphaTest: 0.4, side: THREE.DoubleSide, vertexColors: true })
  const a = mesh(cutout)
  const b = mesh(cutout, a.geometry)
  const groups = a.geometry.groups
  const toon = new Toon([a, b])
  const [surface, outline] = pairOf(a)
  assert.ok(surface.isMToonMaterial && !surface.isOutline && outline.isOutline)
  // Shared by both meshes, like the material and the geometry.
  assert.equal(pairOf(b)[0], surface)
  assert.deepEqual(a.geometry.groups.map((g) => [g.start, g.count, g.materialIndex]), [[0, 36, 0], [0, 36, 1]])
  assert.deepEqual([surface.map, surface.shadeMultiplyTexture, surface.uniforms.alphaTest.value, surface.side, surface.ignoreVertexColor], [map, map, 0.4, THREE.DoubleSide, false])
  assert.deepEqual([outline.map, outline.side], [map, THREE.BackSide])
  assert.deepEqual(toon.outlines, [outline])
  let freed = 0
  for (const m of [surface, outline]) m.addEventListener('dispose', () => freed++)
  cutout.addEventListener('dispose', () => assert.fail('the own material stays'))
  toon.restore()
  assert.equal(freed, 2)
  assert.deepEqual([a.material, b.material, a.geometry.groups], [cutout, cutout, groups])
  assert.equal(groups.length, 0)
})

test('blending, glass and unlit materials', () => {
  const blend = mesh(new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.5, depthWrite: false }))
  // MMD models: blended, but with depth (mmdDrawOrder).
  const mmd = mesh(new THREE.MeshStandardMaterial({ transparent: true, depthWrite: true, alphaTest: 1 / 255 }))
  const glass = mesh(new THREE.MeshPhysicalMaterial({ transmission: 1 }))
  const unlit = mesh(new THREE.MeshBasicMaterial())
  const own = [glass.material, unlit.material]
  const toon = new Toon([blend, mmd, glass, unlit])
  const b = blend.material as unknown as MToonMaterial
  assert.ok(b.isMToonMaterial && b.transparent && !b.depthWrite && b.uniforms.opacity.value === 0.5)
  assert.deepEqual(pairOf(mmd).map((m) => [m.transparent, m.depthWrite, m.alphaTest]), Array(2).fill([true, true, 1 / 255]))
  assert.equal(glass.material, own[0])
  assert.deepEqual([pairOf(unlit)[0], pairOf(unlit)[1].isOutline], [own[1], true])
  toon.restore()
  assert.equal(unlit.material, own[1])
})

test('second texture coordinates and vertex colours still fit the shaders of three-vrm', () => {
  const map = Object.assign(new THREE.Texture(), { channel: 1 })
  const m = mesh(new THREE.MeshStandardMaterial({ map, normalMap: new THREE.Texture() }))
  new Toon([m])
  assert.match(pairOf(m)[0].vertexShader, /vUv = uv1;/)
  assert.equal(pairOf(m)[0].normalMap, null)
  assert.doesNotMatch(vertexColours(new MToonMaterial().fragmentShader), /\.rgb \*= vColor;/)
})
