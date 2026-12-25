import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Quaternion, Vector3 } from 'three'
import { armPose } from '../src/lib/armPose.ts'
import { compose, EmotionGestures, MOODS, sample } from '../src/lib/gestureRecipes.ts'

const angle = (a: number[], b: number[], k: number) => {
  const dot = [0, 1, 2].reduce((s, j) => s + a[k + j] * b[k + j], 0) / Math.hypot(...a.slice(k, k + 3)) / Math.hypot(...b.slice(k, k + 3))
  return (Math.acos(Math.min(1, dot)) * 180) / Math.PI
}
let seed = 1
const rng = () => ((seed = (seed * 48271) % 2147483647) / 2147483647)
const calm = { joy: 0, sadness: 0, anger: 0, surprise: 0 }
const base = [-0.15, -0.98, 0.05, -0.1, -0.97, 0.2, 0.15, -0.98, 0.05, 0.1, -0.97, 0.2]

test('a wave raises the forearm with the palm forward', () => {
  const rest = sample({ seconds: 4, events: [] }, 1, 0).arms
  assert.ok(rest[0] < 0 && rest[1] < -0.9 && rest[6] > 0 && rest[7] < -0.9, String(rest))
  const wave = sample(compose('greet', 1, rng), 1.5, 0)
  assert.ok(wave.arms[4] > 0.7 && wave.arms[3] < 0 && wave.palm[0] > 0.9)
})

test('a broken recipe stays a finite pose', () => {
  const bad = { seconds: NaN, events: [null, { kind: 'arm', at: 'x', duration: -1, lift: 1e9, bend: NaN }, { kind: 'nope', at: 0, duration: 2 }] }
  for (const r of [bad, {}, null]) {
    const s = sample(r as any, 0.2, 3)
    assert.ok([...s.arms, ...s.head, ...s.palm, s.chest].every(Number.isFinite))
  }
})

test('a mood that sets in gestures once over the idle frame and hands it back', () => {
  const p = new EmotionGestures(rng)
  const same = (a: number[]) => a.every((v, i) => Math.abs(v - base[i]) < 1e-9)
  assert.ok(same(p.step(1 / 30, calm, base).arms))
  let moved = 0
  for (let i = 0; i < 30 * 10; i++) {
    const { arms } = p.step(1 / 30, { ...calm, joy: 0.6 }, base)
    moved = Math.max(moved, angle(arms, base, 0), angle(arms, base, 6))
    if (i > 30 * 8) assert.ok(same(arms), 'a held mood gestures only once')
  }
  assert.ok(moved > 20, `${moved}`)
})

test('arms and palms never jump, also when moods interrupt each other', () => {
  const p = new EmotionGestures(rng)
  const rest = [new Vector3(-1, 0, 0), new Vector3(1, 0, 0)]
  let feel: typeof calm = calm
  let prev: Quaternion[] = []
  let worst = 0
  for (let i = 0; i < 30 * 600; i++) {
    if (i % 47 === 0) feel = { ...calm, [MOODS[Math.floor(rng() * 4)]]: rng() }
    const s = p.step(1 / 30, feel, base)
    if (i % 311 === 0) p.play('greet')
    const next = ([0, 1] as const).flatMap((n) => {
      const q = armPose(s.arms, n * 6, n ? 1 : -1, rest[n], rest[n], 1, s.palm[n])
      const fore = q.upper.clone().multiply(q.lower)
      return [q.upper, fore, fore.clone().multiply(q.hand)]
    })
    if (i) worst = Math.max(worst, ...next.map((q, j) => (q.angleTo(prev[j]) * 180 * 30) / Math.PI))
    prev = next
  }
  console.log(`fastest turn ${worst.toFixed(0)} deg/s`)
  // A palm that flips is several thousand; the elbow's own twist on a fast raise stays below this.
  assert.ok(worst < 1200, `${worst}`)
})

test('a greeting waves once, and a cheerful mood does not cut the wave off', () => {
  const p = new EmotionGestures(rng)
  const feel = { ...calm, joy: 0.6, greet: 1 }
  let raised = 0
  for (let i = 0; i < 30 * 10; i++) {
    const s = p.step(1 / 30, i < 60 ? feel : calm, base)
    if (s.palm[0] > 0.9 && s.arms[4] > 0.5) raised++
  }
  assert.ok(raised > 30, `${raised}`)
})
