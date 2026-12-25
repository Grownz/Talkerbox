import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import * as THREE from 'three'
import { VRMExpression, VRMExpressionManager, VRMExpressionMorphTargetBind } from '@pixiv/three-vrm'
import {
  FACE_TARGETS,
  LIMITS,
  MAX_FACE_COORD,
  MAX_EXPRESSION_CHARS,
  MAX_CLOTH_PARTS,
  MAX_HIDDEN_PARTS,
  MAX_PART_CHARS,
  MAX_ZONES,
  PRESET_LIGHT,
  TARGETS,
  ZONE_SIZE,
  adjustCamera,
  afterSave,
  autoMap,
  buildKey,
  colliderRadius,
  defaultLook3d,
  framingFull,
  lighting,
  normLook3d,
  faceReady,
  normFace,
  resolveMap,
  THUMB_SIZE,
  fitSide,
  thumbLook,
  shadowLevel,
  shownParts,
} from '../src/lib/look3d.ts'
import { missingExpressionPresets } from '../src/lib/pose3d.ts'
import { FOV, MAX_SPRING_PCT, MIN_DAMPING_PCT, frameCamera } from '../src/lib/view3d.ts'
import { measureParts, meshParts, showParts, splitMood, unsplit } from '../src/lib/vrmPuppet.ts'

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

test('expressions are detected from VRM 1.0, VRM 0.x, Oculus and ARKit-style names', () => {
  const v1 = autoMap(['aa', 'ih', 'ee', 'oh', 'ou', 'blink', 'happy', 'sad', 'angry', 'surprised', 'lookUp', 'relaxed'])
  for (const t of TARGETS) assert.equal(v1[t], t)
  const v0 = autoMap(['A', 'I', 'U', 'E', 'O', 'Blink', 'Joy', 'Angry', 'Sorrow', 'Fun'])
  assert.deepEqual([v0.aa, v0.ih, v0.ee, v0.oh, v0.ou, v0.blink, v0.happy, v0.sad, v0.angry], ['A', 'I', 'E', 'O', 'U', 'Blink', 'Joy', 'Sorrow', 'Angry'])
  assert.equal(v0.surprised, null, 'VRM 0.x has no surprised preset; Fun is not taken for anything')
  const oculus = autoMap(['viseme_aa', 'viseme_I', 'viseme_E', 'viseme_O', 'viseme_U', 'eyesClosed', 'mouthSmile'])
  assert.deepEqual([oculus.aa, oculus.ih, oculus.ee, oculus.oh, oculus.ou, oculus.blink, oculus.happy], ['viseme_aa', 'viseme_I', 'viseme_E', 'viseme_O', 'viseme_U', 'eyesClosed', 'mouthSmile'])
  const arkit = autoMap(['jawOpen', 'eyeBlinkLeft', 'eyeBlinkRight', 'mouthSmileLeft'])
  assert.equal(arkit.aa, 'jawOpen')
  assert.equal(arkit.blink, null, 'no mix of left and right blinks')
  assert.equal(arkit.happy, null)
  // MMD's standard morph names (Japanese), one to one; 困る stands for sad when there is no 悲しい.
  const mmd = autoMap(['あ', 'い', 'う', 'え', 'お', 'まばたき', '笑い', '困る', '怒り', '驚き', 'ウィンク'])
  assert.deepEqual([mmd.aa, mmd.ih, mmd.ou, mmd.ee, mmd.oh, mmd.blink, mmd.happy, mmd.sad, mmd.angry, mmd.surprised, mmd.lookUp], ['あ', 'い', 'う', 'え', 'お', 'まばたき', '笑い', '困る', '怒り', '驚き', null])
  assert.equal(autoMap(['困る', '悲しい', 'びっくり']).sad, '悲しい')
  assert.equal(autoMap(['びっくり']).surprised, 'びっくり')
  assert.equal(autoMap(['smile']).happy, 'smile')
  // The exact preset wins over a case-insensitive match; unknown names map to nothing.
  assert.equal(autoMap(['A', 'aa']).aa, 'aa')
  assert.deepEqual(Object.values(autoMap(['Custom', 'Tongue'])), TARGETS.map(() => null))
})

