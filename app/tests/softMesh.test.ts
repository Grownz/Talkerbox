import assert from 'node:assert/strict'
import { test } from 'node:test'
import { movingParts } from '../src/lib/fillUnder.ts'
import type { Point, Rig, RigPart } from '../src/lib/rig.ts'
import { REST } from '../src/lib/rigRender.ts'
import { SoftBodies, deformGeometry, softGeometry } from '../src/lib/softMesh.ts'

const W = 200
const H = 400
// A strand hanging from the pivot at (0.5, 0.25): 20 px wide, 200 px long.
const strand = (over: Partial<RigPart> = {}): RigPart => ({
  id: 'hair',
  role: 'soft',
  polygon: [[0.45, 0.25], [0.55, 0.25], [0.55, 0.75], [0.45, 0.75]],
  pivot: [0.5, 0.25],
  z: 0,
  ...over,
})
const rig = (parts: RigPart[]): Rig => ({
  version: 1,
  id: 'a',
  name: 'A',
  kind: 'portrait',
  image: { file: 'image.png', width: W, height: H },
  mask: { points: [] },
  parts,
  createdAt: 1,
  updatedAt: 1,
})
const near = (a: Point, b: Point) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6, `${a} != ${b}`)

test('geometry: the axis runs from the pivot to the farthest point, grid points sit where they were at rest', () => {
  const geo = softGeometry(strand(), W, H)!
  assert.equal(geo.nodes.length, 7)
  near(geo.nodes[0], [100, 100])
  assert.ok(Math.abs(geo.length - Math.hypot(10, 200)) < 1e-9)
  assert.ok(geo.tris.length > 0 && geo.tris.length <= 2 * 300)
  const rest = deformGeometry(geo, geo.nodes)
  rest.forEach((p, i) => near(p, geo.src[i]))
})

test('geometry: cells away from the polygon are left out, a part without length has no mesh', () => {
  const l: Point[] = [[0.1, 0.1], [0.2, 0.1], [0.2, 0.9], [0.9, 0.9], [0.9, 0.8], [0.1, 0.8]]
  const geo = softGeometry(strand({ polygon: l, pivot: [0.15, 0.1] }), W, H)!
  const used = new Set(geo.tris.flat())
  assert.ok(used.size < geo.src.length * 0.8, `${used.size} of ${geo.src.length}`)
  assert.equal(softGeometry(strand({ polygon: [[0.5, 0.25], [0.501, 0.25], [0.5, 0.251]] }), W, H), null)
})

test('deforming: a swung chain bends the strip, the root end stays, a rigid turn turns the whole strip', () => {
  const geo = softGeometry(strand(), W, H)!
  const n = geo.nodes.length
  const bent = geo.nodes.map(([x, y], i): Point => [x + 30 * (i / (n - 1)) ** 2, y])
  const dst = deformGeometry(geo, bent)
  const top = geo.src.findIndex(([, y]) => y === 100)
  // The root end turns a little with the first segment (about 1 degree), but stays put to within a pixel.
  assert.ok(Math.hypot(dst[top][0] - geo.src[top][0], dst[top][1] - 100) < 1)
  const bottom = geo.src.length - 1
  assert.ok(dst[bottom][0] - geo.src[bottom][0] > 20, `${dst[bottom]}`)
  // 90 degrees about the pivot: (x, y) -> (100 - (y - 100), 100 + (x - 100)).
  const turned = deformGeometry(geo, geo.nodes.map(([x, y]): Point => [100 - (y - 100), 100 + (x - 100)]))
  turned.forEach((p, i) => near(p, [100 - (geo.src[i][1] - 100), 100 + (geo.src[i][0] - 100)]))
})

test('bodies: at rest nothing is drawn as a mesh; a sudden sway swings the soft part, which settles again', () => {
  const b = new SoftBodies(rig([strand(), { ...strand(), id: 'body', role: 'body' }]), W, H)
  assert.equal(b.count, 1)
  assert.equal(b.step(0, REST).size, 0)
  assert.equal(b.step(16, REST).size, 0)
  const swayed = { ...REST, sway: 4 }
  const first = b.step(32, swayed)
  assert.equal(first.size, 1)
  const mesh = first.get('hair')!
  assert.equal(mesh.dst.length, mesh.src.length)
  assert.ok(mesh.dst.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)))
  let t = 32
  let sizes = 1
  for (; t < 6000 && sizes; t += 16) sizes = b.step(t, swayed).size
  assert.equal(sizes, 0, 'the swing dies out under a constant sway')
})

test('fill: soft parts count as moving, with whatever hangs on them', () => {
  const ids = movingParts([{ id: 'h', role: 'soft' }, { id: 'c', role: 'custom', parent: 'h' }, { id: 'e', role: 'eyeL' }])
  assert.deepEqual([...ids].sort(), ['c', 'h'])
})

test('bodies: a vertical push or a lift of the picture makes the soft part spring up and down', () => {
  const tipY = (m: { dst: Point[] }) => Math.max(...m.dst.map((p) => p[1]))
  const base = Math.max(...softGeometry(strand(), W, H)!.src.map((p) => p[1]))
  const a = new SoftBodies(rig([strand()]), W, H)
  a.step(0, REST)
  a.nudge(0, 3)
  const kicked = a.step(16, REST).get('hair')!
  assert.ok(Math.abs(tipY(kicked) - base) > 1, `${tipY(kicked)} vs ${base}`)
  // The picture drops by 20 px: the part, drawn inside that move, hangs back (its tip is above where it belongs).
  const b = new SoftBodies(rig([strand()]), W, H)
  b.step(0, REST, 0)
  const lifted = b.step(16, REST, 20).get('hair')!
  assert.ok(tipY(lifted) < base - 1, `${tipY(lifted)} vs ${base}`)
  assert.equal(b.step(32, REST, 20).size, 1)
})
