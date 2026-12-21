import assert from 'node:assert/strict'
import { test } from 'node:test'
import { jointKeys, shapeHumanoid, type Joint } from '../src/lib/humanoidShape.ts'

type P = [number, number, number]
interface Opts {
  /** Arm angle below the horizontal, degrees: 0 T-pose, 40 A-pose, 80 hanging. */
  pose?: number
  fingers?: number
  tail?: boolean
  ears?: boolean
  headEnd?: boolean
  armature?: boolean
  clavicles?: boolean
  scale?: number
  mirror?: boolean
}

/**
 * A made-up humanoid skeleton (metres, y up, facing +z, its left at +x) with generic names `bone_N` in creation order,
 * as auto-riggers name them. Returns the joints and, for checking, which joint is which part.
 */
function figure(o: Opts = {}) {
  const joints: Joint[] = []
  const names: string[] = []
  const part: Record<string, number> = {}
  const s = o.scale ?? 1
  const add = (parent: number, p: P, as?: string) => {
    const i = joints.length
    joints.push({ parent, pos: [(o.mirror ? -p[0] : p[0]) * s, p[1] * s, p[2] * s] })
    names.push(`bone_${i}`)
    if (as) part[as] = i
    return i
  }
  const root = o.armature ? add(-1, [0, 0, 0]) : -1
  const hips = add(root, [0, 1, 0], 'hips')
  for (const [side, sx] of [['left', 1], ['right', -1]] as const) {
    const up = add(hips, [0.1 * sx, 0.95, 0], `${side}UpperLeg`)
    const knee = add(up, [0.1 * sx, 0.52, 0.01], `${side}LowerLeg`)
    const foot = add(knee, [0.1 * sx, 0.09, 0], `${side}Foot`)
    add(foot, [0.1 * sx, 0.02, 0.12])
  }
  if (o.tail) {
    let t = hips
    for (const p of [[0, 0.95, -0.1], [0, 0.8, -0.3], [0, 0.62, -0.42], [0, 0.5, -0.5]] as P[]) t = add(t, p)
  }
  const spine = add(hips, [0, 1.1, 0], 'spine')
  const chest = add(spine, [0, 1.22, 0], 'chest')
  const upper = add(chest, [0, 1.35, 0], 'upperChest')
  const a = ((o.pose ?? 0) * Math.PI) / 180
  const dir: [number, number] = [Math.cos(a), -Math.sin(a)]
  for (const [side, sx] of [['left', 1], ['right', -1]] as const) {
    const sh = o.clavicles === false ? upper : add(upper, [0.04 * sx, 1.45, 0], `${side}Shoulder`)
    const arm = add(sh, [0.16 * sx, 1.44, 0], `${side}UpperArm`)
    const el = add(arm, [(0.16 + 0.28 * dir[0]) * sx, 1.44 + 0.28 * dir[1], -0.01], `${side}LowerArm`)
    const hx = 0.16 + 0.54 * dir[0]
    const hy = 1.44 + 0.54 * dir[1]
    const hand = add(el, [hx * sx, hy, 0], `${side}Hand`)
    for (let f = 0; f < (o.fingers ?? 0); f++) {
      let j = hand
      for (let k = 1; k <= 3; k++) j = add(j, [(hx + 0.03 * k * dir[0]) * sx, hy + 0.03 * k * dir[1], 0.02 * (f - 1)])
    }
  }
  const neck = add(upper, [0, 1.48, 0], 'neck')
  const head = add(neck, [0, 1.56, 0.01], 'head')
  if (o.headEnd) add(head, [0, 1.74, 0.01])
  if (o.ears)
    for (const sx of [1, -1]) {
      const e = add(head, [0.07 * sx, 1.7, 0])
      add(e, [0.1 * sx, 1.8, 0])
    }
  return { joints, names, part }
}

const ESSENTIAL = ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand'] as const
const LEGS = ['leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'] as const

function check(o: Opts, bones: readonly string[] = ESSENTIAL) {
  const f = figure(o)
  const g = shapeHumanoid(f.joints)
  assert.ok(g, JSON.stringify(o))
  for (const b of bones) assert.equal(g.bones[b as keyof typeof g.bones], f.part[b], `${b} in ${JSON.stringify(o)}`)
  for (const c of Object.values(g.confidence)) assert.ok(c > 0 && c <= 1)
  return g
}

test('an unnamed T-pose, A-pose and arms-down figure: spine, neck, head, arms and legs from the shape alone', () => {
  for (const pose of [0, 40, 80]) {
    const g = check({ pose }, [...ESSENTIAL, ...LEGS, 'upperChest', 'leftShoulder', 'rightShoulder'])
    assert.equal(g.confidence.leftHand, 0.6, 'no fingers: the hand is the end of the arm, less sure')
  }
})

test('fingers, a tail, ears, a head end bone and an Armature root above the hips do not confuse it', () => {
  const g = check({ pose: 30, fingers: 3, tail: true, ears: true, headEnd: true, armature: true }, [...ESSENTIAL, ...LEGS])
  assert.equal(g.confidence.leftHand, 0.85, 'the hand is where the fingers fork')
  check({ pose: 10, clavicles: false, fingers: 2 })
})

test('legs on a pelvis bone beside the spine (hip -> pelvis -> thighs)', () => {
  const f = figure({ pose: 40, fingers: 2 })
  const joints = [...f.joints, { parent: f.part.hips, pos: f.joints[f.part.hips].pos }]
  for (const l of ['leftUpperLeg', 'rightUpperLeg']) joints[f.part[l]] = { ...joints[f.part[l]], parent: joints.length - 1 }
  const g = shapeHumanoid(joints)
  for (const b of [...ESSENTIAL, ...LEGS]) assert.equal(g?.bones[b], f.part[b], b)
})

