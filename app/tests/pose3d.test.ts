import assert from 'node:assert/strict'
import { test } from 'node:test'
import { REST } from '../src/lib/rigRender.ts'
import { VISEMES } from '../src/lib/viseme.ts'
import {
  ARM_FWD_MAX, ARM_IN_MAX, ARM_OUT_MAX, ELBOW_MAX, MOOD_MAX, MOOD_MOUTH_DUCK, MOUTH_PART_DUCK, NEEDED_PRESETS, SPEECH_HOLD,
  SPEECH_RELEASE, THINK_LOOK_UP, THINK_ROLL, armFwd, armIn, blankPose3d, isMouthMorph, missingExpressionPresets, mouthWeights,
  pose3d, speechEnvelope, splitMorph,
} from '../src/lib/pose3d.ts'

const RAD = Math.PI / 180
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)
const mouth = (open: number, wide: number) => {
  const o = blankPose3d()
  mouthWeights(open, wide, o)
  return o
}
const sum = (o: ReturnType<typeof blankPose3d>) => o.aa + o.ih + o.ee + o.oh + o.ou

test('a closed mouth drives no mouth preset', () => {
  assert.equal(sum(mouth(0, 0)), 0)
  assert.equal(sum(mouth(0, 1)), 0, 'a shape without opening stays shut')
})

test('an open neutral mouth is aa, wide is ee/ih, round is oh/ou', () => {
  const open = mouth(1, 0)
  assert.equal(open.aa, 1)
  const wide = mouth(VISEMES.wide.open, VISEMES.wide.wide)
  assert.equal(wide.aa, 0)
  assert.ok(wide.ih > 0 && wide.ee > 0)
  assert.ok(mouth(1, 1).ee === 1 && mouth(0.2, 1).ih > mouth(0.2, 1).ee, 'barely open and wide is ih, wide open ee')
  const round = mouth(VISEMES.round.open, VISEMES.round.wide)
  assert.ok(round.oh > 0 && round.ou > 0 && round.aa === 0)
  assert.ok(mouth(0.2, -1).ou > mouth(0.2, -1).oh, 'a small round mouth is ou')
})

test('the hiss shape (teeth) only opens the mouth a little, towards ih', () => {
  const t = mouth(VISEMES.teeth.open, VISEMES.teeth.wide)
  near(sum(t), VISEMES.teeth.open)
  assert.ok(t.ih > t.ee)
})

test('mouth weights add up to the opening and never exceed one, even for wild input', () => {
  for (const open of [0, 0.3, 0.7, 1, 2]) for (const wide of [-3, -1, -0.4, 0, 0.5, 1, 3]) {
    const o = mouth(open, wide)
    near(sum(o), Math.min(1, open))
    for (const v of [o.aa, o.ih, o.ee, o.oh, o.ou]) assert.ok(v >= 0)
  }
  assert.equal(sum(mouth(NaN, NaN)), 0)
})

test('moods map to their presets and are capped together', () => {
  assert.equal(pose3d({ ...REST, joy: 0.6 }).happy, 0.6)
  const p = pose3d({ ...REST, joy: 0.9, anger: 0.9, surprise: 0.4, sadness: 2 })
  near(p.happy + p.sad + p.angry + p.surprised, MOOD_MAX)
  near(p.happy / p.angry, 1)
})

test('a mood gives way while the mouth speaks, so it does not smear the speech shapes', () => {
  const still = pose3d({ ...REST, joy: 0.8 }).happy
  const talking = pose3d({ ...REST, joy: 0.8, mouth: 1 }).happy
  near(still, 0.8)
  near(talking, 0.8 * (1 - MOOD_MOUTH_DUCK))
  assert.ok(pose3d({ ...REST, joy: 0.8, mouth: 0.5 }).happy < still)
})

