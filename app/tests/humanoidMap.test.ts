import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { ESSENTIAL_BONES, groupMorphs, parseBoneName, resolveHumanoid } from '../src/lib/humanoidMap.ts'
import { autoMap } from '../src/lib/look3d.ts'
import { ARM_DOWN, armRestDown } from '../src/lib/pose3d.ts'
import { glbVrm } from '../src/lib/vrmPuppet.ts'

const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

const ARMS = ['leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand'] as const
const resolved = (names: string[], bones: readonly string[]) => {
  const r = resolveHumanoid(names) as Record<string, string | undefined>
  return bones.map((b) => r[b])
}

test('Mixamo names with any namespace prefix', () => {
  for (const ns of ['mixamorig:', 'mixamorig1:', 'mixamorig9:', 'mixamorig', 'Armature|mixamorig:']) {
    const names = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandIndex1', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot'].map((n) => ns + n)
    const r = resolveHumanoid(names)
    assert.deepEqual(
      [r.hips, r.spine, r.chest, r.upperChest, r.neck, r.head, r.leftShoulder, r.leftUpperArm, r.leftLowerArm, r.leftHand, r.rightUpperArm, r.leftUpperLeg, r.leftLowerLeg, r.leftFoot],
      ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'LeftUpLeg', 'LeftLeg', 'LeftFoot'].map((n) => ns + n),
      ns,
    )
  }
})

test('Ready Player Me / Avaturn use the Mixamo names without a prefix', () => {
  assert.deepEqual(resolved(['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand'], ARMS), [
    'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand',
  ])
})

test('VRoid / Unity names (J_Bip_C/L/R_)', () => {
  const names = ['Root', 'J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'J_Bip_C_Neck', 'J_Bip_C_Head', 'J_Adj_L_FaceEye',
    'J_Bip_L_Shoulder', 'J_Bip_L_UpperArm', 'J_Bip_L_LowerArm', 'J_Bip_L_Hand', 'J_Bip_R_UpperArm', 'J_Bip_R_LowerArm', 'J_Bip_R_Hand', 'J_Sec_L_Bust1', 'J_Bip_L_UpperLeg']
  const r = resolveHumanoid(names)
  assert.deepEqual([r.hips, r.spine, r.chest, r.upperChest, r.neck, r.head], ['J_Bip_C_Hips', 'J_Bip_C_Spine', 'J_Bip_C_Chest', 'J_Bip_C_UpperChest', 'J_Bip_C_Neck', 'J_Bip_C_Head'])
  assert.deepEqual(resolved(names, ARMS), ['J_Bip_L_UpperArm', 'J_Bip_L_LowerArm', 'J_Bip_L_Hand', 'J_Bip_R_UpperArm', 'J_Bip_R_LowerArm', 'J_Bip_R_Hand'])
  assert.equal(r.leftShoulder, 'J_Bip_L_Shoulder')
  assert.equal(r.leftUpperLeg, 'J_Bip_L_UpperLeg')
})