test('centimetres, metres and a figure turned on its side read the same', () => {
  check({ pose: 40, fingers: 2, scale: 100 })
  check({ pose: 40, fingers: 2, scale: 0.01 })
  // Lying along -z (z up for the skeleton, as before FBXLoader turns a z-up file): up is found from the hips and head.
  const f = figure({ pose: 20, fingers: 2 })
  const turned = f.joints.map((j) => ({ ...j, pos: [j.pos[0], -j.pos[2], j.pos[1]] as const }))
  const g = shapeHumanoid(turned)
  assert.equal(g?.bones.head, f.part.head)
  assert.equal(g?.bones.leftUpperArm, f.part.leftUpperArm)
})

test('left and right follow the side the figure faces: +x is its left', () => {
  const f = figure({ pose: 40, fingers: 2, mirror: true })
  const g = shapeHumanoid(f.joints)!
  // The skeleton's "left" chain now lies at -x: it is the figure's right.
  assert.equal(g.bones.rightUpperArm, f.part.leftUpperArm)
  assert.equal(g.bones.leftUpperArm, f.part.rightUpperArm)
  assert.equal(g.bones.leftUpperLeg, f.part.rightUpperLeg)
})

test('the topology of a Hunyuan3D-style auto-rigged figure (generic names, A-pose, two finger chains, head as a leaf)', () => {
  // Invented coordinates, the same structure: hips with legs (4 joints) and a 3-joint spine; at its top a clavicle,
  // upper arm, elbow and wrist per side with two 3-joint finger chains, and a neck with the head as the last joint.
  const j: Joint[] = []
  const add = (parent: number, x: number, y: number, z = 0.2) => j.push({ parent, pos: [x, y, z] }) - 1
  const hips = add(-1, 0, 0.1)
  const legs = [1, -1].map((s) => {
    const a = add(hips, 0.13 * s, 0.04)
    const b = add(a, 0.14 * s, -0.43)
    const c = add(b, 0.17 * s, -0.87)
    add(c, 0.18 * s, -0.98, 0.32)
    return a
  })
  let top = hips
  for (const y of [0.19, 0.31, 0.44]) top = add(top, 0, y)
  const arms = [1, -1].map((s) => {
    const cl = add(top, 0.06 * s, 0.57)
    const up = add(cl, 0.17 * s, 0.52)
    const el = add(up, 0.32 * s, 0.32)
    const wr = add(el, 0.49 * s, 0.12, 0.28)
    for (const dz of [0.05, 0.12]) {
      let f = wr
      for (let k = 1; k <= 3; k++) f = add(f, (0.49 + 0.035 * k) * s, 0.12 - 0.03 * k, 0.28 + dz * k * 0.4)
    }
    return { cl, up, el, wr }
  })
  const neck = add(top, 0, 0.59)
  const head = add(neck, 0, 0.67)
  const g = shapeHumanoid(j)!
  assert.deepEqual(
    [g.bones.hips, g.bones.neck, g.bones.head, g.bones.leftShoulder, g.bones.leftUpperArm, g.bones.leftLowerArm, g.bones.leftHand, g.bones.rightUpperArm, g.bones.rightHand, g.bones.leftUpperLeg, g.bones.rightUpperLeg],
    [hips, neck, head, arms[0].cl, arms[0].up, arms[0].el, arms[0].wr, arms[1].up, arms[1].wr, legs[0], legs[1]],
  )
})

test('no humanoid: too few joints, a quadruped, one-sided arms or a bad parent list give nothing', () => {
  assert.equal(shapeHumanoid(figure().joints.slice(0, 5)), null)
  // A four-legged figure: the spine runs forward, the front legs hang from the chest.
  const q: Joint[] = []
  const add = (parent: number, p: P) => q.push({ parent, pos: p }) - 1
  const hips = add(-1, [0, 1, -0.5])
  for (const sx of [1, -1]) add(add(add(hips, [0.15 * sx, 0.9, -0.5]), [0.15 * sx, 0.5, -0.5]), [0.15 * sx, 0, -0.5])
  let s = hips
  for (const z of [-0.2, 0.1, 0.4]) s = add(s, [0, 1.05, z])
  for (const sx of [1, -1]) add(add(add(s, [0.15 * sx, 0.9, 0.4]), [0.15 * sx, 0.5, 0.4]), [0.15 * sx, 0, 0.4])
  add(add(s, [0, 1.2, 0.6]), [0, 1.3, 0.8])
  assert.equal(shapeHumanoid(q), null)
  // Both "arms" on the same side.
  const f = figure({ pose: 40 })
  const one = f.joints.map((j) => ({ ...j, pos: [Math.abs(j.pos[0]), j.pos[1], j.pos[2]] as const }))
  assert.equal(shapeHumanoid(one), null)
  // A cycle and parents out of range never hang or throw.
  const bad = figure({ pose: 40 }).joints.map((j, i) => ({ ...j, parent: i === 0 ? 5 : i === 3 ? 999 : j.parent }))
  shapeHumanoid(bad)
  shapeHumanoid(figure().joints.map((j) => ({ ...j, pos: [NaN, Infinity, 0] as const })))
})

test('joints are named by their node name, or by their position when the name is empty, repeated or looks like a key', () => {
  assert.deepEqual(jointKeys(['Hips', 'bone', '', 'bone', '#1', 'Head']), ['Hips', '#1', '#2', '#3', '#4', 'Head'])
})
