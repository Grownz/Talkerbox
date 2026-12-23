import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js'
import { SMAABlendShader, SMAAEdgesShader } from 'three/addons/shaders/SMAAShader.js'
import { GRAPHICS_OFF, PRESET_GRAPHICS, changeGraphics, choosePreset, defaultGraphics, graphicsOf, needsPost, renderRatio, type GraphicsSettings } from '../src/lib/graphics3d.ts'
import { fxaaAlpha, smaaBlendAlpha, smaaEdgesAlpha } from '../src/lib/post3d.ts'
import { SHADOW_MAP, dockedShadowMap, pixelRatio, shadowFrustum } from '../src/lib/view3d.ts'

test('off is the default, the plain renderer without passes', () => {
  assert.deepEqual(graphicsOf(defaultGraphics()), GRAPHICS_OFF)
  assert.deepEqual(graphicsOf(undefined), GRAPHICS_OFF)
  assert.equal(needsPost(GRAPHICS_OFF), false)
  assert.equal(GRAPHICS_OFF.shadowMap, SHADOW_MAP)
  assert.equal(needsPost(PRESET_GRAPHICS.low), false)
  assert.equal(needsPost(PRESET_GRAPHICS.high), true)
  // The anime look and the ground shadow are drawn with the scene; no preset changes the style.
  assert.equal(needsPost({ ...GRAPHICS_OFF, animeLook: true, groundShadow: true }), false)
  for (const g of Object.values(PRESET_GRAPHICS)) assert.deepEqual([g.animeLook, g.lightWrap, g.groundShadow], [false, 0, g === PRESET_GRAPHICS.high])
  // Of the further shading only High has the shadows; skin and hair are style.
  for (const g of Object.values(PRESET_GRAPHICS)) {
    const high = g === PRESET_GRAPHICS.high
    assert.deepEqual([g.ambientOcclusion, g.contactShadows, g.hardeningShadows, g.skinGlow, g.hairHighlight], [high ? 50 : 0, high ? 40 : 0, high, 0, 0])
  }
  assert.equal(needsPost({ ...GRAPHICS_OFF, hardeningShadows: true, skinGlow: 50, hairHighlight: 50 }), false)
  for (const change of [{ ambientOcclusion: 5 }, { contactShadows: 5 }, { aa: 'fxaa' }, { sharpen: 5 }, { look: 'film' }, { bloom: 5 }, { lightWrap: 5 }] as const) assert.ok(needsPost({ ...GRAPHICS_OFF, ...change }))
})

test('a preset wins over stored values; custom values are checked', () => {
  assert.deepEqual(graphicsOf({ ...defaultGraphics(), bloom: 50 }), GRAPHICS_OFF)
  for (const p of ['off', 'low', 'medium', 'high'] as const) assert.deepEqual(graphicsOf({ ...PRESET_GRAPHICS[p], preset: 'custom' }), PRESET_GRAPHICS[p])
  const bad = { preset: 'custom', anisotropy: 7, supersampling: '150', shadowMap: 2048, aa: 'toString', exposure: 1, sharpen: NaN, bloom: 900, groundShadow: true, animeLook: 1, lightWrap: 900 }
  assert.deepEqual(graphicsOf(bad as unknown as GraphicsSettings), { ...GRAPHICS_OFF, shadowMap: 2048, exposure: 25, bloom: 100, groundShadow: true, lightWrap: 100 })
  assert.deepEqual(graphicsOf({ preset: 'constructor' } as unknown as GraphicsSettings), GRAPHICS_OFF)
})

test('changing a value makes the shown preset custom, and custom values survive a preset', () => {
  let s = changeGraphics(choosePreset(defaultGraphics(), 'high'), { bloom: 40 })
  assert.equal(s.preset, 'custom')
  assert.deepEqual(graphicsOf(s), { ...PRESET_GRAPHICS.high, bloom: 40 })
  s = choosePreset(s, 'off')
  assert.deepEqual(graphicsOf(s), GRAPHICS_OFF)
  assert.equal(graphicsOf(choosePreset(s, 'custom')).bloom, 40)
  // Never customised: starts from what is shown.
  assert.deepEqual(graphicsOf(choosePreset(choosePreset(defaultGraphics(), 'medium'), 'custom')), PRESET_GRAPHICS.medium)
})

test('render resolution: supersampling with the docked cap, a pixel budget and the GPU limit', () => {
  for (const dpr of [0, 1, 1.25, 3]) for (const docked of [false, true]) assert.equal(renderRatio(dpr, docked, 100, 400, 600, 16384), pixelRatio(dpr, docked))
  assert.equal(renderRatio(1, false, 200, 400, 600, 16384), 2)
  assert.equal(renderRatio(2, false, 150, 400, 600, 16384), 3)
  assert.equal(renderRatio(1, true, 200, 400, 600, 16384), 1.5)
  assert.equal(renderRatio(2, true, 200, 400, 600, 16384), 1.5)
  // A full 4K screen at 200 %: supersampling is cut, never below the normal resolution.
  const r = renderRatio(1.5, false, 200, 2560, 1440, 16384)
  assert.ok(r > 1.5 && r < 3)
  assert.equal(renderRatio(2, false, 200, 3840, 2160, 16384), 2)
  assert.equal(renderRatio(2, false, 200, 1000, 3000, 4096) * 3000, 4096)
})

test('the shadow bias follows the size of the map', () => {
  const at = (map?: number) => shadowFrustum([-1, 0, -1], [1, 2, 1], [1, 1, 1], undefined, map)!.normalBias
  assert.equal(at(), at(1024))
  assert.equal(at(4096), at() / 4)
})

test('the docked shadow map keeps two texels per pixel, between the smallest size and the preset', () => {
  // A 1.6 m figure whose map covers 2.2 m, in a view 464 px high: whole figure (3.7 m away) and head and chest (1.3 m).
  assert.equal(dockedShadowMap(4096, 2.2, 3.7, 464), 2048)
  assert.equal(dockedShadowMap(4096, 2.2, 1.3, 464), 4096)
  assert.equal(dockedShadowMap(2048, 2.2, 3.7, 464), 2048)
  assert.equal(dockedShadowMap(4096, 2.2, 3.7, 100), SHADOW_MAP)
  assert.equal(dockedShadowMap(1024, 2.2, 3.7, 100), 1024)
  assert.equal(dockedShadowMap(4096, 2.2, 0, 464), 4096)
  for (const height of [200, 309, 464, 900]) {
    const map = dockedShadowMap(4096, 2.2, 3.7, height)
    const pixels = (height * 2.2) / (2 * 3.7 * Math.tan((12.5 * Math.PI) / 180))
    assert.ok(map === 4096 || map >= 2 * pixels)
  }
})

test('the alpha changes still fit the shaders of three.js', () => {
  assert.match(fxaaAlpha(FXAAShader.fragmentShader), /dot\( Sample\( tex2D, uv \), vec4\(/)
  const edges = smaaEdgesAlpha(SMAAEdgesShader.fragmentShader)
  assert.doesNotMatch(edges, /vec3|\.rgb/)
  assert.equal(edges.match(/max\( t\.b, t\.a \)/g)?.length, 6)
  assert.doesNotMatch(smaaBlendAlpha(SMAABlendShader.fragmentShader), /pow\(/)
})