test('the stored choice wins, none means nothing, a name the model lacks falls back to detection', () => {
  const names = ['aa', 'Smile', 'blink']
  const r = resolveMap({ happy: 'Smile', blink: '', aa: 'Gone' }, names)
  assert.equal(r.happy, 'Smile')
  assert.equal(r.blink, null)
  assert.equal(r.aa, 'aa')
  assert.equal(r.sad, null)
  // The editor's warning lists exactly the targets that resolve to nothing; lookUp is not needed with lookAt bones.
  const missing = missingExpressionPresets(TARGETS.filter((t) => r[t]), true)
  assert.deepEqual(missing, ['ih', 'ee', 'oh', 'ou', 'blink', 'sad', 'angry', 'surprised'])
})

test('stored looks are completed and clamped like in model3d.rs', () => {
  assert.deepEqual(normLook3d(undefined), defaultLook3d())
  assert.deepEqual(normLook3d({}), defaultLook3d())
  const l = normLook3d({
    zoom: 999,
    pan: -80,
    panX: 70,
    springs: { stiffness: 900, damping: 0 },
    colliderRadius: 300,
    lightAzimuth: NaN,
    ambient: -5,
    light: 'sunset' as never,
    framing: 'bust',
    outline: false,
    map: { aa: 'A', happy: '', nose: 'x', blink: 'x'.repeat(MAX_EXPRESSION_CHARS + 1), sad: 'a\nb' } as never,
    bones: { head: 'bone_5', leftHand: '#12', tail: 'bone_1', neck: '', hips: 'x'.repeat(MAX_EXPRESSION_CHARS + 1), chest: 7 } as never,
  })
  assert.deepEqual([l.zoom, l.pan, l.colliderRadius, l.lightAzimuth, l.ambient], [LIMITS.zoom[1], LIMITS.pan[0], LIMITS.colliderRadius[1], 27, 0])
  assert.deepEqual([l.light, l.framing, l.outline, l.shadow], ['neutral', 'bust', false, true])
  assert.deepEqual(l.map, { aa: 'A', happy: '' })
  assert.deepEqual(l.bones, { head: 'bone_5', leftHand: '#12' }, 'unknown bones, empty, long or non-text joints are dropped')
  assert.deepEqual(normLook3d({ bones: 'x' as never }).bones, {})
  assert.deepEqual([l.panX, l.springs], [LIMITS.panX[1], { stiffness: MAX_SPRING_PCT, damping: MIN_DAMPING_PCT }])
  assert.ok(!('springs' in normLook3d({ springs: 'x' as never })), 'absent: the global sliders apply')
  assert.deepEqual(normLook3d({ springs: { stiffness: 40, damping: NaN } }).springs, { stiffness: 40, damping: 100 })
  // A saved look comes back unchanged (serialisation round trip).
  assert.deepEqual(normLook3d(JSON.parse(JSON.stringify(l))), l)
})

test('the default light is the fixed light from before the editor; presets and sliders scale it', () => {
  const d = lighting(defaultLook3d())
  near(d.ambient.intensity, 0.5)
  near(d.key.intensity, 1.6)
  near(d.fill.intensity, 0.5)
  near(d.rim.intensity, 0.6)
  // Key light from the front right and above, as at (1, 1.5, 2).
  const [x, y, z] = d.key.position
  const old = new THREE.Vector3(1, 1.5, 2).normalize()
  assert.ok(new THREE.Vector3(x, y, z).normalize().angleTo(old) < 0.01)
  const dim = lighting({ ...defaultLook3d(), light: 'dim', lightIntensity: 200, ambient: 0 })
  near(dim.key.intensity, 1.6 * PRESET_LIGHT.dim.gain * 2)
  assert.equal(dim.ambient.intensity, 0)
  assert.equal(lighting({ ...defaultLook3d(), light: 'warm' }).key.color, PRESET_LIGHT.warm.key)
  // Straight above: elevation 90 puts the key light on the y axis.
  const top = lighting({ ...defaultLook3d(), lightElevation: 90 }).key.position
  near(top[0], 0)
  assert.ok(top[1] > 0)
})

test('camera: framing mode, zoom and pan are clamped and keep the auto framing at 100 % / 0', () => {
  assert.equal(framingFull('auto', 300, 600), true)
  assert.equal(framingFull('auto', 600, 600), false)
  assert.equal(framingFull('full', 600, 300), true)
  assert.equal(framingFull('bust', 300, 600), false)
  const c = { y: 0.8, dist: 4 }
  assert.deepEqual(adjustCamera(c, 100, 0), { x: 0, ...c })
  near(adjustCamera(c, 200, 0).dist, 2)
  assert.deepEqual(adjustCamera(c, 999, 0), adjustCamera(c, LIMITS.zoom[1], 0))
  assert.deepEqual(adjustCamera(c, 1, 0), adjustCamera(c, LIMITS.zoom[0], 0))
  assert.deepEqual(adjustCamera(c, NaN, NaN), { x: 0, ...c })
  // Pan 50 % moves the view up by half of its height at that distance.
  const up = adjustCamera(c, 100, 50)
  near(up.y - c.y, 0.5 * 2 * 4 * Math.tan(((FOV / 2) * Math.PI) / 180))
  assert.deepEqual(adjustCamera(c, 100, 99), up)
})

