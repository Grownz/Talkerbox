import { test } from 'node:test'
import assert from 'node:assert/strict'
import { GesturePlayer, FADE } from '../src/lib/gesturePlayer.ts'
import { armDirs, clipKind, fill, limbEnds, smooth, solveArm } from '../scripts/pose-clips.ts'

const clip = (v: number, frames: number) => Array.from({ length: frames }, () => [v])

test('idle clips follow each other without a jump, thinking takes over', () => {
  const p = new GesturePlayer({ fps: 10, idle: [clip(0, 30), clip(1, 30)], thinking: [clip(5, 30)] }, () => 0)
  const seen: number[] = []
  for (let i = 0; i < 100; i++) seen.push(p.step(0.1, 0)![0])
  assert.ok(seen.includes(0) && seen.includes(1))
  for (let i = 1; i < seen.length; i++) assert.ok(Math.abs(seen[i] - seen[i - 1]) <= 0.2, `jump at ${i}, fade ${FADE}`)
  assert.equal(p.step(0.1, 1)![0], 5)
  assert.equal(new GesturePlayer({ fps: 10, idle: [], thinking: [] }).step(0.1, 1), null)
})

test('clips are picked by name, gaps bridged, single wrong frames dropped', () => {
  assert.deepEqual(['DWP_idle01.mp4', 'dwp_Thinking.MP4', 'DWP_wave.mp4', 'idle.mp4'].map(clipKind), ['idle', 'thinking', null, null])
  assert.deepEqual(fill([null, [0], null, [4], null], [9]).flat(), [0, 0, 2, 4, 4])
  assert.ok(smooth([[1], [1], [-1], [1], [1]], 1, 1).every(([v]) => Math.abs(v - 1) < 1e-9))
})

test('a drawn limb is found by its color, thin lines are not', () => {
  const [w, h] = [60, 40]
  const rgb = new Uint8Array(w * h * 3)
  const set = (x: number, y: number) => rgb.set([255, 170, 0], (y * w + x) * 3)
  for (let x = 10; x <= 40; x++) for (let y = 16; y <= 23; y++) set(x, y)
  for (let y = 0; y < h; y++) set(55, y)
  const [a, b] = limbEnds(rgb, w, h, [255, 170, 0])!.sort((p, q) => p[0] - q[0])
  assert.ok(Math.abs(a[0] - 12) <= 1 && Math.abs(b[0] - 38) <= 1 && Math.abs(a[1] - 19.5) <= 1)
  assert.equal(limbEnds(rgb, w, h, [0, 255, 0]), null)
})

test('a shortened bone points to the camera, an unseen elbow is solved', () => {
  // Right arm hanging at full length, forearm seen at half its length across the body.
  const [ux, uy, uz, lx, ly, lz] = armDirs([0, 100], [50, 0], 100, 100, -1)
  assert.ok(uy < -0.9 && lx > 0 && lz > 0.8 && Math.abs(ly) < 1e-9)
  const d = solveArm([0.3, -0.15, 0.6])
  assert.ok(d[1] < 0 && d[4] > 0, 'elbow below the shoulder, forearm up')
  const wrist = [0, 1, 2].map((i) => d[i] * 0.93 + d[i + 3] * 0.82)
  assert.ok(Math.hypot(wrist[0] - 0.3, wrist[1] + 0.15, wrist[2] - 0.6) < 1e-6)
})
