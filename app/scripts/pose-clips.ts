// Dev tool: reads arm gestures out of rendered DWPose videos (colored skeleton on black) into
// src/lib/gestureClips.json, which gesturePlayer.ts plays. Needs ffmpeg on PATH.
//   node scripts/pose-clips.ts [folder]
// Takes every DWP_idle*.mp4 and DWP_thinking*.mp4 in the folder (default: the repository root, where git ignores them).
import { execFileSync } from 'node:child_process'
import { readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export type P = [number, number]
type V = [number, number, number]

const FPS = 30
/** DWPose limb colors (controlnet_aux palette). R/L are the person's own sides. */
const NECK_R = [255, 0, 0]
const NECK_L = [255, 85, 0]
const UPPER = [[255, 170, 0], [170, 255, 0]] // R, L
const LOWER = [[255, 255, 0], [85, 255, 0]]
/** Right wrist dot; the same color as the left upper arm, which a close-up does not show. */
const WRIST_R = [170, 255, 0]

/**
 * The two ends of the limb drawn in `color`, or null. Only pixels with the color 2 px around them count, which drops the
 * thin hand lines; blobs under a quarter of the largest one (joint dots of the same color) are dropped too.
 */
export function limbEnds(rgb: Uint8Array, w: number, h: number, color: number[], minArea = 30): [P, P] | null {
  const is = (i: number) => (rgb[i * 3] - color[0]) ** 2 + (rgb[i * 3 + 1] - color[1]) ** 2 + (rgb[i * 3 + 2] - color[2]) ** 2 < 40 ** 2
  const mask = new Uint8Array(w * h)
  for (let y = 2; y < h - 2; y++)
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x
      if (is(i) && is(i - 2) && is(i + 2) && is(i - 2 * w) && is(i + 2 * w)) mask[i] = 1
    }
  const blobs: number[][] = []
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    mask[i] = 0
    const blob = [i]
    for (let k = 0; k < blob.length; k++)
      for (const j of [blob[k] - 1, blob[k] + 1, blob[k] - w, blob[k] + w])
        if (mask[j]) {
          mask[j] = 0
          blob.push(j)
        }
    blobs.push(blob)
  }
  const big = Math.max(0, ...blobs.map((b) => b.length))
  if (big < minArea) return null
  const pts = blobs.filter((b) => b.length * 4 >= big).flat().map((i): P => [i % w, Math.floor(i / w)])
  const mean = [0, 1].map((a) => pts.reduce((s, p) => s + p[a], 0) / pts.length)
  let xx = 0, xy = 0, yy = 0
  for (const [x, y] of pts) {
    xx += (x - mean[0]) ** 2
    xy += (x - mean[0]) * (y - mean[1])
    yy += (y - mean[1]) ** 2
  }
  const a = 0.5 * Math.atan2(2 * xy, xx - yy)
  const along = pts.map((p) => (p[0] - mean[0]) * Math.cos(a) + (p[1] - mean[1]) * Math.sin(a))
  const end = (t: number): P => [mean[0] + t * Math.cos(a), mean[1] + t * Math.sin(a)]
  return [end(Math.min(...along)), end(Math.max(...along))]
}