test('collider radius: identity at 100 %, at most 125 %, always from the model radius', () => {
  assert.equal(colliderRadius(0.1, 100), 0.1)
  near(colliderRadius(0.1, 125), 0.125)
  assert.equal(colliderRadius(0.1, 300), colliderRadius(0.1, LIMITS.colliderRadius[1]))
  assert.equal(colliderRadius(0.1, 50), 0.1, 'never smaller than the model made it')
  assert.equal(colliderRadius(0.1, NaN), 0.1)
  // Moving the slider back and forth ends where it started (no compounding).
  let r = 0.1
  for (const p of [125, 110, 120, 100]) r = colliderRadius(0.1, p)
  assert.equal(r, 0.1)
})

test('a remapped mood is split into eyes and mouth, and the split is undone exactly', () => {
  const geo = new THREE.BufferGeometry()
  const mesh = new THREE.Mesh(geo)
  mesh.morphTargetDictionary = { Fcl_ALL_Joy: 0, Fcl_BRW_Joy: 1, Fcl_EYE_Joy: 2, Fcl_MTH_Joy: 3 }
  mesh.morphTargetInfluences = [0, 0, 0, 0]
  const em = new VRMExpressionManager()
  // A custom-named VRM 0.x style expression, chosen for the joy target in the editor.
  const joy = new VRMExpression('Joy')
  const whole = new VRMExpressionMorphTargetBind({ primitives: [mesh], index: 0, weight: 1 })
  joy.addBind(whole)
  joy.overrideMouth = 'block'
  em.registerExpression(joy)
  const s = splitMood(em, 'Joy')
  assert.ok(s?.mouth)
  assert.equal(s.mouth.expressionName, 'Joy__mouth')
  assert.ok(em.getExpression('Joy__mouth'))
  assert.equal(joy.overrideMouth, 'none', 'a mood never blocks the speech shapes')
  const idx = (e: VRMExpression) => e.binds.map((b) => (b as VRMExpressionMorphTargetBind).index)
  assert.deepEqual(idx(joy), [1, 2])
  assert.deepEqual(idx(s.mouth), [3])
  em.setValue('Joy__mouth', 1)
  em.update()
  assert.equal(mesh.morphTargetInfluences[3], 1)
  unsplit(em, s)
  assert.equal(em.getExpression('Joy__mouth'), null)
  assert.deepEqual(joy.binds, [whole])
  assert.equal(joy.overrideMouth, 'block')
  assert.equal(mesh.morphTargetInfluences[3], 0, 'the mouth morph does not stick after the split is undone')
  assert.equal(splitMood(em, 'Missing'), null)
})

test('targets and name length agree with model3d.rs (its own test checks the limits and defaults)', () => {
  const rs = readFileSync(new URL('../src-tauri/src/model3d.rs', import.meta.url), 'utf8')
  const targets = rs.match(/pub const LOOK_TARGETS: \[&str; \d+\] = \[(.*?)\];/)?.[1]
  assert.deepEqual(JSON.parse(`[${targets}]`), [...TARGETS])
  assert.match(rs, new RegExp(`pub const MAX_EXPRESSION_CHARS: usize = ${MAX_EXPRESSION_CHARS};`))
  // Counted in characters like Rust: 128 emoji (256 UTF-16 units) are a valid name.
  assert.equal(normLook3d({ map: { aa: '😀'.repeat(MAX_EXPRESSION_CHARS) } }).map.aa, '😀'.repeat(MAX_EXPRESSION_CHARS))
  assert.equal(normLook3d({ map: { aa: '😀'.repeat(MAX_EXPRESSION_CHARS + 1) } }).map.aa, undefined)
})

