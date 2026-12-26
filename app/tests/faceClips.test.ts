import assert from 'node:assert/strict'
import { test } from 'node:test'
import { builtIn, CHANNELS, FACE_FPS, FacePlayer, headAngles, HEAD_MAX, parseAnimations, setAdded } from '../src/lib/faceClips.ts'
import { faceBinding, morphValue } from '../src/lib/faceRigs.ts'
import { MOODS, type Mood } from '../src/lib/emotion.ts'

const at = (name: string) => CHANNELS.indexOf(name)
const moods = (m: Partial<Record<Mood, number>> = {}) => ({ ...(Object.fromEntries(MOODS.map((k) => [k, 0])) as Record<Mood, number>), ...m })
const file = (emotion: string, value = 0.3, extra = {}) => ({
  emotion, fps: FACE_FPS, channels: ['brow_lowerer_l', 'jaw_drop'], frames: Array(30).fill([value, 1]), head: Array(30).fill([0, 0, 0, 1]), ...extra,
})

test('built-in animations cover every mood, none idle', () => {
  const lib = builtIn()
  for (const m of MOODS) assert.ok(lib[m].length >= 3, m)
  assert.equal(lib.idle.length, 0)
  for (const clip of Object.values(lib).flat()) for (const f of clip) assert.equal(f.length, CHANNELS.length + 3)
})

test('a file: sliders applied, jaw left out, resampled, several in one', () => {
  const lib = parseAnimations({ clips: [file('joy', 0.3, { gain: { gain: 1, brows: 2 } }), file('idle', 0.9, { fps: 30 })] })
  assert.equal(lib.joy[0][0][at('brow_lowerer_l')], 0.6)
  assert.equal(lib.joy[0].length, 30)
  assert.equal(lib.idle[0].length, 15)
  assert.ok(!CHANNELS.includes('jaw_drop'))
  for (const bad of [null, {}, { clips: [] }, file('fear'), file('joy', 0, { frames: [[1]] }), file('joy', 0, { fps: 0 })]) assert.throws(() => parseAnimations(bad))
})

test('head angles: yaw about y, limited', () => {
  const [yaw, pitch, roll] = headAngles([0, Math.sin(0.05), 0, Math.cos(0.05)])
  assert.ok(Math.abs(yaw - 0.1 * (180 / Math.PI)) < 1e-6 && Math.abs(pitch) < 1e-6 && Math.abs(roll) < 1e-6)
  assert.equal(headAngles([0, 1, 0, 1])[0], HEAD_MAX)
})

test('player: the mood scales its clips, added idle clips fill the rest', () => {
  assert.deepEqual(setAdded([{ name: 'a.json', data: JSON.stringify(file('idle')) }, { name: 'b.json', data: '{' }]), ['b.json'])
  const player = new FacePlayer(() => 0)
  const i = at('brow_lowerer_l')
  assert.equal(player.step(0.1, moods())![i], 0.3)
  assert.equal(player.step(0.1, moods(), false), null)
  const half = player.step(1, moods({ anger: 0.5 }), false)!
  assert.ok(half.every((v, c) => c >= CHANNELS.length || (v >= 0 && v <= 0.5)))
  setAdded([])
  assert.equal(player.step(0.1, moods()), null)
})

test('binding: own shapes, a known artist rig, nothing otherwise', () => {
  const own = faceBinding(CHANNELS)!
  assert.equal(own.length, CHANNELS.length)
  const vroid = ['BRW_Angry', 'BRW_Sorrow', 'BRW_Surprised', 'EYE_Close_L', 'EYE_Close_R', 'EYE_Surprised', 'EYE_Joy_L', 'EYE_Joy_R', 'EYE_Angry', 'MTH_Fun', 'MTH_Sorrow', 'MTH_Angry'].map((n) => `Face.M_F00_Fcl_${n}`.replace('M_F00_', ''))
  const mixed = faceBinding(vroid)!
  const frame = CHANNELS.map((c) => (c === 'brow_lowerer_l' ? 1 : 0))
  // Both sides' mean for a morph without sides.
  assert.equal(morphValue(mixed.find((m) => m.name.endsWith('BRW_Angry'))!, frame), 0.5)
  assert.equal(faceBinding(['aa', 'blink', 'happy']), null)
  const arkit = ['Left', 'Right'].flatMap((s) => ['browDown', 'browOuterUp', 'cheekSquint', 'noseSneer', 'eyeBlink', 'eyeSquint', 'eyeWide', 'eyeLookDown', 'eyeLookUp', 'eyeLookIn', 'eyeLookOut', 'mouthSmile', 'mouthFrown'].map((n) => n + s))
  assert.ok(faceBinding(arkit)!.length >= 24)
})
