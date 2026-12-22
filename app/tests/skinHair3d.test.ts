import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MToonMaterial } from '@pixiv/three-vrm'
import * as THREE from 'three'
import '../src/lib/pcss3d.ts'
import { SkinHair, addLight, lookUp, materialKind } from '../src/lib/skinHair3d.ts'

test('skin and hair are found by material name, then by mesh name', () => {
  const of = (names: string[], mesh = '') => names.map((n) => [n, materialKind(n, mesh)])
  const all = (names: string[], kind: string | null) => assert.deepEqual(of(names), names.map((n) => [n, kind]))
  all(['N00_000_00_Face_00_SKIN (Instance)', 'N00_000_00_Body_00_SKIN', 'skin', 'Body', 'faceMat', 'Head.001', 'Arms_mat', 'mat_Skin', '肌', '顔', '体01', '顔_Body', '腕'], 'skin')
  all(['N00_000_Hair_00_HAIR (Instance)', 'HairBack_00', 'hair2', 'front_hair', 'Bangs', 'Ponytail', '髪', '前髪', '後髪01', 'ヘア', 'hairMat'], 'hair')
  all(['N00_000_00_EyeIris_00_EYE', 'N00_000_00_FaceBrow_00_FACE', 'N00_000_00_FaceEyeline_00_FACE', 'N00_000_00_FaceMouth_00_FACE', 'N00_007_01_Tops_01_CLOTH', 'eyelash_face', '白目', '眉', '口', '服', 'body_suit', '体_服'], null)
  // Things in the hair, and words that only contain one.
  all(['hairband', 'Hair_Pin', 'hair_ribbon', 'HairAccessory', '髪飾り', 'ヘアピン', 'chair', 'surface', 'interface', 'skinny_jeans', 'headphones', 'legacy'], null)
  assert.equal(materialKind('Material.001', 'Body'), 'skin')
  assert.equal(materialKind('', 'hair_back'), 'hair')
  assert.equal(materialKind('Eyes', 'Face'), null)
  assert.equal(materialKind('Material', 'Cube'), null)
})

test('materials are changed and come back as they were', () => {
  const mesh = (m: THREE.Material) => new THREE.Mesh(new THREE.BufferGeometry(), m)
  const skin = new THREE.MeshStandardMaterial({ name: 'Skin' })
  const hair = new MToonMaterial({ name: 'Hair' } as object)
  const outline = Object.assign(new MToonMaterial({ name: 'Hair (Outline)' } as object), { isOutline: true })
  const meshes = [mesh(skin), mesh(hair), mesh(outline), mesh(new THREE.MeshBasicMaterial({ name: 'Face' }))]
  assert.deepEqual([...lookUp(meshes).values()], ['skin', 'hair'])
  const before = [skin, hair].map((m) => [m.onBeforeCompile, m.customProgramCacheKey(), Object.keys(m).sort()])
  const s = new SkinHair(meshes, { skin: true, hair: true })
  assert.notEqual(skin.customProgramCacheKey(), before[0][1])
  assert.notEqual(hair.customProgramCacheKey(), before[1][1])
  const shader = { uniforms: {} as Record<string, unknown>, vertexShader: hair.vertexShader, fragmentShader: hair.fragmentShader }
  hair.onBeforeCompile(shader as never, null as never)
  assert.match(shader.fragmentShader, /tbHair \* ring/)
  assert.ok('tbHead' in shader.uniforms)
  // MToon's own step still runs.
  assert.match(shader.fragmentShader, /#define THREE_VRM_THREE_REVISION/)
  s.restore()
  assert.deepEqual([skin, hair].map((m) => [m.onBeforeCompile, m.customProgramCacheKey(), Object.keys(m).sort()]), before)
  new SkinHair(meshes, { skin: true, hair: false })
  assert.equal(hair.onBeforeCompile, before[1][0])
})

test('the changes fit the shaders of three.js and three-vrm', () => {
  for (const fs of [THREE.ShaderLib.physical.fragmentShader, new MToonMaterial().fragmentShader]) for (const k of ['skin', 'hair'] as const) assert.ok(addLight(fs, k).length > fs.length)
  // Only the function of BasicShadowMap is another one.
  const chunk = THREE.ShaderChunk.shadowmap_pars_fragment
  assert.equal(chunk.match(/float getShadow\(/g)?.length, 3)
  assert.match(chunk, /SHADOWMAP_TYPE_PCF \)\s+float getShadow\( sampler2DShadow/)
  assert.match(chunk, /#else\s+float interleavedGradientNoise[\s\S]*slope = clamp[\s\S]*#endif\s+#if NUM_SUN_LIGHT_SHADOWS/)
})
