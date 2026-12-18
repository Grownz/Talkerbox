import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bendGeometry, limbChain, limbGeometry, pastJoint, type LimbGeo } from '../src/lib/limbMesh.ts'
import type { Point, RigPart } from '../src/lib/rig.ts'

const W = 400
const H = 400
// An arm hanging from the shoulder at (200, 40): 40 px wide, 320 px long, elbow halfway.
const arm = (over: Partial<RigPart> = {}): RigPart => ({
  id: 'arm',
  role: 'armL',
  polygon: [[0.45, 0.1], [0.55, 0.1], [0.55, 0.9], [0.45, 0.9]],
  pivot: [0.5, 0.1],
  joint: [0.5, 0.5],
  z: 0,
  ...over,
})
const rot = (deg: number, [px, py]: Point, [x, y]: Point): Point => {
  const r = (deg * Math.PI) / 180
  return [px + Math.cos(r) * (x - px) - Math.sin(r) * (y - py), py + Math.sin(r) * (x - px) + Math.cos(r) * (y - py)]
}
const near = (a: Point, b: Point, eps = 1e-6) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < eps, `${a} != ${b}`)
const area = (p: Point[], [a, b, c]: number[]) => (p[b][0] - p[a][0]) * (p[c][1] - p[a][1]) - (p[c][0] - p[a][0]) * (p[b][1] - p[a][1])

/** Every triangle keeps its orientation and some area: nothing folds over. */
function noFold(geo: LimbGeo, dst: Point[], msg: string) {
  assert.ok(dst.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)), `NaN ${msg}`)
  for (const t of geo.tris) {
    const a0 = area(geo.src, t)
    const a1 = area(dst, t)
    assert.ok(Math.sign(a0) === Math.sign(a1) && Math.abs(a1) > Math.abs(a0) * 0.02, `fold ${msg}: ${a0} -> ${a1}`)
  }
}

test('chain: pivot, joint, farthest point; none without a joint or with a segment of no length', () => {
  const c = limbChain(arm(), W, H)!
  near(c[0], [200, 40])
  near(c[1], [200, 200])
  assert.ok(c[2][1] === 360)
  assert.equal(limbChain(arm({ joint: undefined }), W, H), null)
  assert.equal(limbChain(arm({ joint: [0.5, 0.1] }), W, H), null)
  assert.ok(pastJoint(c, [200, 300]) && !pastJoint(c, [200, 100]))
})

test('bend 0 is the rest picture; the triangle count is bounded', () => {
  const geo = limbGeometry(arm(), W, H, 4)!
  assert.ok(geo.tris.length > 50 && geo.tris.length <= 400, `${geo.tris.length}`)
  bendGeometry(geo, 0).forEach((p, i) => near(p, geo.src[i]))
  assert.equal(limbGeometry(arm({ joint: undefined }), W, H), null)
  // The grid reaches the margin beyond the polygon (for the feathered edge).
  assert.ok(Math.min(...geo.src.map((p) => p[0])) <= 180 - 4 + 1e-9)
})

test('bend turns the lower segment about the joint, the upper one stays', () => {
  const geo = limbGeometry(arm(), W, H, 4)!
  for (const deg of [30, -60, 100, 150]) {
    const dst = bendGeometry(geo, deg)
    geo.src.forEach((p, i) => {
      if (p[1] > 290) near(dst[i], rot(deg, [200, 200], p), 1e-6)
      if (p[1] < 110) near(dst[i], p, 1e-9)
    })
  }
})

test('no tears, NaN or folds from 0 to 150 degrees, straight or drawn bent', () => {
  // Drawn bent: the forearm leaves the elbow 30 degrees off the upper arm.
  const bent: Point[] = [[0.45, 0.1], [0.55, 0.1], [0.55, 0.5], [0.55 + 0.35 * 0.5, 0.5 + 0.35 * 0.866], [0.45 + 0.35 * 0.5 - 0.05, 0.5 + 0.35 * 0.866 + 0.0866], [0.45, 0.53]]
  for (const [name, part] of [['straight', arm()], ['bent', arm({ polygon: bent })]] as const) {
    const geo = limbGeometry(part, W, H, 4)!
    for (let deg = -150; deg <= 150; deg += 10) {
      // The drawn-bent arm only bends up to 150 degrees in all (its 30 plus 120 more), as an elbow would.
      if (name === 'bent' && deg < -120) continue
      noFold(geo, bendGeometry(geo, deg), `${name} ${deg}`)
    }
  }
})

test('the bend eases in over the joint: neighbouring points turn by nearly the same amount', () => {
  const geo = limbGeometry(arm(), W, H, 0)!
  const dst = bendGeometry(geo, 90)
  for (const [a, b] of geo.tris.flatMap(([x, y, z]) => [[x, y], [y, z]])) {
    const d0 = Math.hypot(geo.src[a][0] - geo.src[b][0], geo.src[a][1] - geo.src[b][1])
    const d1 = Math.hypot(dst[a][0] - dst[b][0], dst[a][1] - dst[b][1])
    assert.ok(d1 < d0 * 2.5 && d1 > d0 * 0.2, `${d0} -> ${d1}`)
  }
})

test('a stubby limb with its joint near the shoulder bends only as far as its short blend zone takes without folding', () => {
  // 80 px wide, 120 px long, joint 24 px below the shoulder: the blend zone is clamped well below what 150 degrees need.
  const stub = arm({ polygon: [[0.4, 0.1], [0.6, 0.1], [0.6, 0.4], [0.4, 0.4]], joint: [0.5, 0.16] })
  const geo = limbGeometry(stub, W, H, 4)!
  assert.ok(geo.maxBend > 10 && geo.maxBend < 100, `${geo.maxBend}`)
  for (const deg of [geo.maxBend, -geo.maxBend, geo.maxBend / 2]) noFold(geo, bendGeometry(geo, deg), `stub ${deg}`)
  assert.equal(limbGeometry(arm(), W, H, 4)!.maxBend, 150, 'a long limb keeps the full range')
})
