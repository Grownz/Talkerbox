// Makes src/lib/faceClips.json from the capture tool's saved animations: node scripts/face-clips.ts <folder>
// (<folder>/<emotion>/*.json). The neutral start and end of each recording are cut off, since a sentence is short.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CATEGORIES, CHANNELS, FACE_FPS, packFrame, parseAnimations, type FaceFrame } from '../src/lib/faceClips.ts'

const MIN_FRAMES = Math.round(1.5 * FACE_FPS)
const MARGIN = 4
/** How much a face does, gaze and blinks left out. */
const activity = (f: FaceFrame) => CHANNELS.reduce((s, n, i) => (n.startsWith('eyes_look') || n.startsWith('eyes_closed') ? s : s + f[i]), 0)

function trim(frames: FaceFrame[]) {
  const level = frames.map(activity)
  const floor = 0.3 * Math.max(...level)
  let from = Math.max(0, level.findIndex((v) => v >= floor) - MARGIN)
  let to = Math.min(frames.length, level.findLastIndex((v) => v >= floor) + 1 + MARGIN)
  while (to - from < MIN_FRAMES && (from > 0 || to < frames.length)) [from, to] = [Math.max(0, from - 1), Math.min(frames.length, to + 1)]
  return frames.slice(from, to)
}

const folder = process.argv[2]
if (!folder) throw new Error('usage: node scripts/face-clips.ts <animations folder>')
const out: Record<string, number[][][]> = {}
for (const category of CATEGORIES) {
  let files: string[] = []
  try {
    files = readdirSync(join(folder, category)).filter((f) => f.endsWith('.json')).sort()
  } catch {
    continue
  }
  out[category] = files.map((f) => trim(parseAnimations(JSON.parse(readFileSync(join(folder, category, f), 'utf8')))[category][0]).map(packFrame))
  console.log(`${category}: ${out[category].length} clips`)
}
writeFileSync(new URL('../src/lib/faceClips.json', import.meta.url), JSON.stringify(out) + '\n')