test('generated face expressions (tb_*) are detected last; the model\'s own always win', () => {
  const tb = autoMap(FACE_TARGETS.map((t) => `tb_${t}`))
  for (const t of FACE_TARGETS) assert.equal(tb[t], `tb_${t}`)
  assert.equal(tb.lookUp, null)
  assert.equal(autoMap(['tb_aa', 'A']).aa, 'A')
  assert.deepEqual(missingExpressionPresets(TARGETS.filter((t) => resolveMap({}, ['tb_aa', 'tb_blink'])[t]), true), ['ih', 'ee', 'oh', 'ou', 'happy', 'sad', 'angry', 'surprised'])
})

test('face landmarks: known roles with three finite numbers, clamped; complete with both eyes and the mouth', () => {
  assert.deepEqual(defaultLook3d().face, {})
  const f = normFace({ eyeL: [1, 2, 3], eyeR: [1e9, -1e9, 0], mouth: [0, NaN, 0], browL: [1, 2], nose: [0, 0, 0], mouthL: ['1', 2, 3] })
  assert.deepEqual(f, { eyeL: [1, 2, 3], eyeR: [MAX_FACE_COORD, -MAX_FACE_COORD, 0] })
  assert.deepEqual(normFace('x'), {})
  assert.deepEqual(normLook3d({ face: { mouth: [0, 0, 1] } }).face, { mouth: [0, 0, 1] })
  assert.equal(faceReady(f), null)
  const full = { ...f, mouth: [0, 0, 1] as [number, number, number] }
  assert.equal(faceReady(full), full)
})

test('preview image: head and shoulders from the top of the figure, the character light kept; scaled down to fit, never up', () => {
  const look = { ...defaultLook3d(), framing: 'full' as const, zoom: 180, pan: -30, light: 'warm' as const }
  // A 1.68 m figure, head bone at 1.45 m: from a little above the top down past the shoulders.
  const t = thumbLook(look, 0, 1.68, 1.45)
  assert.equal(t.framing, 'bust')
  assert.equal(t.light, look.light)
  // Through the same camera as the views (square): the framed span.
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  const c = adjustCamera(frameCamera(false, 0, 1.68, 0, 1.45, 1), t.zoom, t.pan)
  // The bust of a 1.68 m figure is 0.65 m x 1.68 / 1.6 high; the preview reaches 0.385 of that below the head bone.
  const h = 0.23 + 0.385 * 0.65 * 1.05
  near(2 * c.dist * tan, h)
  near(c.y + c.dist * tan, 1.68 + 0.04 * h)
  // Tiny or headless figures stay within the zoom and pan limits.
  for (const [top, head] of [[0.3, 0.25], [1, NaN], [5, 0]]) {
    const u = thumbLook(look, 0, top, head)
    assert.ok(u.zoom >= LIMITS.zoom[0] && u.zoom <= LIMITS.zoom[1] && Math.abs(u.pan) <= LIMITS.pan[1], `${top} ${head}: ${u.zoom} ${u.pan}`)
  }
  assert.equal(look.framing, 'full', 'the character look is not changed')
  assert.deepEqual(fitSide(1200, 800, THUMB_SIZE), [256, 171])
  assert.deepEqual(fitSide(512, 512, THUMB_SIZE), [256, 256])
  assert.deepEqual(fitSide(100, 50, THUMB_SIZE), [100, 50])
  assert.deepEqual(fitSide(0, 0, THUMB_SIZE), [1, 1])
})

test('the camera moves sideways and up by shares of the view height at the current zoom, within the limits', () => {
  const tan = Math.tan(((FOV / 2) * Math.PI) / 180)
  assert.equal(adjustCamera({ y: 1, dist: 4 }, 100, 0).x, 0)
  const c = adjustCamera({ y: 1, dist: 4 }, 200, 10, -25)
  near(c.dist, 2)
  near(c.x, -0.25 * 2 * 2 * tan)
  near(c.y, 1 + 0.1 * 2 * 2 * tan)
  near(adjustCamera({ y: 1, dist: 4 }, 100, 0, 999).x, 0.5 * 2 * 4 * tan)
  near(adjustCamera({ y: 1, dist: 4 }, 100, 0, NaN).x, 0)
})

test('one slider darkens the floor shadow and the self-shadow alike; off or 0 means no shadow (and no shadow map)', () => {
  assert.equal(shadowLevel({ shadow: true, shadowStrength: 100 }), 1)
  assert.equal(shadowLevel({ shadow: true, shadowStrength: 50 }), 0.5)
  assert.equal(shadowLevel({ shadow: true, shadowStrength: 0 }), 0)
  assert.equal(shadowLevel({ shadow: false, shadowStrength: 100 }), 0)
  assert.equal(shadowLevel({ shadow: true, shadowStrength: 400 }), 1)
  assert.equal(shadowLevel(normLook3d({ shadowStrength: -5 })), 0)
})

