// Plain rigged glTF models (format `glb`, and MMD models converted to glTF at import) have no VRM data: which skeleton
// node is which humanoid bone is guessed from the node names, and their morph targets become named expressions. Pure and without three.js, so it is unit-tested
// in node (tests/humanoidMap.test.ts); vrmPuppet.ts builds the three-vrm humanoid and expressions from the result.

/** Humanoid bones (VRM names) a skeleton is searched for: those the Pose binding moves, plus shoulders and legs. */
export const HUMAN_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
] as const
export type HumanBone = (typeof HUMAN_BONES)[number]

/** Bones without which a visible part does not move: listed as a warning in the model editor. */
export const ESSENTIAL_BONES: readonly HumanBone[] = ['head', 'leftUpperArm', 'rightUpperArm', 'leftLowerArm', 'rightLowerArm']

/** The essential bones in words, for notices about bones that were not found. */
export const BONE_LABELS: Record<string, string> = {
  head: 'head',
  leftUpperArm: 'left upper arm',
  rightUpperArm: 'right upper arm',
  leftLowerArm: 'left forearm',
  rightLowerArm: 'right forearm',
}

/** Limb names (lower case, no separators) of Mixamo/Ready Player Me, Unreal, Rigify, VRoid and 3ds Max biped skeletons. */
const LIMBS: Record<string, string> = {
  shoulder: 'Shoulder', clavicle: 'Shoulder',
  upperarm: 'UpperArm', arm: 'UpperArm',
  lowerarm: 'LowerArm', forearm: 'LowerArm',
  hand: 'Hand',
  upperleg: 'UpperLeg', upleg: 'UpperLeg', thigh: 'UpperLeg',
  lowerleg: 'LowerLeg', leg: 'LowerLeg', calf: 'LowerLeg', shin: 'LowerLeg',
  foot: 'Foot',
  // MMD's English names (arm_L, elbow_L, wrist_L; leg_L, knee_L, ankle_L: there `leg` is the thigh, see resolveHumanoid).
  elbow: 'LowerArm', wrist: 'Hand', knee: 'LowerLeg', ankle: 'Foot',
  // Daz (Genesis): upper arm, forearm and thigh are a bend and a twist bone; the first in the hierarchy carries the other.
  collar: 'Shoulder',
  shldr: 'UpperArm', shldrbend: 'UpperArm', shldrtwist: 'UpperArm', forearmbend: 'LowerArm',
  thighbend: 'UpperLeg', thightwist: 'UpperLeg',
}
/** MMD's standard Japanese bone names; `センター` (centre) stands for the hips, the parent of upper and lower body. */
const MMD: Record<string, HumanBone> = {
  センター: 'hips', 上半身: 'spine', 上半身2: 'chest', 上半身3: 'upperChest', 首: 'neck', 頭: 'head',
  左肩: 'leftShoulder', 左腕: 'leftUpperArm', 左ひじ: 'leftLowerArm', 左手首: 'leftHand',
  右肩: 'rightShoulder', 右腕: 'rightUpperArm', 右ひじ: 'rightLowerArm', 右手首: 'rightHand',
  左足: 'leftUpperLeg', 左ひざ: 'leftLowerLeg', 左足首: 'leftFoot', 右足: 'rightUpperLeg', 右ひざ: 'rightLowerLeg', 右足首: 'rightFoot',
}
const CENTER: Record<string, HumanBone> = { hips: 'hips', hip: 'hips', pelvis: 'hips', chest: 'chest', upperchest: 'upperChest', head: 'head',
  chestlower: 'chest', chestupper: 'upperChest' }
/** Rigify deform bones: `DEF-spine` is the hips, `.001` the spine ... `.004` the neck, `.006` the head. */
const RIGIFY_SPINE: (HumanBone | undefined)[] = ['hips', 'spine', 'chest', 'upperChest', 'neck', undefined, 'head']

/**
 * A node name split into side, base word and trailing number: namespaces (`mixamorig:`, `Armature|`) and the prefixes
 * `mixamorig1`, `CC_Base_` (Character Creator), `J_Bip_`, `Bip01 `/`Bip001 ` (3ds Max Biped), `Character1_` (HumanIK) and `DEF-` are dropped; the side comes from a `Left`/`Right` or `L`/`R` prefix or
 * suffix (`LeftArm`, `L_Arm`, Daz's `lForeArm`, `upperarm_l`, `upper_arm.L`, `ArmLeft`); case and separators are ignored.
 */