const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1])
/** The limb's ends ordered from the end nearest to `start`. */
const from = (start: P, [a, b]: [P, P]): [P, P] => (dist(start, a) <= dist(start, b) ? [a, b] : [b, a])
const unit = (v: V): V => {
  const l = Math.hypot(...v) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
const percentile = (v: number[], q: number) => [...v].sort((a, b) => a - b)[Math.floor(q * (v.length - 1))]
/** Gaps run straight from the value before to the value after; at the ends the nearest value holds. */
export function fill(list: (number[] | null)[], otherwise: number[]): number[][] {
  const known = list.flatMap((v, i) => (v ? [i] : []))
  if (!known.length) return list.map(() => otherwise)
  let k = 0
  return list.map((_, i) => {
    while (k + 1 < known.length && known[k + 1] <= i) k++
    const [a, b] = [known[k], known[Math.min(k + 1, known.length - 1)]]
    const t = b > a ? Math.min(1, Math.max(0, (i - a) / (b - a))) : 0
    return list[a]!.map((v, n) => v + (list[b]![n] - v) * t)
  })
}

/**
 * Takes the jitter of the pose detection out of a series of frames: a median drops single wrong frames (a limb read the
 * wrong way round), a gaussian of `sigma` frames rounds off the rest. The ends repeat the first and last frame.
 */
export function smooth(frames: number[][], sigma: number, median = 0): number[][] {
  const at = (list: number[][], i: number) => list[Math.min(list.length - 1, Math.max(0, i))]
  const steady = median
    ? frames.map((f, i) => f.map((_, k) => Array.from({ length: 2 * median + 1 }, (_, d) => at(frames, i + d - median)[k]).sort((a, b) => a - b)[median]))
    : frames
  const r = Math.ceil(2.5 * sigma)
  const weights = Array.from({ length: 2 * r + 1 }, (_, d) => Math.exp(-((d - r) ** 2) / (2 * sigma * sigma)))
  const total = weights.reduce((a, b) => a + b, 0)
  return steady.map((f, i) => f.map((_, k) => weights.reduce((s, w, d) => s + w * at(steady, i + d - r)[k], 0) / total))
}

/**
 * Depth from foreshortening: a bone that looks shorter than it is points towards the camera (never away: a gesture is in
 * front of the body). A forearm pointing across the body is also brought forward, so it does not go through it.
 */
export function armDirs(upper: P, lower: P, lenU: number, lenL: number, side: -1 | 1): number[] {
  const dir = (v: P, len: number, forward: number): V => {
    const p = Math.min(1, Math.hypot(...v) / len)
    const [x, y] = unit([v[0], -v[1], 0])
    return unit([x * p, y * p, Math.max(forward, Math.sqrt(1 - p * p))])
  }
  // side -1: the person's right arm, on the image's left, where +x is towards the body.
  const inward = Math.max(0, (-side * lower[0]) / (Math.hypot(...lower) || 1))
  return [...dir(upper, lenU, 0.25 * inward), ...dir(lower, lenL, 0.6 * inward)]
}

/**
 * Elbow of an arm the video does not show: two bones of 0.93 and 0.82 shoulder widths from the shoulder to the wrist,
 * the elbow down and a little out. `to` is the wrist from the shoulder in shoulder widths (x right, y up, z forward).
 */
export function solveArm(to: V): number[] {
  const [a, b] = [0.93, 0.82]
  const d = Math.min(a + b - 0.01, Math.max(a - b + 0.01, Math.hypot(...to)))
  const u = unit(to)
  const pole: V = [-0.3, -1, 0.2]
  const k = pole[0] * u[0] + pole[1] * u[1] + pole[2] * u[2]
  const side = unit([pole[0] - k * u[0], pole[1] - k * u[1], pole[2] - k * u[2]])
  const along = (a * a - b * b + d * d) / (2 * d)
  const out = Math.sqrt(Math.max(0, a * a - along * along))
  const elbow = u.map((v, i) => v * along + side[i] * out) as V
  return [...unit(elbow), ...unit(u.map((v, i) => v * d - elbow[i]) as V)]
}

const HANGING = { R: [-0.14, -0.99, 0, -0.14, -0.98, 0.1], L: [0.14, -0.99, 0, 0.14, -0.98, 0.1] }

/** Smoothing, frames at FPS: the median reaches this far to each side, then the gaussian of the pixels and of the result. */
const MEDIAN = 4
const SIGMA_IN = 3
const SIGMA_OUT = 4

/** The finished frames: smoothed once more, every direction at length 1, rounded. */
const finish = (frames: number[][]) =>
  smooth(frames, SIGMA_OUT).map((f) => [0, 3, 6, 9].flatMap((k) => unit(f.slice(k, k + 3) as V)).map((v) => Math.round(v * 1000) / 1000))

function readClip(file: string): number[][] {
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file])
    .toString().trim().split(',').map(Number)
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `fps=${FPS}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 2 ** 30 })
  // Per side and frame: upper arm and forearm in pixels.
  const arms: (number[] | null)[][] = [[], []]
  const wrists: (number[] | null)[] = []
  for (let at = 0; at + w * h * 3 <= raw.length; at += w * h * 3) {
    const f = raw.subarray(at, at + w * h * 3)
    const neck = [NECK_R, NECK_L].map((c) => limbEnds(f, w, h, c))
    // The neck is the end the two collar bones share; the other ends are the shoulders.
    let shoulders: P[] | null = null
    if (neck[0] && neck[1]) {
      const [r, l] = neck as [[P, P], [P, P]]
      const pairs = r.flatMap((p, i) => l.map((q, j) => ({ d: dist(p, q), i, j })))
      const m = pairs.reduce((a, b) => (b.d < a.d ? b : a))
      shoulders = [r[1 - m.i], l[1 - m.j]]
    }
    const dot = shoulders && limbEnds(f, w, h, WRIST_R, 3)
    if (shoulders && dot) {
      const width = dist(shoulders[0], shoulders[1])
      const wrist: P = [(dot[0][0] + dot[1][0]) / 2, (dot[0][1] + dot[1][1]) / 2]
      wrists.push([(wrist[0] - shoulders[0][0]) / width, (shoulders[0][1] - wrist[1]) / width, 0.6])
    } else wrists.push(null)
    for (const side of [0, 1]) {
      const u = limbEnds(f, w, h, UPPER[side])
      const l = limbEnds(f, w, h, LOWER[side])
      if (!shoulders || !u || !l) {
        arms[side].push(null)
        continue
      }
      const [a, elbow] = from(shoulders[side], u)
      const [b, wrist] = from(elbow, l)
      arms[side].push([elbow[0] - a[0], elbow[1] - a[1], wrist[0] - b[0], wrist[1] - b[1]])
    }
  }
  // A close-up shows neither forearm: the arm is solved from where the hand is.
  if (arms.every((list) => list.filter(Boolean).length < list.length / 2)) {
    console.log(`${file}: close-up, wrist found in ${wrists.filter(Boolean).length}/${wrists.length} frames`)
    const hand = smooth(fill(wrists, [0.3, -0.15, 0.6]), SIGMA_IN, MEDIAN)
    return finish(hand.map((t) => [...solveArm(t as V), ...HANGING.L]))
  }
  const sides = arms.map((list, i) => {
    const found = list.filter((a): a is number[] => a !== null)
    console.log(`${file}: ${i ? 'left' : 'right'} arm found in ${found.length}/${list.length} frames`)
    if (!found.length) return list.map(() => (i ? HANGING.L : HANGING.R))
    // Most frames show a bone at (nearly) its full length.
    const [lenU, lenL] = [0, 2].map((k) => percentile(found.map((a) => Math.hypot(a[k], a[k + 1])), 0.9))
    return smooth(fill(list, found[0]), SIGMA_IN, MEDIAN).map(([ux, uy, lx, ly]) => armDirs([ux, uy], [lx, ly], lenU, lenL, i ? 1 : -1))
  })
  return finish(sides[0].map((r, i) => [...r, ...sides[1][i]]))
}

/** The clip kind a video file name asks for, or null: DWP_idle*.mp4, DWP_thinking*.mp4. */
export const clipKind = (name: string) => (/^DWP_(idle|thinking).*\.mp4$/i.exec(name)?.[1].toLowerCase() ?? null) as 'idle' | 'thinking' | null

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url))
  const clips: Record<'idle' | 'thinking', number[][][]> = { idle: [], thinking: [] }
  for (const name of readdirSync(folder).sort()) {
    const kind = clipKind(name)
    if (kind) clips[kind].push(readClip(join(folder, name)))
    else if (/^DWP_/i.test(name)) console.warn(`${name}: skipped, expected DWP_idle*.mp4 or DWP_thinking*.mp4`)
  }
  // Without idle clips the app would lose its gestures: keep the file as it is.
  if (!clips.idle.length) throw new Error(`No DWP_idle*.mp4 in ${folder}`)
  writeFileSync(new URL('../src/lib/gestureClips.json', import.meta.url), JSON.stringify({ fps: FPS, ...clips }))
  console.log(`${clips.idle.length} idle and ${clips.thinking.length} thinking clips written`)
}
