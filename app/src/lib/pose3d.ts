// Maps the animation Pose (poseGen.ts) onto a 3D (VRM) figure: expression weights for the mouth, moods and blink, and
// angles for the head, arms, elbows and the weight shift of the hips. Pure and without three.js, so it is unit-tested in node
// (tests/pose3d.test.ts); vrmPuppet.ts only writes the result to the model.
// The Pose is already smoothed by PoseGen and carries the user's expression strength, so nothing here eases or scales
// it again. Its mouth already includes the viseme hiss (`fric`) and lip closure (`close`): they narrow and shut it.
import type { Pose } from './rigRender'

/** Expression presets the binding drives; a model without one simply does not show that part (see missingExpressionPresets). */
export const MOUTH_PRESETS = ['aa', 'ih', 'ee', 'oh', 'ou'] as const
export const MOOD_PRESETS = { joy: 'happy', sadness: 'sad', anger: 'angry', surprise: 'surprised' } as const
export const NEEDED_PRESETS = [...MOUTH_PRESETS, 'blink', ...Object.values(MOOD_PRESETS), 'lookUp'] as const

/** Sum of the mood expressions at most this, so two fading moods never stack into a grimace. */
export const MOOD_MAX = 1
/** Share of a mood that gives way to a fully open mouth: the mood's own mouth shape (smile, frown) must not smear the speech shapes. */
export const MOOD_MOUTH_DUCK = 0.7
/**
 * Moods split into an eye part and a mouth part (splitMorph): the mouth part gives way by this share while the figure
 * speaks (speechEnvelope), so the lips close between syllables; the eye part keeps MOOD_MOUTH_DUCK.
 */
export const MOUTH_PART_DUCK = 0.95
/** Mouth opening above which the figure counts as speaking; the hold bridges the closures between syllables (s). */
export const SPEECH_ON = 0.05
export const SPEECH_HOLD = 0.2
/** After the hold the mood's mouth shape comes back within this time (s). */
export const SPEECH_RELEASE = 0.2
/** Suffix of the hidden expression that carries a split mood's mouth part (vrmPuppet.ts). */
export const MOUTH_PART = '__mouth'
/** How much each mood already closes the eyes (happy eyes are arcs), so a blink on top does not squeeze them twice. */
export const EYE_NARROW = { joy: 1, sadness: 0.4, anger: 0.4, surprise: 0 } as const
/** Thinking at full strength: head roll towards the figure's right, turn to its left and lift, eyes up, degrees. */
export const THINK_ROLL = 10
export const THINK_YAW = 6
export const THINK_PITCH = 4
export const THINK_LOOK_UP = 15
/**
 * Arms, degrees from the rest pose (arms down): outward the 2D swing is used as is up to ARM_OUT_MAX; inward the arm
 * would go into the torso, so past ARM_IN_MAX it swings forward instead, up to ARM_FWD_MAX.
 */
export const ARM_OUT_MAX = 50
export const ARM_IN_MAX = 4
export const ARM_FWD_MAX = 25
/** Elbows bend forward (a 2D bend in the picture plane would go into the body); seen from the front a bend looks
 * shorter, so the 2D angle is doubled, up to ELBOW_MAX. */
export const ELBOW_GAIN = 2
export const ELBOW_MAX = 70
/** Share of the body's sway that also moves the hips over the feet; the rest is the spine's lean alone. */
export const SWAY_HIPS = 0.5

export interface Pose3d {
  aa: number
  ih: number
  ee: number
  oh: number
  ou: number
  blink: number
  happy: number
  sad: number
  angry: number
  surprised: number
  /** Mouth parts of split moods (expressions `happy__mouth` ...); models without a split have none. */
  happy__mouth: number
  sad__mouth: number
  angry__mouth: number
  surprised__mouth: number
  /** Head roll, yaw, pitch (radians, VRM normalized head bone: +z roll to the figure's right, +y turn to its left, -x up). */
  headRoll: number
  headYaw: number
  headPitch: number
  /** Eyes up, degrees (vrm.lookAt) */
  lookUp: number
  /** Per side, radians: upper arm further in (+) or out (-) from the rest pose, forward swing, elbow forward bend. */
  armInL: number
  armInR: number
  armFwdL: number
  armFwdR: number
  elbowL: number
  elbowR: number
  /** Radians: how far the straight legs lean about the feet (+ hips to the figure's left), and the roll of the hips (+ left side up). */
  lean: number
  hipRoll: number
}