test('a blink does not close eyes that a mood already narrows', () => {
  assert.equal(pose3d({ ...REST, blink: 1 }).blink, 1)
  assert.equal(pose3d({ ...REST, blink: 1, joy: 1 }).blink, 0)
  assert.ok(pose3d({ ...REST, blink: 1, anger: 1 }).blink < 1)
  assert.equal(pose3d({ ...REST, blink: 1, surprise: 1 }).blink, 1, 'wide eyes still blink fully')
})

test('thinking tilts the head and looks up in proportion', () => {
  assert.equal(pose3d(REST).lookUp, 0)
  assert.equal(pose3d(REST).headRoll, 0)
  const half = pose3d({ ...REST, thinking: 0.5 })
  near(half.headRoll, THINK_ROLL * RAD * 0.5)
  near(half.lookUp, THINK_LOOK_UP * 0.5)
  assert.ok(half.headPitch < 0, 'the head lifts')
  near(pose3d({ ...REST, thinking: 3 }).lookUp, THINK_LOOK_UP)
})

test('arms: outward as given up to a limit, inward turns into a forward swing', () => {
  near(armIn(-20), -20 * RAD)
  near(armIn(-200), -ARM_OUT_MAX * RAD)
  assert.equal(armFwd(-20), 0)
  near(armIn(30), ARM_IN_MAX * RAD)
  near(armFwd(10), (10 - ARM_IN_MAX) * RAD)
  near(armFwd(200), ARM_FWD_MAX * RAD)
  // armL on the picture's right goes inward with +, armR with -: both are the same gesture mirrored.
  const p = pose3d({ ...REST, armL: 15, armR: -15, elbowL: 10, elbowR: -10 })
  near(p.armInL, p.armInR)
  near(p.armFwdL, p.armFwdR)
  assert.ok(p.armFwdL > 0)
  near(p.elbowL, p.elbowR)
  assert.ok(p.elbowL > 0)
  assert.equal(pose3d({ ...REST, elbowL: -30 }).elbowL, 0, 'no overstretched elbow')
  near(pose3d({ ...REST, elbowL: 500 }).elbowL, ELBOW_MAX * RAD)
})

test('the weight shifts to one side and the other side of the hips sinks; the sway leans the hips with the spine', () => {
  const left = pose3d({ ...REST, legL: 3, legR: 3, kneeL: 4 })
  near(left.lean, 3 * RAD)
  near(left.hipRoll, 4 * RAD)
  const right = pose3d({ ...REST, legL: -3, legR: -3, kneeR: -4 })
  near(right.lean, -left.lean)
  near(right.hipRoll, -left.hipRoll)
  assert.ok(pose3d({ ...REST, sway: 2 }).lean < 0)
})

test('pose3d fills and returns the given object', () => {
  const out = blankPose3d()
  assert.equal(pose3d({ ...REST, mouth: 1 }, out), out)
  assert.equal(out.aa, 1)
})

test('missing presets are reported; lookUp is not needed with lookAt bones', () => {
  assert.deepEqual(missingExpressionPresets(NEEDED_PRESETS), [])
  assert.deepEqual(missingExpressionPresets(['aa', 'blink', 'happy', 'custom']), ['ih', 'ee', 'oh', 'ou', 'sad', 'angry', 'surprised', 'lookUp'])
  assert.deepEqual(missingExpressionPresets(NEEDED_PRESETS.filter((n) => n !== 'lookUp'), true), [])
})

test('the speech envelope rises at once, holds over short closures and then releases', () => {
  const env = { level: 0, hold: 0 }
  assert.equal(speechEnvelope(env, 0, 0.016), 0, 'silent stays silent')
  assert.equal(speechEnvelope(env, 0.3, 0.016), 1, 'attack is immediate')
  for (let t = 0; t < SPEECH_HOLD - 0.05; t += 0.01) assert.equal(speechEnvelope(env, 0, 0.01), 1, 'a gap between syllables still counts')
  assert.equal(speechEnvelope(env, 0.5, 0.01), 1)
  for (let t = 0; t <= SPEECH_HOLD + 0.01; t += 0.01) speechEnvelope(env, 0, 0.01)
  const mid = speechEnvelope(env, 0, SPEECH_RELEASE / 2)
  assert.ok(mid > 0 && mid < 1, `releasing: ${mid}`)
  assert.equal(speechEnvelope(env, 0, SPEECH_RELEASE), 0, 'back to silent')
})

