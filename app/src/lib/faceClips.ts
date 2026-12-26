// Recorded face animations per mood (and idle): the built-in ones (faceClips.json, made by scripts/face-clips.ts) and
// those the user adds as files. Only brows, eyes, cheeks, mouth corners and the head: jaw and lips stay with the lip
// sync. Pure, unit-tested in node (tests/faceClips.test.ts).
import { MOODS, type Mood } from './emotion.ts'
import base from './faceClips.json' with { type: 'json' }
import { Track } from './gesturePlayer.ts'

/** OpenXR face weights that are kept (both sides of each). */
export const CHANNELS = [
  'brow_lowerer', 'inner_brow_raiser', 'outer_brow_raiser', 'cheek_raiser', 'nose_wrinkler', 'eyes_closed', 'lid_tightener', 'upper_lid_raiser',
  'eyes_look_down', 'eyes_look_left', 'eyes_look_right', 'eyes_look_up', 'lip_corner_puller', 'lip_corner_depressor', 'dimpler',
].flatMap((n) => [`${n}_l`, `${n}_r`])

export const CATEGORIES = [...MOODS, 'idle'] as const
export type Category = (typeof CATEGORIES)[number]
/** A frame: one weight 0..1 per CHANNELS entry, then the head's yaw, pitch and roll in degrees. */
export type FaceFrame = number[]
export type Library = Record<Category, FaceFrame[][]>
export const FACE_FPS = 15
/** The head turns at most this far in any direction (degrees). */
export const HEAD_MAX = 15

export const emptyLibrary = (): Library => Object.fromEntries(CATEGORIES.map((c) => [c, []])) as unknown as Library

const clamp = (v: number, lo: number, hi: number) => (v > hi ? hi : v < lo ? lo : v || 0)
const DEG = 180 / Math.PI

/** Yaw, pitch, roll (degrees) of a quaternion, as an Euler turn in the order YXZ. */
export function headAngles([x, y, z, w]: number[]): [number, number, number] {
  const n = Math.hypot(x, y, z, w) || 1
  ;[x, y, z, w] = [x / n, y / n, z / n, w / n]
  const pitch = Math.asin(clamp(2 * (w * x - y * z), -1, 1))
  const yaw = Math.atan2(2 * (x * z + w * y), 1 - 2 * (x * x + y * y))
  const roll = Math.atan2(2 * (x * y + w * z), 1 - 2 * (x * x + z * z))
  return [yaw, pitch, roll].map((a) => clamp(a * DEG, -HEAD_MAX, HEAD_MAX)) as [number, number, number]
}

/** The strength sliders of the capture tool, which its files carry beside the unscaled weights. */
const group = (channel: string) => (/brow/.test(channel) ? 'brows' : /eyes_|lid_|cheek_raiser/.test(channel) ? 'eyes' : 'mouth')

type Json = Record<string, unknown>
const isNumbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => Number.isFinite(x))

/** One animation file of the capture tool (format version 2) as frames at FACE_FPS. Throws on anything else. */
function clip(a: Json): { category: Category; frames: FaceFrame[] } {
  const { emotion, channels, frames, head, fps, gain } = a as { emotion: Category; channels: unknown; frames: unknown; head: unknown; fps: number; gain?: Json }
  if (!CATEGORIES.includes(emotion)) throw new Error(`unknown emotion '${String(emotion)}'`)
  if (!Array.isArray(channels) || !Array.isArray(frames) || !frames.length || frames.length > 3000 || !(fps >= 1 && fps <= 120))
    throw new Error('not a face animation')
  if (!frames.every((f) => isNumbers(f, channels.length))) throw new Error('a frame does not match the channels')
  const scale = (name: string) => Number(gain?.gain ?? 1) * Number(gain?.[group(name)] ?? 1) || 0
  const from = CHANNELS.map((name) => ({ at: channels.indexOf(name), k: scale(name) }))
  const rows = (frames as number[][]).map((f, i) => {
    const q = Array.isArray(head) && isNumbers(head[i], 4) ? head[i] : [0, 0, 0, 1]
    return [...from.map(({ at, k }) => (at < 0 ? 0 : clamp(f[at] * k, 0, 1))), ...headAngles(q)]
  })
  const out: FaceFrame[] = []
  for (let t = 0; t <= (rows.length - 1) / fps + 1e-9; t += 1 / FACE_FPS) {
    const at = Math.min(rows.length - 1, t * fps)
    const i = Math.floor(at)
    const next = rows[Math.min(rows.length - 1, i + 1)]
    out.push(rows[i].map((v, c) => v + (next[c] - v) * (at - i)))
  }
  return { category: emotion, frames: out }
}

/** A file's content: one animation, or `{ clips: [animation, …] }`. Throws if nothing in it can be used. */
export function parseAnimations(data: unknown): Library {
  const list = (data as Json | null)?.clips ?? [data]
  if (!Array.isArray(list) || !list.length) throw new Error('not a face animation')
  const out = emptyLibrary()
  for (const a of list) {
    const c = clip((a ?? {}) as Json)
    out[c.category].push(c.frames)
  }
  return out
}

/** faceClips.json: whole numbers, weights in percent and head angles in tenths of a degree. */
export const packFrame = (f: FaceFrame) => f.map((v, i) => Math.round(v * (i < CHANNELS.length ? 100 : 10)))
const unpack = (f: number[]) => f.map((v, i) => v / (i < CHANNELS.length ? 100 : 10))

export const builtIn = (): Library => {
  const data = base as unknown as Record<string, number[][][]>
  return Object.fromEntries(CATEGORIES.map((c) => [c, (data[c] ?? []).map((clip) => clip.map(unpack))])) as unknown as Library
}

let current = builtIn()
/** The user's files (their text) on top of the built-in animations; returns the names that could not be read. */
export function setAdded(files: { name: string; data: string }[]): string[] {
  const next = builtIn()
  const bad: string[] = []
  for (const f of files) {
    try {
      const own = parseAnimations(JSON.parse(f.data))
      for (const c of CATEGORIES) next[c].push(...own[c])
    } catch {
      bad.push(f.name)
    }
  }
  current = next
  return bad
}

/** Plays the library: clips of a mood in random order while the pose has that mood, idle clips in what is left. */
export class FacePlayer {
  private tracks = new Map<Category, Track>()
  private of: Library | null = null
  private rng: () => number

  constructor(rng: () => number = Math.random) {
    this.rng = rng
  }

  /** Whether there is anything to play for `category`. */
  has(category: Category) {
    return current[category].length > 0
  }

  /** `dt` seconds; `moods` 0..1 as in the pose; `idle`: whether idle clips may play. Null when nothing plays. */
  step(dt: number, moods: Record<Mood, number>, idle = true): FaceFrame | null {
    if (this.of !== current) {
      this.of = current
      this.tracks.clear()
    }
    const sum = MOODS.reduce((s, m) => s + clamp(moods[m], 0, 1), 0)
    let out: FaceFrame | null = null
    for (const c of CATEGORIES) {
      const k = c === 'idle' ? (idle ? clamp(1 - sum, 0, 1) : 0) : clamp(moods[c], 0, 1) / Math.max(1, sum)
      let track = this.tracks.get(c)
      if (k < 0.001 || !current[c].length) {
        // The next time starts a clip from its beginning.
        track?.restart()
        continue
      }
      if (!track) this.tracks.set(c, (track = new Track(current[c], FACE_FPS, this.rng)))
      const f = track.step(dt)!
      out = out ? out.map((v, i) => v + f[i] * k) : f.map((v) => v * k)
    }
    return out
  }
}