const clamp = (v: number, lo: number, hi: number) => (v > hi ? hi : v < lo ? lo : v || 0)
const RAD = Math.PI / 180

export const blankPose3d = (): Pose3d => ({
  aa: 0, ih: 0, ee: 0, oh: 0, ou: 0, blink: 0, happy: 0, sad: 0, angry: 0, surprised: 0,
  happy__mouth: 0, sad__mouth: 0, angry__mouth: 0, surprised__mouth: 0,
  headRoll: 0, headYaw: 0, headPitch: 0, lookUp: 0, armInL: 0, armInR: 0, armFwdL: 0, armFwdR: 0, elbowL: 0, elbowR: 0, lean: 0, hipRoll: 0,
})

/**
 * Mouth weights from `open` 0..1 and `wide` -1 round .. 1 wide: the neutral share opens to aa, the wide share to ih
 * (barely open) and ee (open), the round share to ou and oh. The weights always add up to `open`, so the presets never
 * pile up beyond one full mouth shape.
 */
export function mouthWeights(open: number, wide: number, out: Pose3d) {
  const o = clamp(open, 0, 1)
  const w = clamp(wide, -1, 1)
  const spread = o * Math.max(0, w)
  const round = o * Math.max(0, -w)
  out.aa = o * (1 - Math.abs(w))
  out.ih = spread * (1 - o)
  out.ee = spread * o
  out.ou = round * (1 - o)
  out.oh = round * o
}

/** From a 2D arm angle (degrees, + towards the body): the inward share and the forward swing, radians. */
export const armIn = (deg: number) => clamp(deg, -ARM_OUT_MAX, ARM_IN_MAX) * RAD
export const armFwd = (deg: number) => clamp(deg - ARM_IN_MAX, 0, ARM_FWD_MAX) * RAD

/** Upper arms down from the T-pose, radians (about 70 degrees): the relaxed rest pose the arm gestures start from. */
export const ARM_DOWN = 1.22

/**
 * How far (radians, about the front axis, + = down) an upper arm must turn to hang ARM_DOWN below the horizontal, from
 * its rest direction (dx, dy) in the front view (shoulder to elbow, metres; x to the figure's left for `side` -1 and to
 * its right for 1, as a glTF model facing +z is seen from the front). A T-pose needs ARM_DOWN, an A-pose less, arms
 * that already hang a little lift; without a direction (zero length) it is ARM_DOWN, as for a T-pose.
 */
export function armRestDown(dx: number, dy: number, side: -1 | 1): number {
  const out = -side * dx
  if (!Number.isFinite(out) || !Number.isFinite(dy) || (out === 0 && dy === 0)) return ARM_DOWN
  return ARM_DOWN - Math.atan2(-dy, out)
}

/** Speech envelope state, kept by the caller between frames. */
export interface SpeechEnv {
  level: number
  hold: number
}

/**
 * 1 at once while the mouth is open (> SPEECH_ON), held SPEECH_HOLD seconds over closures, then down to 0 in
 * SPEECH_RELEASE seconds. `dt` in seconds; updates `env` and returns its level.
 */
export function speechEnvelope(env: SpeechEnv, mouth: number, dt: number): number {
  if (mouth > SPEECH_ON) {
    env.level = 1
    env.hold = SPEECH_HOLD
  } else if (env.hold > 0) env.hold -= dt
  else env.level = Math.max(0, env.level - dt / SPEECH_RELEASE)
  return env.level
}

/** Morph target names that shape the mouth (VRoid: Fcl_MTH_*, teeth Fcl_HA_*). Everything else counts as eyes/brows. */
const MOUTH_MORPH = /mth|mouth|lip|tongue|teeth|fang|jaw|fcl_ha_/i
export const isMouthMorph = (name: string) => MOUTH_MORPH.test(name)