test('switched-off parts: stored list, model default and limits', () => {
  assert.ok(!('hidden' in normLook3d({})), 'no list: the default of the model applies')
  assert.deepEqual(normLook3d({ hidden: [] }).hidden, [], 'an empty list shows everything')
  assert.deepEqual(normLook3d({ hidden: ['Hat', '', 'Hat', 'a\nb', 'x'.repeat(MAX_PART_CHARS + 1), 7, '#3'] as never }).hidden, ['Hat', '#3'])
  assert.equal(normLook3d({ hidden: Array.from({ length: MAX_HIDDEN_PARTS + 5 }, (_, i) => `p${i}`) }).hidden!.length, MAX_HIDDEN_PARTS)
  assert.ok(!('hidden' in normLook3d({ hidden: 'Hat' as never })))
  const parts = [
    { key: 'Body', label: 'Body', off: false },
    { key: 'Hat', label: 'Hat', off: true },
  ]
  assert.deepEqual(shownParts(parts), [true, false])
  assert.deepEqual(shownParts(parts, []), [true, true])
  assert.deepEqual(shownParts(parts, ['Body', 'gone']), [false, true])
})

test('cloth: off by default, parts as for hidden ones, heights in range and apart, live without a reload', () => {
  const cloth = (c: unknown) => normLook3d({ cloth: c } as never).cloth
  assert.ok(!('cloth' in normLook3d({})) && !('cloth' in defaultLook3d()))
  assert.deepEqual(cloth({ parts: ['Dress', '', 'Dress', 'a\nb', 7], hold: 30, free: 45 }), { parts: ['Dress'], hold: 30, free: 45 })
  assert.deepEqual(cloth({ parts: ['Dress'], hold: 60, free: 10 }), { parts: ['Dress'], hold: 60, free: 65 })
  assert.deepEqual(cloth({ parts: ['Dress'], hold: 400, free: 400 }), { parts: ['Dress'], hold: 95, free: 100 })
  assert.equal(cloth({ parts: Array.from({ length: 20 }, (_, i) => `p${i}`), hold: 30, free: 45 })!.parts.length, MAX_CLOTH_PARTS)
  for (const bad of [null, 'Dress', {}, { parts: [], hold: 30, free: 45 }, { parts: ['Dress'], hold: '30', free: 45 }, { parts: ['Dress'], hold: 30, free: NaN }]) assert.equal(cloth(bad), undefined)
  assert.equal(buildKey(normLook3d({ cloth: { parts: ['Dress'], hold: 30, free: 45 } })), buildKey(defaultLook3d()))
})

test('meshes become parts by node, and hidden ones leave the drawing layer and the framing', () => {
  const mesh = (y: number) => {
    const m = new THREE.Mesh(new THREE.BufferGeometry())
    m.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, y, 0], 3))
    return m
  }
  // Body: two materials, so a group with two meshes; the hat is a child node of the body; two nodes share a name.
  const [scene, body, skin, nails, hat, a, b] = [new THREE.Group(), new THREE.Group(), mesh(1), mesh(1), mesh(3), mesh(1), mesh(1)]
  body.add(skin, nails, hat)
  scene.add(body, a, b)
  const associations = new Map<THREE.Object3D, object>([[body, { nodes: 0 }], [skin, { meshes: 0 }], [nails, { meshes: 0 }], [hat, { nodes: 1 }], [a, { nodes: 2 }], [b, { nodes: 3 }]])
  const nodes = [{ name: 'Body', mesh: 0 }, { name: 'Hat', mesh: 1, extras: { tb_hidden: 1 } }, { name: 'Shoe', mesh: 2 }, { name: 'Shoe', mesh: 2, extras: null }]
  const parts = meshParts({ scene, parser: { json: { nodes }, associations } } as never)
  assert.deepEqual(parts.map((p) => [p.key, p.label, p.off, p.meshes.length]), [['Body', 'Body', false, 2], ['Hat', 'Hat', true, 1], ['#2', 'Shoe', false, 1], ['#3', 'Shoe', false, 1]])
  parts.forEach((p, i) => {
    p.box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, i === 1 ? 3 : 1, 1))
    p.reach = { up: i === 1 ? 3 : 1, down: 0 }
  })
  const v = { parts, box: new THREE.Box3(), reach: { up: 0, down: 0 } }
  const on = () => [skin, nails, hat, a, b].map((m) => m.layers.test(new THREE.Layers()))
  showParts(v)
  assert.deepEqual([on(), v.box.max.y, v.reach.up], [[true, true, false, true, true], 1, 1])
  showParts(v, ['Body', '#2'])
  assert.deepEqual([on(), v.box.max.y, v.reach.up], [[false, false, true, false, true], 3, 3], 'the child node stays visible')
  showParts(v, parts.map((p) => p.key))
  assert.deepEqual([on().includes(true), v.box.max.y], [false, 3], 'everything hidden keeps a usable framing')
})