test('Unreal mannequin names (_l/_r suffix, numbered spine); twist bones are not limbs', () => {
  const names = ['root', 'pelvis', 'spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'upperarm_l', 'upperarm_twist_01_l', 'lowerarm_l', 'hand_l',
    'upperarm_r', 'lowerarm_r', 'hand_r', 'neck_01', 'head', 'thigh_l', 'calf_l', 'foot_l']
  const r = resolveHumanoid(names)
  assert.deepEqual([r.hips, r.spine, r.chest, r.upperChest, r.neck, r.head], ['pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'head'])
  assert.deepEqual(resolved(names, ARMS), ['upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r'])
  assert.deepEqual([r.leftShoulder, r.leftUpperLeg, r.leftLowerLeg, r.leftFoot], ['clavicle_l', 'thigh_l', 'calf_l', 'foot_l'])
})

test('Daz Genesis names: bend and twist halves, abdomen and chest segments, with a side prefix or suffix', () => {
  const side = (n: string, s: 'l' | 'r', suffix: boolean) => (suffix ? `${n}.${s}` : s + n)
  // Genesis 8 (lShldrBend), its Blender rig (.l/.r, where the twist half carries the forearm) and Genesis 2 (lShldr).
  const rigs: [boolean, string, string, string, string][] = [
    [false, 'ShldrBend', 'ShldrTwist', 'ThighBend', 'ThighTwist'],
    [true, 'ShldrTwist', 'ShldrBend', 'ThighTwist', 'ThighBend'],
    [false, 'Shldr', 'EyeUpperOuter', 'Thigh', 'BigToe'],
  ]
  for (const [suffix, upper, other, thigh, thigh2] of rigs) {
    const fore = upper === 'Shldr' ? ['ForeArm'] : ['ForearmBend', 'ForearmTwist']
    const limb = (s: 'l' | 'r', ...n: string[]) => n.map((x) => side(x, s, suffix))
    const names = ['Root', 'hipOuter', 'hip', 'pelvis', ...limb('l', thigh, thigh2, 'Shin', 'Foot', 'SmallToe1'), ...limb('r', thigh, thigh2, 'Shin', 'Foot'),
      'abdomenLower', 'abdomenUpper', 'chestLower', 'chestUpper',
      ...limb('l', 'Collar', upper), 'ShldrRootOrientation.l', ...limb('l', ...fore), 'lHandCor', ...limb('l', 'Hand', 'Thumb1', 'Carpal1', 'Index1', other),
      ...limb('r', 'Collar', upper, ...fore), 'rHandCor', ...limb('r', 'Hand', 'Thumb1', other), 'neckLower', 'neckUpper', 'head', 'lowerJaw', 'upperFaceRig', 'BrowInner.l', 'LipLowerInner.l']
    const r = resolveHumanoid(names)
    assert.deepEqual([r.hips, r.spine, r.chest, r.neck, r.head], ['hip', 'abdomenLower', 'chestLower', 'neckLower', 'head'])
    assert.equal(r.upperChest, 'chestUpper')
    assert.deepEqual(resolved(names, ARMS), [...limb('l', upper, fore[0], 'Hand'), ...limb('r', upper, fore[0], 'Hand')])
    assert.deepEqual(resolved(names, ['leftShoulder', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg']), [...limb('l', 'Collar', thigh, 'Shin', 'Foot'), ...limb('r', thigh)])
  }
})

test('Character Creator names (CC_Base_)', () => {
  const names = ['BoneRoot', 'Hip', 'Pelvis', 'L_Thigh', 'L_Calf', 'L_Foot', 'L_ThighTwist01', 'Waist', 'Spine01', 'Spine02', 'NeckTwist01', 'NeckTwist02', 'Head',
    'L_Clavicle', 'L_Upperarm', 'L_UpperarmTwist01', 'L_Forearm', 'L_ForearmTwist01', 'L_Hand', 'L_Mid1', 'R_Clavicle', 'R_Upperarm', 'R_Forearm', 'R_Hand'].map((n) => `CC_Base_${n}`)
  const r = resolveHumanoid(names)
  assert.deepEqual([r.hips, r.spine, r.chest, r.upperChest, r.neck, r.head], ['Hip', 'Waist', 'Spine01', 'Spine02', 'NeckTwist01', 'Head'].map((n) => `CC_Base_${n}`))
  assert.deepEqual(resolved(names, ARMS), ['L_Upperarm', 'L_Forearm', 'L_Hand', 'R_Upperarm', 'R_Forearm', 'R_Hand'].map((n) => `CC_Base_${n}`))
})

test('Blender Rigify deform bones (DEF-, .L/.R, numbered segments)', () => {
  const names = ['DEF-spine', 'DEF-spine.001', 'DEF-spine.002', 'DEF-spine.003', 'DEF-spine.004', 'DEF-spine.005', 'DEF-spine.006',
    'DEF-shoulder.L', 'DEF-upper_arm.L', 'DEF-upper_arm.L.001', 'DEF-forearm.L', 'DEF-forearm.L.001', 'DEF-hand.L',
    'DEF-upper_arm.R', 'DEF-forearm.R', 'DEF-hand.R', 'DEF-thigh.L', 'DEF-shin.L', 'DEF-foot.L']
  const r = resolveHumanoid(names)
  assert.deepEqual([r.hips, r.spine, r.chest, r.upperChest, r.neck, r.head], ['DEF-spine', 'DEF-spine.001', 'DEF-spine.002', 'DEF-spine.003', 'DEF-spine.004', 'DEF-spine.006'])
  assert.deepEqual(resolved(names, ARMS), ['DEF-upper_arm.L', 'DEF-forearm.L', 'DEF-hand.L', 'DEF-upper_arm.R', 'DEF-forearm.R', 'DEF-hand.R'])
  assert.deepEqual([r.leftShoulder, r.leftUpperLeg, r.leftLowerLeg, r.leftFoot], ['DEF-shoulder.L', 'DEF-thigh.L', 'DEF-shin.L', 'DEF-foot.L'])
})

test('FBX skeletons: 3ds Max Biped (Bip01, Bip001) and Maya HumanIK (Character1_)', () => {
  const LIMBS = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot'] as const
  for (const p of ['Bip01 ', 'Bip001 ', 'bip001_']) {
    const names = ['Pelvis', 'Spine', 'Spine1', 'Neck', 'Head', 'L Clavicle', 'L UpperArm', 'L Forearm', 'L Hand', 'R UpperArm', 'R Forearm', 'R Hand', 'L Thigh', 'L Calf', 'L Foot', 'L Finger0'].map((n) => p + n)
    assert.deepEqual(resolved([p.trim(), ...names], LIMBS), names.slice(0, 15), p)
  }
  for (const p of ['Character1_', 'Character_', 'ns:Character2_']) {
    const names = ['Hips', 'Spine', 'Spine1', 'Neck', 'Head', 'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand', 'RightArm', 'RightForeArm', 'RightHand', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftHandIndex1'].map((n) => p + n)
    assert.deepEqual(resolved([p + 'Reference', ...names], LIMBS), names.slice(0, 15), p)
  }
})

test('generic Left/Right and L/R prefixes and suffixes, any case and separator', () => {
  for (const [l, r] of [
    ['Left_UpperArm', 'Right_UpperArm'],
    ['L_UpperArm', 'R_UpperArm'],
    ['l upperarm', 'r upperarm'],
    ['UpperArm_L', 'UpperArm_R'],
    ['upperArm.l', 'upperArm.r'],
    ['UpperArm-Left', 'UpperArm-Right'],
    ['UpperArmLeft', 'UpperArmRight'],
    ['Bip01 L UpperArm', 'Bip01 R UpperArm'],
    ['ARMATURE:LEFTARM', 'ARMATURE:RIGHTARM'],
  ]) {
    const m = resolveHumanoid([l, r])
    assert.deepEqual([m.leftUpperArm, m.rightUpperArm], [l, r], l)
  }
  assert.deepEqual(parseBoneName('mixamorig:LeftForeArm'), { side: 'left', word: 'forearm', num: 0, rigify: false })
  assert.deepEqual(parseBoneName('DEF-upper_arm.R.001'), { side: 'right', word: 'upperarm', num: 1, rigify: true })
  // A limb without a side, fingers, eyes and the end bones are nothing; the first match in hierarchy order wins.
  assert.deepEqual(resolveHumanoid(['Arm', 'LeftHandIndex1', 'LeftEye', 'HeadTop_End', 'Highlight']), {})
  assert.equal(resolveHumanoid(['Head', 'head']).head, 'Head')
})

test('missing essential bones are what the editor warns about', () => {
  const r = resolveHumanoid(['Hips', 'Spine', 'Head', 'LeftArm'])
  assert.deepEqual(ESSENTIAL_BONES.filter((b) => !r[b]), ['rightUpperArm', 'leftLowerArm', 'rightLowerArm'])
})

test('arm rest angle: T-pose, A-pose and hanging arms all end ARM_DOWN below the horizontal', () => {
  // Left arm (-1) points to +x, right arm (+1) to -x in the front view of a model facing +z.
  near(armRestDown(1, 0, -1), ARM_DOWN)
  near(armRestDown(-1, 0, 1), ARM_DOWN)
  near(armRestDown(Math.SQRT1_2, -Math.SQRT1_2, -1), ARM_DOWN - Math.PI / 4)
  near(armRestDown(-0.3, -0.3, 1), ARM_DOWN - Math.PI / 4)
  near(armRestDown(0, -1, -1), ARM_DOWN - Math.PI / 2, 1e-12) // already hanging straight down: lifted a little
  near(armRestDown(0.5, 0.5, -1), ARM_DOWN + Math.PI / 4) // raised arms come down further
  // No direction (bones on top of each other) or garbage: as a T-pose.
  assert.equal(armRestDown(0, 0, 1), ARM_DOWN)
  assert.equal(armRestDown(NaN, 1, 1), ARM_DOWN)
  // The arm gestures start from that pose: added on top, in the same limits (pose3d.armIn) for both.
})

test('morph targets of the same name on several meshes become one expression', () => {
  const g = groupMorphs([{ jawOpen: 0, eyeBlinkLeft: 1 }, undefined, { jawOpen: 3 }, {}])
  assert.deepEqual([...g.keys()], ['jawOpen', 'eyeBlinkLeft'])
  assert.deepEqual(g.get('jawOpen'), [{ mesh: 0, index: 0 }, { mesh: 2, index: 3 }])
  assert.deepEqual(g.get('eyeBlinkLeft'), [{ mesh: 0, index: 1 }])
})

test('autoMap: Daz FACS, Character Creator, MetaHuman and game-rip morph names', () => {
  const pick = (names: string[]) => { const m = autoMap(names); return [m.aa, m.ih, m.ee, m.oh, m.ou, m.blink] }
  const daz = ['vAA', 'vIY', 'vEH', 'vOW', 'vUW', 'EyeBlink'].map((n) => `facs_ctrl_${n}`)
  assert.deepEqual(pick(['Mouth Open Wide', 'facs_bs_MouthFunnel_div2', 'facs_jnt_JawOpen', 'facs_ctrl_vIH', 'facs_ctrl_vEE', ...daz]), daz)
  assert.deepEqual(pick(['V_Open', 'V_Explosive', 'V_Wide', 'V_Tight_O', 'V_Tight', 'Eye_Blink', 'Eye_Blink_L']), ['V_Open', 'V_Wide', null, 'V_Tight_O', 'V_Tight', 'Eye_Blink'])
  assert.deepEqual(pick(['CTRL_expressions_jawOpen', 'CTRL_expressions_eyeBlinkL'])[0], 'CTRL_expressions_jawOpen')
  assert.deepEqual(pick(['Fac_Mth_AaTalk', 'Fac_Mth_Aa1', 'Fac_Mth_Ii', 'Fac_Mth_UuOo', 'Fac_Mth_Uu', 'Fac_Mth_Ee', 'Fac_Eye_Close']), ['Fac_Mth_Aa1', 'Fac_Mth_Ii', 'Fac_Mth_Ee', 'Fac_Mth_UuOo', 'Fac_Mth_Uu', 'Fac_Eye_Close'])
  assert.deepEqual(pick(['Aa', 'A', 'E', 'I', 'O', 'U', 'E_Close_R', 'E_Close']), ['Aa', 'I', 'E', 'O', 'U', 'E_Close'])
  const presets = autoMap(['Preset: Angry_02', 'Preset: Angry_01', 'Preset: Sad_01'])
  assert.deepEqual([presets.angry, presets.sad, presets.happy], ['Preset: Angry_01', 'Preset: Sad_01', null])
})

test('autoMap: VRoid Fcl_ morphs, Oculus visemes and the 1:1 ARKit names', () => {
  const vroid = autoMap(['Fcl_ALL_Neutral', 'Fcl_ALL_Angry', 'Fcl_ALL_Joy', 'Fcl_ALL_Sorrow', 'Fcl_ALL_Surprised', 'Fcl_EYE_Close', 'Fcl_MTH_A', 'Fcl_MTH_I', 'Fcl_MTH_U', 'Fcl_MTH_E', 'Fcl_MTH_O'])
  assert.deepEqual(
    [vroid.aa, vroid.ih, vroid.ee, vroid.oh, vroid.ou, vroid.blink, vroid.happy, vroid.sad, vroid.angry, vroid.surprised],
    ['Fcl_MTH_A', 'Fcl_MTH_I', 'Fcl_MTH_E', 'Fcl_MTH_O', 'Fcl_MTH_U', 'Fcl_EYE_Close', 'Fcl_ALL_Joy', 'Fcl_ALL_Sorrow', 'Fcl_ALL_Angry', 'Fcl_ALL_Surprised'],
  )
  const arkit = autoMap(['jawOpen', 'mouthFunnel', 'mouthPucker', 'mouthSmileLeft', 'mouthSmileRight', 'eyeBlinkLeft', 'eyeBlinkRight'])
  assert.deepEqual([arkit.aa, arkit.oh, arkit.ou, arkit.happy, arkit.blink], ['jawOpen', 'mouthFunnel', 'mouthPucker', null, null])
  // Morph targets named with their mesh in front (exported VRoid models): the part after the last dot.
  const prefixed = autoMap(['Face_Blendshape.Fcl_MTH_A', 'Face_Blendshape.Fcl_ALL_Joy', 'Body.Fcl_EYE_Close'])
  assert.deepEqual([prefixed.aa, prefixed.happy, prefixed.blink], ['Face_Blendshape.Fcl_MTH_A', 'Face_Blendshape.Fcl_ALL_Joy', 'Body.Fcl_EYE_Close'])
  assert.equal(autoMap(['Face.aa', 'aa']).aa, 'aa')
  // The exact VRM preset and the viseme still come first.
  assert.equal(autoMap(['Fcl_MTH_A', 'aa']).aa, 'aa')
  assert.equal(autoMap(['mouthFunnel', 'viseme_O']).oh, 'viseme_O')
})

/**
 * A small rigged GLB as Mixamo names it, in an A-pose: hips > spine > head, left and right arm at 45 degrees down
 * with forearms, a skinned triangle on two meshes (body and teeth) that both have the morph target `jawOpen`.
 */
function riggedGlb(): ArrayBuffer {
  const f32 = (a: number[]) => new Uint8Array(new Float32Array(a).buffer)
  const parts = [
    f32([0, 1, 0, 0.1, 1, 0, 0, 1.1, 0]), // positions
    f32([0, 0, 0.05, 0, 0, 0.05, 0, 0, 0.05]), // morph target: forward
    new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), // joints
    f32([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]), // weights
    new Uint8Array(new Uint16Array([0, 1, 2, 0]).buffer), // indices (+ padding)
  ]
  const views = []
  let off = 0
  for (const p of parts) {
    views.push({ buffer: 0, byteOffset: off, byteLength: p.length })
    off += p.length
  }
  const bin = new Uint8Array(off)
  let o = 0
  for (const p of parts) {
    bin.set(p, o)
    o += p.length
  }
  views[4].byteLength = 6
  const prim = { attributes: { POSITION: 0, JOINTS_0: 2, WEIGHTS_0: 3 }, indices: 4, targets: [{ POSITION: 1 }] }
  const d = Math.SQRT1_2 * 0.25
  const gltf = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1, 2] }],
    nodes: [
      { name: 'Body', mesh: 0, skin: 0 },
      { name: 'Teeth', mesh: 1, skin: 0 },
      { name: 'mixamorig:Hips', translation: [0, 1, 0], children: [3] },
      { name: 'mixamorig:Spine', translation: [0, 0.2, 0], children: [4, 5, 7] },
      { name: 'mixamorig:Head', translation: [0, 0.3, 0] },
      { name: 'mixamorig:LeftArm', translation: [0.15, 0.2, 0], children: [6] },
      { name: 'mixamorig:LeftForeArm', translation: [d, -d, 0] },
      { name: 'mixamorig:RightArm', translation: [-0.15, 0.2, 0], children: [8] },
      { name: 'mixamorig:RightForeArm', translation: [-d, -d, 0] },
    ],
    skins: [{ joints: [2, 3, 4, 5, 6, 7, 8] }],
    meshes: [
      { primitives: [prim], extras: { targetNames: ['jawOpen'] } },
      { primitives: [prim], extras: { targetNames: ['jawOpen'] } },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 1, 0], max: [0.1, 1.1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0.05], max: [0, 0, 0.05] },
      { bufferView: 2, componentType: 5121, count: 3, type: 'VEC4' },
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC4' },
      { bufferView: 4, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  }
  let json = new TextEncoder().encode(JSON.stringify(gltf))
  const pad = (b: Uint8Array, v: number) => {
    const out = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(v)
    out.set(b)
    return out
  }
  json = pad(json, 0x20)
  const b = pad(bin, 0)
  const total = 12 + 8 + json.length + 8 + b.length
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  out.set(new TextEncoder().encode('glTF'), 0)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, total, true)
  dv.setUint32(12, json.length, true)
  out.set(new TextEncoder().encode('JSON'), 16)
  out.set(json, 20)
  dv.setUint32(20 + json.length, b.length, true)
  out.set(new TextEncoder().encode('BIN\0'), 24 + json.length)
  out.set(b, 28 + json.length)
  return out.buffer
}

