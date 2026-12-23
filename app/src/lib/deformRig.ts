// Blender's Auto-Rig Pro keeps the bones that carry the skin apart from each other and from the `*_ref.*` helper bones,
// tied together only by constraints, which no export format keeps. This joins them into one skeleton and names its
// humanoid bones. Pure (three.js objects only), unit-tested in node (tests/deformRig.test.ts).
import type { Object3D } from 'three'
import type { HumanBone } from './humanoidMap.ts'

const under = (o: Object3D | null, top: Object3D): boolean => o !== null && (o === top || under(o.parent, top))

/**
 * For an Auto-Rig Pro skeleton: re-hangs the deform joints (each stays where it is) and returns the humanoid bones as
 * indices into `joints` (in hierarchy order, with their original names). Null for any other skeleton.
 */
export function joinDeformRig(joints: readonly (readonly [Object3D, string])[]): Partial<Record<HumanBone, number>> | null {
  const names = joints.map(([, n]) => n.replaceAll('.', '').toLowerCase())
  const at = (...wanted: string[]) => wanted.map((w) => names.indexOf(w)).find((i) => i >= 0)
  if (['rootx', 'arm_stretchl', 'forearm_stretchl'].some((n) => at(n) === undefined)) return null
  const bones: Partial<Record<HumanBone, number>> = {}
  const hang = (i: number | undefined, parent: number | undefined) => {
    if (i === undefined || parent === undefined) return
    const [o, p] = [joints[i][0], joints[parent][0]]
    if (!under(o, p) && !under(p, o)) p.attach(o)
  }
  /** Names the joint, hangs it below `parent` and returns it (or `parent`, for the next one, when there is none). */
  const bone = (name: HumanBone, i: number | undefined, parent?: number) => {
    if (i === undefined) return parent
    bones[name] = i
    hang(i, parent)
    return i
  }
  joints[0]?.[0].updateWorldMatrix(true, true)
  const hips = bone('hips', at('rootx'))
  let top = bone('spine', at('spine_01x'), hips)
  top = bone('chest', at('spine_02x'), top)
  top = bone('upperChest', at('spine_03x'), top)
  for (const extra of ['spine_04x', 'spine_05x']) {
    const i = at(extra)
    hang(i, top)
    top = i ?? top
  }
  bone('head', at('headx'), bone('neck', at('neckx'), top))
  for (const [side, s] of [['left', 'l'], ['right', 'r']] as const) {
    const shoulder = bone(`${side}Shoulder`, at(`shoulder${s}`), top)
    // The twist half starts at the joint; the other half of the same bone follows it.
    const arm = bone(`${side}UpperArm`, at(`arm_twist${s}`, `arm_stretch${s}`), shoulder)
    hang(at(`arm_stretch${s}`), arm)
    const fore = bone(`${side}LowerArm`, at(`forearm_stretch${s}`), arm)
    const hand = bone(`${side}Hand`, at(`hand${s}`), fore)
    const finger = new RegExp(`^(c_)?(thumb|index|middle|ring|pinky)\\d(_base)?${s}$`)
    names.forEach((n, i) => finger.test(n) && hang(i, hand))
    const thigh = bone(`${side}UpperLeg`, at(`thigh_twist${s}`, `thigh_stretch${s}`), hips)
    hang(at(`thigh_stretch${s}`), thigh)
    bone(`${side}Foot`, at(`foot${s}`), bone(`${side}LowerLeg`, at(`leg_stretch${s}`), thigh))
  }
  return bones
}
