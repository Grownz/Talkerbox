// Which morph targets of a model show the recorded face weights (faceClips.ts CHANNELS): the model's own ARKit
// ("Perfect Sync") or OpenXR shapes, else a mix of the artist's morphs of a known kind of model (by morph name, so a
// mix fits every VRoid model, for one). A mix: morph weight = sum of weight * coefficient, 0..1; a key without _l/_r is
// the mean of both sides. Pure, unit-tested in node (tests/faceClips.test.ts).
import { CHANNELS } from './faceClips.ts'

type Mix = Record<string, Record<string, number>>
const sides = (make: (S: string, s: string) => Mix): Mix => ({ ...make('L', 'l'), ...make('R', 'r') })
/** Worried brows: inner ends raised without the outer ones (both raised is surprise). */
const worried = (s: string) => ({ [`inner_brow_raiser_${s}`]: 1.3, [`outer_brow_raiser_${s}`]: -1.3 })

const RIGS: Mix[] = [
  // VRoid
  {
    Fcl_BRW_Angry: { brow_lowerer: 1 },
    Fcl_BRW_Sorrow: { inner_brow_raiser: 1.3, outer_brow_raiser: -1.3 },
    Fcl_BRW_Surprised: { outer_brow_raiser: 1 },
    Fcl_EYE_Close_L: { eyes_closed_l: 1 },
    Fcl_EYE_Close_R: { eyes_closed_r: 1 },
    Fcl_EYE_Surprised: { upper_lid_raiser: 1 },
    Fcl_EYE_Joy_L: { cheek_raiser_l: 0.7 },
    Fcl_EYE_Joy_R: { cheek_raiser_r: 0.7 },
    Fcl_EYE_Angry: { lid_tightener: 0.6 },
    Fcl_MTH_Fun: { lip_corner_puller: 1, dimpler: 0.3 },
    Fcl_MTH_Sorrow: { lip_corner_depressor: 1 },
    Fcl_MTH_Angry: { nose_wrinkler: 1 },
  },
  // "Fac_" morph names
  {
    ...sides((S, s) => ({
      [`Fac_Ebr_${S}_Angry`]: { [`brow_lowerer_${s}`]: 1 },
      [`Fac_Ebr_${S}_Sad`]: worried(s),
      [`Fac_Ebr_${S}_Up`]: { [`outer_brow_raiser_${s}`]: 1 },
      [`Fac_Eye_${S}_Wink`]: { [`eyes_closed_${s}`]: 1 },
      [`Fac_Eye_${S}_Open`]: { [`upper_lid_raiser_${s}`]: 1 },
      [`Fac_Mth_${S}_Up`]: { [`lip_corner_puller_${s}`]: 1 },
      [`Fac_Mth_${S}_Down`]: { [`lip_corner_depressor_${s}`]: 1 },
      [`Fac_Mth_${S}_Out`]: { [`dimpler_${s}`]: 0.6 },
    })),
    Fac_Eye_LowlidUp: { cheek_raiser: 1, lid_tightener: 0.5 },
  },
  // "B_" / "E_" / "M_" morph names
  {
    ...sides((S, s) => ({
      [`B_Anger_${S}`]: { [`brow_lowerer_${s}`]: 1 },
      [`B_Sad_${S}`]: worried(s),
      [`B_Up_Add_${S}`]: { [`outer_brow_raiser_${s}`]: 1 },
      [`E_Close_${S}`]: { [`eyes_closed_${s}`]: 1 },
      [`E_Stare_${S}`]: { [`upper_lid_raiser_${s}`]: 1 },
      [`E_Smile_${S}`]: { [`cheek_raiser_${s}`]: 0.8 },
      [`E_Squint_${S}`]: { [`lid_tightener_${s}`]: 0.8 },
      [`M_Smile_${S}`]: { [`lip_corner_puller_${s}`]: 1 },
      [`M_Scared_Down_${S}`]: { [`lip_corner_depressor_${s}`]: 1 },
    })),
    M_Anger: { nose_wrinkler: 1 },
  },
]

/** ARKit name without the side -> channel without the side; then those whose names do not follow that pattern. */
const ARKIT_SIDED: Record<string, string> = {
  browDown: 'brow_lowerer', browOuterUp: 'outer_brow_raiser', cheekSquint: 'cheek_raiser', noseSneer: 'nose_wrinkler', eyeBlink: 'eyes_closed',
  eyeSquint: 'lid_tightener', eyeWide: 'upper_lid_raiser', eyeLookDown: 'eyes_look_down', eyeLookUp: 'eyes_look_up',
  mouthSmile: 'lip_corner_puller', mouthFrown: 'lip_corner_depressor', mouthDimple: 'dimpler',
}
const ARKIT: Mix = {
  ...sides((S, s) => Object.fromEntries(Object.entries(ARKIT_SIDED).map(([a, c]) => [a + (S === 'L' ? 'Left' : 'Right'), { [`${c}_${s}`]: 1 }]))),
  browInnerUp: { inner_brow_raiser: 1 },
  eyeLookInLeft: { eyes_look_right_l: 1 },
  eyeLookOutLeft: { eyes_look_left_l: 1 },
  eyeLookInRight: { eyes_look_left_r: 1 },
  eyeLookOutRight: { eyes_look_right_r: 1 },
}
const OPENXR: Mix = Object.fromEntries(CHANNELS.map((c) => [c, { [c]: 1 }]))

/** [channel index, coefficient] pairs of one morph target. */
export interface MorphMix {
  name: string
  terms: [number, number][]
}

const terms = (mix: Record<string, number>): [number, number][] =>
  Object.entries(mix).flatMap(([key, k]): [number, number][] => {
    const at = CHANNELS.indexOf(key)
    return at >= 0 ? [[at, k]] : [[CHANNELS.indexOf(`${key}_l`), k / 2], [CHANNELS.indexOf(`${key}_r`), k / 2]]
  })

const plain = (name: string) => name.split('.').pop()!.toLowerCase().replaceAll('_', '')

/** The model's morph targets to drive, or null if it has no shapes that are known. */
export function faceBinding(morphNames: readonly string[]): MorphMix[] | null {
  const byPlain = (table: Mix, least: number) => {
    const known = new Map(Object.entries(table).map(([name, mix]) => [plain(name), mix]))
    const found = morphNames.flatMap((name) => (known.has(plain(name)) ? [{ name, terms: terms(known.get(plain(name))!) }] : []))
    return new Set(found.map((f) => plain(f.name))).size >= least ? found : null
  }
  const own = byPlain(OPENXR, 24) ?? byPlain(ARKIT, 24)
  if (own) return own
  // A mix most of whose morphs the model has; names may carry a prefix up to a dot.
  const is = (full: string, name: string) => full === name || full.endsWith('.' + name)
  let best: Mix | null = null
  let share = 0.8
  for (const rig of RIGS) {
    const wanted = Object.keys(rig)
    const found = wanted.filter((name) => morphNames.some((full) => is(full, name))).length / wanted.length
    if (found > share) [best, share] = [rig, found]
  }
  return best && morphNames.flatMap((full) => Object.entries(best).flatMap(([name, mix]) => (is(full, name) ? [{ name: full, terms: terms(mix) }] : [])))
}

export const morphValue = (mix: MorphMix, frame: readonly number[]) => Math.min(1, Math.max(0, mix.terms.reduce((s, [at, k]) => s + frame[at] * k, 0)))