test('a plain rigged GLB becomes a VRM: humanoid from the bone names, grouped morph expressions, measured arm pose', async () => {
  const gltf = await new GLTFLoader().parseAsync(riggedGlb(), '')
  assert.equal(gltf.userData.vrm, undefined)
  const { vrm, missing } = glbVrm(gltf)
  // Original names (with the colon GLTFLoader drops from object names) were matched.
  const raw = (b: Parameters<typeof vrm.humanoid.getRawBoneNode>[0]) => vrm.humanoid.getRawBoneNode(b)?.name
  assert.deepEqual([raw('hips'), raw('spine'), raw('head'), raw('leftUpperArm'), raw('rightLowerArm')], ['mixamorigHips', 'mixamorigSpine', 'mixamorigHead', 'mixamorigLeftArm', 'mixamorigRightForeArm'])
  assert.deepEqual(missing, [])
  // One expression for both meshes.
  const em = vrm.expressionManager!
  assert.deepEqual(Object.keys(em.expressionMap), ['jawOpen'])
  assert.equal(em.getExpression('jawOpen')!.binds.length, 2)
  em.setValue('jawOpen', 0.6)
  vrm.update(0)
  const meshes: THREE.Mesh[] = []
  gltf.scene.traverse((o) => void ((o as THREE.Mesh).isMesh && meshes.push(o as THREE.Mesh)))
  assert.deepEqual(meshes.map((m) => m.morphTargetInfluences![0]), [0.6, 0.6])
  // The A-pose arm (45 degrees down) needs ARM_DOWN - 45 degrees; turning the normalized bone by it moves the raw bone.
  const a = vrm.humanoid.getRawBoneNode('leftUpperArm')!.getWorldPosition(new THREE.Vector3())
  const b = vrm.humanoid.getRawBoneNode('leftLowerArm')!.getWorldPosition(new THREE.Vector3())
  const down = armRestDown(b.x - a.x, b.y - a.y, -1)
  near(down, ARM_DOWN - Math.PI / 4, 1e-6)
  vrm.humanoid.getNormalizedBoneNode('leftUpperArm')!.rotation.z = -down
  vrm.update(0)
  vrm.scene.updateMatrixWorld(true)
  const e = vrm.humanoid.getRawBoneNode('leftLowerArm')!.getWorldPosition(new THREE.Vector3()).sub(a)
  near(Math.atan2(-e.y, e.x), ARM_DOWN, 1e-6) // hangs ARM_DOWN below the horizontal, like a VRM
  // The head moves through the normalized bone too; the scene keeps the normalized rig.
  vrm.humanoid.getNormalizedBoneNode('head')!.rotation.z = 0.2
  vrm.update(0)
  near(vrm.humanoid.getRawBoneNode('head')!.rotation.z, 0.2, 1e-6)
  assert.ok(gltf.scene.children.includes(vrm.humanoid.normalizedHumanBonesRoot))
})