test('a change made while saving is kept and stays unsaved; without one the stored look is taken', () => {
  const draft = { ...defaultLook3d(), zoom: 150 }
  const sent = JSON.stringify(draft)
  const same = afterSave(draft, sent, sent, { ...draft, zoom: 140 })
  assert.equal(same.draft.zoom, 140, 'as stored (clamped by Rust)')
  assert.equal(same.clean, JSON.stringify(same.draft))
  const changed = { ...draft, pan: 20 }
  const r = afterSave(changed, JSON.stringify(changed), sent, draft)
  assert.equal(r.draft, changed)
  assert.equal(r.clean, sent)
})

test('only bones, complete face landmarks and swinging parts need the model to be built again', () => {
  const d = defaultLook3d()
  const key = buildKey(d)
  assert.equal(buildKey({ ...d, zoom: 150, light: 'warm', smooth: 0, hidden: ['Hat'], map: { aa: 'A' } } as never), key)
  assert.equal(buildKey({ ...d, face: { eyeL: [0, 0, 0] } }), key, 'incomplete landmarks build nothing')
  assert.notEqual(buildKey({ ...d, bones: { head: 'bone_5' } }), key)
  assert.notEqual(buildKey({ ...d, face: { eyeL: [1, 0, 0], eyeR: [0, 0, 0], mouth: [0, 1, 0] } }), key)
  assert.notEqual(buildKey({ ...d, autoChains: false }), key)
  assert.notEqual(buildKey({ ...d, zones: [{ kind: 'ear', root: [0, 0, 0], tip: [0, 1, 0], size: 4 }] }), key)
})

test('swing zones: known kinds with valid points, clamped, at most MAX_ZONES; automatic chains are on unless turned off', () => {
  const zone = { kind: 'tail', root: [0, 1, 0], tip: [0, 0.5, -0.3], size: 6 }
  const zones = (z: unknown) => normLook3d({ zones: z } as never).zones
  assert.deepEqual(zones([zone]), [zone])
  assert.deepEqual(zones([{ ...zone, tip: [1e9, 0, -1e9], size: 99 }]), [{ ...zone, tip: [MAX_FACE_COORD, 0, -MAX_FACE_COORD], size: ZONE_SIZE[1] }])
  assert.equal(zones([{ ...zone, size: 0 }])[0].size, ZONE_SIZE[0])
  assert.deepEqual(zones([null, 1, {}, { ...zone, kind: 'nose' }, { ...zone, root: [0, 1] }, { ...zone, tip: [0, NaN, 0] }, { ...zone, size: '6' }]), [])
  for (const z of [undefined, null, 'x', {}]) assert.deepEqual(zones(z), [])
  assert.equal(zones(Array(50).fill(zone)).length, MAX_ZONES)
  assert.deepEqual([undefined, null, 1, false, true].map((v) => normLook3d({ autoChains: v } as never).autoChains), [true, true, true, false, true])
})

test('a vertex that is not finite is left out of the bounds', () => {
  const m = new THREE.Mesh(new THREE.BufferGeometry())
  m.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, NaN, 1, 1, 1, 2, 0, 0, Infinity, 0], 3))
  const part = { key: 'a', label: 'a', off: false, meshes: [m], box: new THREE.Box3(), reach: { up: 0, down: 0 } }
  measureParts([part])
  assert.deepEqual([part.box.min.toArray(), part.box.max.toArray()], [[0, 0, 0], [1, 2, 0]])
  assert.ok(Number.isFinite(part.reach.up + part.reach.down))
})

test('parts whose name sounds loose are suggested as cloth', async () => {
  const { looksLoose } = await import('../src/lib/look3d.ts')
  assert.deepEqual(['Long_Dress', 'スカート', 'Shirt', 'Body'].map(looksLoose), [true, true, false, false])
})