/**
 * Splits a mood bind to the morph target `name` into eye and mouth morph names; `has` tells whether the mesh has a
 * morph. A whole-face VRoid morph (Fcl_ALL_Joy) is replaced by its parts Fcl_BRW_Joy + Fcl_EYE_Joy (eye) and
 * Fcl_MTH_Joy (mouth), which VRoid sums into it; without an Fcl_MTH_ sibling it stays whole on the eye side.
 */
export function splitMorph(name: string, has: (n: string) => boolean): { eye: string[]; mouth: string[] } {
  if (isMouthMorph(name)) return { eye: [], mouth: [name] }
  const i = name.indexOf('Fcl_ALL_')
  if (i >= 0) {
    const part = (p: string) => `${name.slice(0, i)}Fcl_${p}_${name.slice(i + 8)}`
    if (has(part('MTH'))) return { eye: [part('BRW'), part('EYE')].filter(has), mouth: [part('MTH')] }
  }
  return { eye: [name], mouth: [] }
}

/**
 * Fills `out` (reused every frame, so nothing is allocated) from `pose`. `speech` (speechEnvelope) holds back the
 * mouth part of split moods; the mood itself (eyes, brows, or the whole mood of a model without a split) gives way
 * by MOOD_MOUTH_DUCK to the open mouth.
 */
export function pose3d(pose: Pose, out: Pose3d = blankPose3d(), speech = 0): Pose3d {
  mouthWeights(pose.mouth, pose.wide, out)
  const joy = clamp(pose.joy, 0, 1)
  const sadness = clamp(pose.sadness, 0, 1)
  const anger = clamp(pose.anger, 0, 1)
  const surprise = clamp(pose.surprise, 0, 1)
  const sum = joy + sadness + anger + surprise
  const raw = sum > MOOD_MAX ? MOOD_MAX / sum : 1
  const k = raw * (1 - MOOD_MOUTH_DUCK * clamp(pose.mouth, 0, 1))
  out.happy = joy * k
  out.sad = sadness * k
  out.angry = anger * k
  out.surprised = surprise * k
  const m = raw * (1 - MOUTH_PART_DUCK * clamp(speech, 0, 1))
  out.happy__mouth = joy * m
  out.sad__mouth = sadness * m
  out.angry__mouth = anger * m
  out.surprised__mouth = surprise * m
  const narrow = Math.max(out.happy * EYE_NARROW.joy, out.sad * EYE_NARROW.sadness, out.angry * EYE_NARROW.anger)
  out.blink = clamp(pose.blink, 0, 1) * (1 - narrow)
  const think = clamp(pose.thinking, 0, 1)
  out.headRoll = THINK_ROLL * RAD * think
  out.headYaw = THINK_YAW * RAD * think
  out.headPitch = -THINK_PITCH * RAD * think
  out.lookUp = THINK_LOOK_UP * think
  // In the picture armL/elbowL (on its right) move towards the body clockwise (+), armR/elbowR anticlockwise (bendSign).
  out.armInL = armIn(pose.armL)
  out.armFwdL = armFwd(pose.armL)
  out.armInR = armIn(-pose.armR)
  out.armFwdR = armFwd(-pose.armR)
  out.elbowL = clamp(pose.elbowL * ELBOW_GAIN, 0, ELBOW_MAX) * RAD
  out.elbowR = clamp(-pose.elbowR * ELBOW_GAIN, 0, ELBOW_MAX) * RAD
  // The feet stand still (legIk.ts), so legs turned about the hips in the picture lean the other way about the feet, and
  // the unweighted knee's bend (kneeL > 0 while they lean left, kneeR < 0 while right) lets that side of the hips sink.
  out.lean = ((pose.legL + pose.legR) / 2 - pose.sway * SWAY_HIPS) * RAD
  out.hipRoll = (pose.kneeL + pose.kneeR) * RAD
  return out
}

/**
 * Presets of NEEDED_PRESETS a model lacks, from its expression names (vrm.expressionManager.expressionMap keys).
 * `lookAtBones`: the model turns its eyes with bones, so it needs no lookUp expression. For the 3D editor's warning;
 * at render time a missing preset is simply skipped.
 */
export function missingExpressionPresets(names: Iterable<string>, lookAtBones = false): string[] {
  const have = new Set(names)
  return NEEDED_PRESETS.filter((n) => !have.has(n) && !(lookAtBones && n === 'lookUp'))
}