test('a skeleton with unknown names loads; the essential bones are listed and nothing moves', async () => {
  const bytes = new Uint8Array(riggedGlb())
  // Rename the bones in the JSON chunk (same length keeps the GLB valid).
  const len = new DataView(bytes.buffer).getUint32(12, true)
  const text = new TextDecoder().decode(bytes.subarray(20, 20 + len))
  const renamed = text.replaceAll('mixamorig:', 'xxxxxxxxx:').replaceAll(':LeftArm"', ':BoneA01"').replaceAll(':RightArm"', ':BoneB01X"').replaceAll(':Head"', ':Skul"')
  assert.equal(renamed.length, text.length)
  bytes.set(new TextEncoder().encode(renamed), 20)
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer, '')
  const { vrm, missing } = glbVrm(gltf)
  assert.deepEqual(missing, ['head', 'leftUpperArm', 'rightUpperArm'])
  assert.equal(vrm.humanoid.getNormalizedBoneNode('head'), null)
  assert.ok(vrm.humanoid.getNormalizedBoneNode('hips'), 'xxxxxxxxx:Hips still has a known base name')
  vrm.update(0) // no throw without the bones
})

test('MMD standard bone names, Japanese and English', () => {
  const jp = ['全ての親', 'センター', 'グルーブ', '上半身', '上半身2', '首', '頭', '左肩', '左腕', '左腕捩', '左ひじ', '左手首', '右肩', '右腕', '右ひじ', '右手首', '下半身', '左足', '左ひざ', '左足首', '左足D', '左足ＩＫ', '右足', '右ひざ', '右足首']
  const r = resolveHumanoid(jp)
  assert.deepEqual(
    [r.hips, r.spine, r.chest, r.neck, r.head, r.leftShoulder, r.leftUpperArm, r.leftLowerArm, r.leftHand, r.rightLowerArm, r.leftUpperLeg, r.leftLowerLeg, r.leftFoot, r.rightFoot],
    ['センター', '上半身', '上半身2', '首', '頭', '左肩', '左腕', '左ひじ', '左手首', '右ひじ', '左足', '左ひざ', '左足首', '右足首'],
  )
  assert.equal(r.upperChest, undefined)
  const en = ['center', 'upper body', 'upper body2', 'neck', 'head', 'shoulder_L', 'arm_L', 'elbow_L', 'wrist_L', 'arm_R', 'elbow_R', 'lower body', 'leg_L', 'knee_L', 'ankle_L']
  const e = resolveHumanoid(en)
  assert.deepEqual(
    [e.hips, e.spine, e.chest, e.neck, e.head, e.leftShoulder, e.leftUpperArm, e.leftLowerArm, e.leftHand, e.rightLowerArm, e.leftUpperLeg, e.leftLowerLeg, e.leftFoot],
    ['center', 'upper body', 'upper body2', 'neck', 'head', 'shoulder_L', 'arm_L', 'elbow_L', 'wrist_L', 'elbow_R', 'leg_L', 'knee_L', 'ankle_L'],
  )
  // A skeleton with real hips keeps them; without knees `leg` stays the lower leg (Mixamo).
  assert.equal(resolveHumanoid(['Center', 'Hips']).hips, 'Hips')
  assert.equal(resolveHumanoid(['LeftUpLeg', 'LeftLeg']).leftLowerLeg, 'LeftLeg')
})

