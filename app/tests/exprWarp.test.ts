import assert from 'node:assert/strict'
import { test } from 'node:test'
import { exprDisplace, exprGeometry, exprMesh, exprOutline, hasMood, moodSmile, moodWeights, type ExprGeo, type Moods } from '../src/lib/exprWarp.ts'
import type { Point } from '../src/lib/rig.ts'

const NONE: Moods = { joy: 0, sadness: 0, anger: 0, surprise: 0, thinking: 0 }
const only = (k: keyof Moods, v = 1): Moods => ({ ...NONE, [k]: v })
const ellipse = (cx: number, cy: number, rx: number, ry: number): Point[] =>
  Array.from({ length: 16 }, (_, i) => [cx + rx * Math.cos((i / 16) * 2 * Math.PI), cy + ry * Math.sin((i / 16) * 2 * Math.PI)])
const rect = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
// A face 400 px wide: eyes 60 px wide at y 200, brows 40 px above them. eyeL is the character's left (image right).
const FACE = {
  eyeR: ellipse(140, 200, 30, 12),
  eyeL: ellipse(260, 200, 30, 12),
  browR: rect(105, 158, 175, 166),
  browL: rect(225, 158, 295, 166),
}
const geo = (f: Partial<typeof FACE> = FACE) => exprGeometry(f, 400, 500)!
const dy = (g: ExprGeo, m: Moods, p: Point) => exprDisplace(g, m, p)[1]
const maxMove = (g: ExprGeo, m: Moods) => Math.max(...exprMesh(g, m).dst.map((p, i) => Math.hypot(p[0] - g.src[i][0], p[1] - g.src[i][1])))

test('nothing moves at rest', () => {
  const g = geo()
  assert.equal(maxMove(g, NONE), 0)
  assert.ok(!hasMood(NONE) && hasMood(only('joy', 0.05)))
  assert.ok(g.tris.length <= 300, `${g.tris.length} triangles`)
})

test('the mesh border never moves and the eyes stay put', () => {
  const g = geo()
  for (const k of ['joy', 'sadness', 'anger', 'surprise', 'thinking'] as const) {
    const mesh = exprMesh(g, only(k))
    mesh.src.forEach((p, i) => {
      const edge = p[0] === g.x0 || p[0] === g.x1 || p[1] === g.y0 || p[1] === g.y1
      if (edge) assert.deepEqual(mesh.dst[i], p, `${k} moves the border at ${p}`)
    })
    for (const p of [[140, 200], [120, 196], [265, 204], [285, 200]] as Point[]) {
      const d = exprDisplace(g, only(k), p)
      assert.ok(Math.hypot(...d) < 1e-9, `${k} moves the eye at ${p}`)
    }
    assert.ok(maxMove(g, only(k)) > 3, `${k} shows`)
    assert.ok(maxMove(g, only(k)) < 0.35 * 60, `${k} stays small`)
  }
  const [x0, y0, x1, y1] = [g.x0, g.y0, g.x1, g.y1]
  assert.deepEqual(exprOutline(g), [[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
})

test('brows: surprise raises, anger lowers the inner ends, sadness lifts them', () => {
  const g = geo()
  // Inner ends of the brows lie towards the nose (x 200).
  const [innerR, outerR, innerL, outerL]: Point[] = [[172, 162], [108, 162], [228, 162], [292, 162]]
  assert.ok(dy(g, only('surprise'), innerR) < -5 && dy(g, only('surprise'), outerL) < -5, 'surprise raises both brows')
  for (const [inner, outer] of [[innerR, outerR], [innerL, outerL]]) {
    assert.ok(dy(g, only('anger'), inner) > dy(g, only('anger'), outer) + 3, 'anger: inner end lower')
    assert.ok(dy(g, only('anger'), inner) > 0, 'anger lowers the inner end')
    assert.ok(dy(g, only('sadness'), inner) < dy(g, only('sadness'), outer) - 3, 'sadness: inner end higher')
  }
  assert.ok(exprDisplace(g, only('anger'), innerR)[0] > 0 && exprDisplace(g, only('anger'), innerL)[0] < 0, 'anger pulls the brows together')
  assert.ok(dy(g, only('joy'), [140, 225]) < 0, 'joy lifts the cheeks')
  assert.ok(dy(g, only('surprise'), [140, 180]) < 0, 'surprise lifts the upper lid')
  // Thinking: one brow up, the other not.
  assert.ok(dy(g, only('thinking'), [260, 162]) < -3 && dy(g, only('thinking'), [140, 162]) >= 0, 'thinking is asymmetric')
})

test('without brows the eyes alone carry the expression; without both nothing', () => {
  const g = geo({ eyeL: FACE.eyeL, eyeR: FACE.eyeR })
  assert.ok(dy(g, only('surprise'), [140, 176]) < -3, 'an assumed brow above the eye rises')
  assert.ok(exprGeometry({ browL: FACE.browL }, 400, 500), 'brows alone')
  assert.equal(exprGeometry({}, 400, 500), null)
  assert.equal(exprGeometry({ eyeL: [[1, 1], [NaN, 2], [3, 3]] }, 400, 500), null)
  assert.equal(exprGeometry({ eyeL: [[1, 1], [1.5, 1], [1, 1.5]] }, 400, 500), null, 'eye under 2 px')
  // Degenerate brow (a line) and one eye only: finite and no tilt.
  const one = exprGeometry({ eyeR: FACE.eyeR, browR: [[100, 160], [100, 160], [180, 160]] }, 400, 500)!
  for (const k of ['anger', 'thinking'] as const) assert.ok(exprMesh(one, only(k)).dst.flat().every(Number.isFinite))
})

test('an outside displacement (the lip warp) is added, except in the eyes', () => {
  const g = geo()
  const mesh = exprMesh(g, NONE, () => [0, -2])
  mesh.src.forEach((p, i) => {
    const moved = mesh.dst[i][1] - p[1]
    assert.ok(moved <= 0 && moved >= -2)
    if (Math.hypot((p[0] - 140) / 30, (p[1] - 200) / 12) < 1) assert.equal(moved, 0, `eye vertex ${p} moves`)
  })
  assert.ok(mesh.dst.some((p, i) => p[1] - mesh.src[i][1] === -2), 'skin moves fully')
})

test('moods are clamped and a mix never exceeds one full mood', () => {
  assert.deepEqual(moodWeights({ ...NONE, joy: 5, anger: -2, surprise: NaN }), [1, 0, 0, 0, 0])
  const w = moodWeights({ joy: 1, sadness: 1, anger: 0, surprise: 1, thinking: 1 })
  assert.ok(Math.abs(w.reduce((a, b) => a + b) - 1) < 1e-12)
  const g = geo()
  assert.ok(maxMove(g, { joy: 1, sadness: 1, anger: 1, surprise: 1, thinking: 1 }) <= Math.max(...(['joy', 'sadness', 'anger', 'surprise', 'thinking'] as const).map((k) => maxMove(g, only(k)))) + 1e-9)
  assert.ok(moodSmile(only('joy')) > 0.5 && moodSmile(only('sadness')) < -0.5 && moodSmile(only('anger')) < 0)
  assert.equal(moodSmile(NONE), 0)
})
