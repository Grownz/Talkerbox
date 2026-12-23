import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vector3 } from 'three'
import { clearArms, outline, push, type Body } from '../src/lib/armClear.ts'

/** A round trunk of radius `r` from 0.5 to 1.5 m, arms from shoulders at its sides. */
function body(r: number): Body {
  const points: Vector3[] = []
  for (let y = 0.5; y <= 1.5; y += 0.01) for (let a = 0; a < 6.28; a += 0.1) points.push(new Vector3(r * Math.sin(a), y, r * Math.cos(a)))
  const arm = (side: number) => ({ shoulder: new Vector3(side * (r + 0.05), 1.4, 0), upper: 0.27, fore: 0.25, hand: 0.17, radius: 0.035 })
  return { ...outline(points, 0, 0), arms: [arm(-1), arm(1)] }
}

/** Shortest distance from the trunk's axis along both forearms and hands, and how far the right one is in front where they cross. */
function measure(b: Body, g: number[]) {
  const arms = b.arms.map((a, i) => {
    const u = new Vector3().fromArray(g, i * 6)
    const f = new Vector3().fromArray(g, i * 6 + 3)
    const elbow = a.shoulder.clone().addScaledVector(u, a.upper)
    return (t: number) => elbow.clone().addScaledVector(f, t)
  })
  let near = Infinity
  for (const at of arms) for (let t = 0; t <= 0.42; t += 0.01) near = Math.min(near, Math.hypot(at(t).x, at(t).z))
  return { near, arms }
}

test('arms are bent out of the body, whatever its size', () => {
  // Forearms straight across the body at elbow height.
  const across = [0, -1, 0, 1, 0, 0, 0, -1, 0, -1, 0, 0]
  for (const r of [0.1, 0.16, 0.22]) {
    const b = body(r)
    assert.ok(measure(b, across).near < r)
    const got = clearArms(b, across)
    assert.ok(measure(b, got).near > r, `radius ${r}: ${measure(b, got).near}`)
    for (let k = 0; k < 12; k += 3) assert.ok(Math.abs(Math.hypot(got[k], got[k + 1], got[k + 2]) - 1) < 1e-6)
  }
})

test('arms clear of the body stay as they are, nothing is pushed to the back', () => {
  const b = body(0.15)
  const out = [-0.5, -0.87, 0, -0.5, -0.87, 0, 0.5, -0.87, 0, 0.5, -0.87, 0]
  clearArms(b, out).forEach((v, i) => assert.ok(Math.abs(v - out[i]) < 0.01))
  assert.ok(push(b, new Vector3(0.02, 1, -0.05), 0.03, 1).z > 0)
  assert.equal(push(b, new Vector3(0, 2, 0), 0.03, 1).length(), 0)
})