test('the converted MMD test figure (src-tauri pmx.rs) binds its bones and morphs and faces the camera', async () => {
  // Written by the Rust test pmx::tests::ts_fixture_is_current, which also checks it is current.
  const bytes = readFileSync(new URL('./fixtures/mmd-figure.glb', import.meta.url))
  const gltf = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '')
  const { vrm, missing } = glbVrm(gltf)
  assert.deepEqual(missing, [])
  const raw = (b: Parameters<typeof vrm.humanoid.getRawBoneNode>[0]) => vrm.humanoid.getRawBoneNode(b)!
  assert.equal(raw('hips').name, 'センター')
  assert.equal(raw('leftLowerArm').name, '左ひじ')
  // Morphs become expressions, one per name over every mesh that has it; autoMap finds the standard names.
  const names = Object.keys(vrm.expressionManager!.expressionMap)
  const auto = autoMap(names)
  assert.deepEqual([auto.aa, auto.ih, auto.ou, auto.ee, auto.oh, auto.blink, auto.happy, auto.angry], ['あ', 'い', 'う', 'え', 'お', 'まばたき', '笑い', '怒り'])
  assert.equal(vrm.expressionManager!.getExpression('怒り')!.binds.length, 2, 'head and eyes')
  // Left arm at +x, toes towards +z (the camera); A-pose arms (45 degrees down) are measured from the bones.
  vrm.scene.updateMatrixWorld(true)
  const at = (b: Parameters<typeof raw>[0]) => raw(b).getWorldPosition(new THREE.Vector3())
  assert.ok(at('leftUpperArm').x > 0.1 && at('rightUpperArm').x < -0.1)
  const toe = gltf.scene.getObjectByName('左つま先')!.getWorldPosition(new THREE.Vector3())
  assert.ok(toe.z > 0.1 && toe.z > at('leftFoot').z, `toes at z ${toe.z}`)
  const [a, b] = [at('leftUpperArm'), at('leftLowerArm')]
  near(armRestDown(b.x - a.x, b.y - a.y, -1), ARM_DOWN - Math.PI / 4, 1e-6)
  // Metres: the head bone at 16 MMD units of 8 cm.
  near(at('head').y, 1.28, 1e-5)
})