test('a split mood: the mouth part gives way to speech, the eye part keeps its own duck', () => {
  const silent = pose3d({ ...REST, surprise: 1 }, blankPose3d(), 0)
  assert.equal(silent.surprised, 1)
  assert.equal(silent.surprised__mouth, 1, 'silent: the mood shapes the mouth')
  const closed = pose3d({ ...REST, surprise: 1, mouth: 0 }, blankPose3d(), 1)
  assert.equal(closed.surprised, 1, 'eyes unchanged between syllables')
  near(closed.surprised__mouth, 1 - MOUTH_PART_DUCK)
  const open = pose3d({ ...REST, joy: 1, mouth: 1 }, blankPose3d(), 1)
  near(open.happy, 1 - MOOD_MOUTH_DUCK)
  near(open.happy__mouth, 1 - MOUTH_PART_DUCK)
  const capped = pose3d({ ...REST, joy: 1, anger: 1 })
  near(capped.happy__mouth + capped.angry__mouth, MOOD_MAX)
})

test('at rest nothing opens the mouth', () => {
  const p = pose3d(REST, blankPose3d(), 0)
  for (const v of [p.aa, p.ih, p.ee, p.oh, p.ou, p.happy__mouth, p.sad__mouth, p.angry__mouth, p.surprised__mouth]) assert.equal(v, 0)
})

test('morph names: mouth, teeth and lips are mouth, eyes, brows and unknown names are not', () => {
  for (const n of ['Face.Fcl_MTH_Joy', 'Fcl_HA_Fung1', 'MouthSmile', 'mouth_open', 'lipCornerUp', 'TongueOut', 'jawOpen', 'Teeth_Show']) assert.ok(isMouthMorph(n), n)
  for (const n of ['Face.Fcl_EYE_Joy', 'Fcl_BRW_Angry', 'Fcl_ALL_Joy', 'eyeBlinkLeft', 'browInnerUp', 'cheekPuff', 'Key 12', 'happy']) assert.ok(!isMouthMorph(n), n)
})

test('a whole-face VRoid morph splits into brow + eye and mouth parts', () => {
  const names = new Set(['F.Fcl_ALL_Joy', 'F.Fcl_BRW_Joy', 'F.Fcl_EYE_Joy', 'F.Fcl_MTH_Joy', 'F.Fcl_ALL_Angry', 'F.Fcl_EYE_Angry'])
  const has = (n: string) => names.has(n)
  assert.deepEqual(splitMorph('F.Fcl_ALL_Joy', has), { eye: ['F.Fcl_BRW_Joy', 'F.Fcl_EYE_Joy'], mouth: ['F.Fcl_MTH_Joy'] })
  assert.deepEqual(splitMorph('F.Fcl_MTH_Joy', has), { eye: [], mouth: ['F.Fcl_MTH_Joy'] })
  assert.deepEqual(splitMorph('F.Fcl_EYE_Joy', has), { eye: ['F.Fcl_EYE_Joy'], mouth: [] })
})

test('no mouth part found: the bind stays whole (the mood then ducks as before)', () => {
  const has = () => false
  assert.deepEqual(splitMorph('F.Fcl_ALL_Angry', has), { eye: ['F.Fcl_ALL_Angry'], mouth: [] }, 'no Fcl_MTH_ sibling')
  assert.deepEqual(splitMorph('Key 7', has), { eye: ['Key 7'], mouth: [] })
})