export function parseBoneName(name: string): { side: 'left' | 'right' | null; word: string; num: number; rigify: boolean } {
  let n = name.replace(/^.*[:|]/, '').trim()
  n = n.replace(/^mixamorig\d*[_]?/i, '').replace(/^CC_Base_/i, '').replace(/^bip0*1[\s_]/i, '').replace(/^J_Bip_/i, '').replace(/^Character\d*_/i, '')
  const rigify = /^DEF[-_]/i.test(n)
  if (rigify) n = n.slice(4)
  let side: 'left' | 'right' | null = null
  const set = (s: string) => (side = /^l/i.test(s) ? 'left' : 'right')
  let m: RegExpMatchArray | null
  if ((m = n.match(/^(left|right)[\s_.-]?(.+)$/i)) || (m = n.match(/^([lr])[\s_.-](.+)$/i)) || (m = n.match(/^([lr])([A-Z].+)$/))) {
    set(m[1])
    n = m[2]
  } else if ((m = n.match(/^(.+?)[\s_.-]([lr]|left|right)(?=$|[\s_.-]\d+$)(.*)$/i)) || (m = n.match(/^(.+?)(left|right)()$/i))) {
    set(m[2])
    n = m[1] + m[3]
  } else if ((m = n.match(/^c[_\s](.+)$/i))) n = m[1] // VRoid centre bones: J_Bip_C_Hips
  const base = n.toLowerCase().replace(/[\s_.-]/g, '')
  const d = base.match(/^(.*?)(\d*)$/)!
  return { side, word: d[1], num: d[2] ? Number(d[2]) : 0, rigify }
}

/**
 * Humanoid bone -> node name, guessed from the skeleton's node names (in hierarchy order: the first match wins).
 * Spine segments are taken in the order of their numbers: Mixamo `Spine, Spine1, Spine2` and Unreal `spine_01 ..
 * spine_03` both become spine, chest, upperChest unless the model names chest and upper chest itself (VRoid). Bones
 * with a number (twist segments, fingers) are not taken for a limb. MMD models: the Japanese standard names exactly
 * (`MMD`; `左足D` or `左足ＩＫ` are other bones), or the English ones (`center` as the hips if there is no hips bone,
 * `upper body`, `upper body2` as spine segments, `leg_L` as the thigh when the skeleton has a `knee_L`).
 */
export function resolveHumanoid(names: readonly string[]): Partial<Record<HumanBone, string>> {
  const out: Partial<Record<HumanBone, string>> = {}
  const take = (b: HumanBone, n: string) => (out[b] ??= n)
  const spines: [number, string][] = []
  const necks: [number, string][] = []
  const parsed = names.map(parseBoneName)
  const mmdLegs = parsed.some((p) => p.side && p.word === 'knee')
  let centre: string | undefined
  for (const [i, name] of names.entries()) {
    const mmd = MMD[name.trim()]
    if (mmd) {
      take(mmd, name)
      continue
    }
    const { side, word, num, rigify } = parsed[i]
    if (rigify && !side && word === 'spine') {
      const b = RIGIFY_SPINE[num]
      if (b) take(b, name)
    } else if (side) {
      const limb = mmdLegs && word === 'leg' ? 'UpperLeg' : LIMBS[word]
      if (limb && num === 0) take(`${side}${limb}` as HumanBone, name)
    } else if (word === 'spine' || word === 'upperbody') spines.push([num, name])
    else if (word === 'abdomenlower' || word === 'abdomenupper' || word === 'waist') spines.push([word === 'abdomenupper' ? 1 : 0, name])
    else if (word === 'center' && num === 0) centre ??= name
    else if (word === 'neck' || word === 'necklower' || word === 'necktwist') necks.push([num, name])
    else if (CENTER[word] && num === 0) take(CENTER[word], name)
  }
  const order = (a: [number, string], b: [number, string]) => a[0] - b[0]
  const spineBones = (['spine', 'chest', 'upperChest'] as const).filter((b) => !out[b] || b === 'spine')
  spines.sort(order).forEach(([, n], i) => spineBones[i] && take(spineBones[i], n))
  if (necks.length) take('neck', necks.sort(order)[0][1])
  if (centre) take('hips', centre)
  return out
}

/**
 * Morph targets grouped by name across meshes: a model's head, teeth and eyes often each have a `jawOpen` or
 * `Fcl_MTH_A`, which must move together. `dicts[i]` is mesh i's morphTargetDictionary (name -> index); the result keeps
 * the order in which names first appear.
 */
export function groupMorphs(dicts: readonly (Record<string, number> | undefined)[]): Map<string, { mesh: number; index: number }[]> {
  const out = new Map<string, { mesh: number; index: number }[]>()
  dicts.forEach((d, mesh) => {
    for (const [name, index] of Object.entries(d ?? {})) {
      const list = out.get(name) ?? []
      list.push({ mesh, index })
      out.set(name, list)
    }
  })
  return out
}
