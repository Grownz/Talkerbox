import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Point, Rig, RigPart } from '../src/lib/rig.ts'
import {
  REST,
  apply,
  bendSign,
  blinkMatrix,
  defaultPivot,
  drawRig,
  featherPx,
  isIdentity,
  jointBend,
  mouthOpenPolygon,
  mul,
  partMatrix,
  rigMouthGeo,
  rotateAbout,
  sampleRing,
  scaleAbout,
} from '../src/lib/rigRender.ts'

const near = (a: Point, b: Point, msg?: string) => assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9, `${a} != ${b} ${msg ?? ''}`)
const box = (x0: number, y0: number, x1: number, y1: number): Point[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
const part = (id: string, role: RigPart['role'], polygon: Point[], pivot: Point, parent?: string): RigPart => ({ id, role, polygon, pivot, z: 0, parent })

test('default pivots per role', () => {
  const arm = box(0.6, 0.3, 0.7, 0.6)
  near(defaultPivot('armL', arm), [0.65, 0.3 + 0.3 * 0.08])
  near(defaultPivot('legR', box(0.4, 0.6, 0.5, 1)), [0.45, 0.6 + 0.4 * 0.08])
  near(defaultPivot('handR', box(0.6, 0.6, 0.7, 0.7)), [0.65, 0.608])
  near(defaultPivot('eyeL', box(0.3, 0.2, 0.4, 0.25)), [0.35, 0.225])
  near(defaultPivot('mouth', box(0.4, 0.4, 0.6, 0.5)), [0.5, 0.45])
  near(defaultPivot('custom', []), [0.5, 0.5])
})

test('matrix maths', () => {
  near(apply(rotateAbout(90, [1, 1]), [2, 1]), [1, 2]) // clockwise on screen (y down)
  near(apply(scaleAbout(2, 0.5, [1, 1]), [3, 3]), [5, 2])
  const m = mul(rotateAbout(90, [0, 0]), scaleAbout(2, 1, [0, 0]))
  near(apply(m, [1, 0]), [0, 2]) // scale first, then rotate
  assert.ok(isIdentity(rotateAbout(0, [5, 5])))
  assert.ok(!isIdentity(rotateAbout(1, [5, 5])))
})

test('a hand follows its arm', () => {
  const arm = part('arm-l', 'armL', box(50, 0, 60, 50), [55, 0])
  const hand = part('hand-l', 'handL', box(50, 50, 60, 60), [55, 50], 'arm-l')
  const parts = [arm, hand]
  const pose = { ...REST, armL: 90 }
  // Image 1x1 so pixel and normalised coordinates agree.
  const ma = partMatrix(parts, arm, pose, 1, 1)
  const mh = partMatrix(parts, hand, pose, 1, 1)
  near(apply(ma, [55, 50]), [5, 0]) // the elbow end swings to the left of the shoulder
  near(apply(mh, [55, 50]), [5, 0]) // the wrist goes with it
  near(apply(mh, [55, 60]), [-5, 0])
  assert.ok(isIdentity(partMatrix(parts, hand, REST, 1, 1)))
  // Without a parent the hand stays put.
  assert.ok(isIdentity(partMatrix([arm, { ...hand, parent: undefined }], { ...hand, parent: undefined }, pose, 1, 1)))
  // A (corrupt) parent loop terminates.
  const a = part('a', 'armL', box(0, 0, 1, 1), [0, 0], 'b')
  const b = part('b', 'armR', box(0, 0, 1, 1), [0, 0], 'a')
  assert.ok(Number.isFinite(partMatrix([a, b], a, { ...REST, armL: 10, armR: 10 }, 1, 1)[0]))
})

test('blink: the upper lid travels 2/3 of the eye height, the lower lid 1/3', () => {
  // Eye from y 10 (upper lid) to 40 (lower lid): height 30.
  const half = blinkMatrix(10, 40, 0.5)
  near(apply(half, [3, 10]), [3, 20]) // upper lid down by 0.5 * 2/3 * 30
  near(apply(half, [3, 40]), [3, 35]) // lower lid up by 0.5 * 1/3 * 30
  const shut = blinkMatrix(10, 40, 1)
  near(apply(shut, [3, 10]), [3, 30]) // both meet 2/3 of the way down,
  near(apply(shut, [3, 40]), [3, 30]) // 1/3 above the lower lid
  assert.ok(isIdentity(blinkMatrix(10, 40, 0)))
  near(apply(blinkMatrix(10, 40, 2), [3, 10]), [3, 30]) // clamped
})

test('open mouth scales the interior vertically', () => {
  const mouth = part('mouth', 'mouth', box(0.4, 0.6, 0.6, 0.7), [0.5, 0.65])
  const interior = box(0.45, 0.62, 0.55, 0.68)
  assert.equal(mouthOpenPolygon({ parts: [mouth], mouth: { states: [], interior } }, 0), null)
  assert.equal(mouthOpenPolygon({ parts: [], mouth: { states: [], interior } }, 1), null)
  const full = mouthOpenPolygon({ parts: [mouth], mouth: { states: [], interior } }, 1)!
  full.forEach((p, i) => near(p, interior[i]))
  const half = mouthOpenPolygon({ parts: [mouth], mouth: { states: [], interior } }, 0.5)!
  near(half[0], [0.45, 0.635])
  near(half[2], [0.55, 0.665])
  // Fallback without an open shape: shrunk mouth polygon.
  const fb = mouthOpenPolygon({ parts: [mouth] }, 1)!
  near(fb[0], [0.42, 0.615])
  near(fb[2], [0.58, 0.685])
})

test('eyelid colour is sampled around the eye', () => {
  const w = 40
  const h = 40
  const rgba = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const inEye = x >= 15 && x < 25 && y >= 17 && y < 23
      rgba.set(inEye ? [20, 20, 20, 255] : [200, 160, 120, 255], (y * w + x) * 4)
    }
  assert.equal(sampleRing(rgba, w, h, box(15, 17, 25, 23)), '#c8a078')
  assert.equal(sampleRing(rgba, w, h, [[1, 1]]), null)
  assert.equal(sampleRing(rgba, w, h, box(500, 500, 600, 600)), null)
})

test('viseme shape widens or narrows the Phase 4 mouth; lips switch to the lip geometry', () => {
  const mouth = part('m', 'mouth', box(0.4, 0.6, 0.6, 0.7), [0.5, 0.65])
  const rig = { parts: [mouth], mouth: { states: [] } }
  const width = (pts: Point[] | null) => Math.max(...pts!.map((p) => p[0])) - Math.min(...pts!.map((p) => p[0]))
  assert.deepEqual(mouthOpenPolygon(rig, 1, 0), mouthOpenPolygon(rig, 1))
  assert.ok(width(mouthOpenPolygon(rig, 1, 1)) > width(mouthOpenPolygon(rig, 1, 0)))
  assert.ok(width(mouthOpenPolygon(rig, 1, -1)) < width(mouthOpenPolygon(rig, 1, 0)))
  assert.equal(rigMouthGeo(rig, 100, 100), null, 'no lips')
  const lips = { states: [], lipUpper: box(0.4, 0.6, 0.6, 0.65), lipLower: box(0.4, 0.65, 0.6, 0.7) }
  assert.equal(rigMouthGeo({ parts: [], mouth: lips }, 100, 100), null, 'no mouth part')
  const g = rigMouthGeo({ parts: [mouth], mouth: lips }, 200, 100)!
  assert.ok(Math.abs(g.half - 20) < 1e-9 && Math.abs(g.c[0] - 100) < 1e-9)
  assert.ok(rigMouthGeo({ parts: [mouth], mouth: { ...lips, warp: 1 } }, 200, 100)!.radius > g.radius, 'default warp is below the maximum')
})
test('the base cut for the face warp is the image minus the face outline, nothing joined to the corner', () => {
  // Recording 2D context; just enough canvas for drawRig to cut its textures.
  const calls: [string, unknown[]][] = []
  const ctx = new Proxy({} as Record<string, unknown>, {
    get: (_, k: string) =>
      k === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1 }) : k === 'canvas' ? {} : (...a: unknown[]) => void calls.push([k, a]),
    set: () => true,
  })
  const doc = (globalThis as { document?: unknown }).document
  ;(globalThis as { document?: unknown }).document = { createElement: () => ({ getContext: () => ctx, width: 1, height: 1 }) }
  try {
    const [W, H] = [1500, 2500]
    const n = (x: number, y: number): Point => [x / W, y / H]
    const rig = {
      parts: [part('m', 'mouth', [n(730, 330), n(770, 330), n(750, 340)], n(750, 330))],
      mask: { points: [n(10, 10), n(1490, 10), n(1490, 2490)] },
      mouth: { states: [], lipUpper: [n(730, 330), n(750, 324), n(770, 330)], lipLower: [n(770, 330), n(750, 338), n(730, 330)], warp: 1 },
    } as unknown as Rig
    drawRig(ctx as unknown as CanvasRenderingContext2D, rig, {} as CanvasImageSource, W, H, { ...REST, wide: 0.4 })
    // Replay the path up to the first even-odd clip with the canvas rules: rect() closes its subpath and starts a new
    // one at its corner, lineTo() continues the current subpath.
    const end = calls.findIndex(([k, a]) => k === 'clip' && a[0] === 'evenodd')
    const start = calls.slice(0, end).findLastIndex(([k]) => k === 'beginPath')
    const subs: Point[][] = []
    for (const [k, a] of calls.slice(start + 1, end) as [string, number[]][]) {
      if (k === 'rect') subs.push(box(a[0], a[1], a[0] + a[2], a[1] + a[3]), [[a[0], a[1]]])
      else if (k === 'moveTo') subs.push([[a[0], a[1]]])
      else if (k === 'lineTo') (subs.at(-1) ?? subs[subs.push([]) - 1]).push([a[0], a[1]])
    }
    const used = subs.filter((s) => s.length > 1)
    assert.equal(used.length, 2, 'image rectangle and face outline')
    assert.deepEqual(used[0], box(0, 0, W, H))
    assert.equal(used[1].length, 4)
    assert.ok(used[1].every(([x, y]) => Math.hypot(x - 750, y - 330) < 300), `face outline ${used[1]} reaches the corner`)
  } finally {
    ;(globalThis as { document?: unknown }).document = doc
  }
})

test('a mood cuts the upper face out of the base and warps it; at rest nothing extra is drawn', () => {
  const run = (pose: typeof REST) => {
    const calls: [string, unknown[]][] = []
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, k: string) =>
        k === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1 }) : k === 'canvas' ? {} : (...a: unknown[]) => void calls.push([k, a]),
      set: () => true,
    })
    const doc = (globalThis as { document?: unknown }).document
    ;(globalThis as { document?: unknown }).document = { createElement: () => ({ getContext: () => ctx, width: 1, height: 1 }) }
    try {
      const rig = {
        parts: [
          part('r', 'eyeR', box(0.3, 0.4, 0.45, 0.45), [0.375, 0.425]),
          part('l', 'eyeL', box(0.55, 0.4, 0.7, 0.45), [0.625, 0.425]),
          part('b', 'browL', box(0.55, 0.33, 0.7, 0.35), [0.625, 0.34]),
        ],
        mask: { points: [] },
      } as unknown as Rig
      drawRig(ctx as unknown as CanvasRenderingContext2D, rig, {} as CanvasImageSource, 400, 400, pose)
    } finally {
      ;(globalThis as { document?: unknown }).document = doc
    }
    return calls
  }
  const rest = run(REST)
  assert.equal(rest.filter(([k, a]) => k === 'clip' && a[0] === 'evenodd').length, 0)
  assert.equal(rest.filter(([k]) => k === 'drawImage').length, 1, 'the base alone')
  const glad = run({ ...REST, joy: 1, surprise: 0.5 })
  assert.equal(glad.filter(([k, a]) => k === 'clip' && a[0] === 'evenodd').length, 1)
  assert.ok(glad.filter(([k]) => k === 'drawImage').length > 100, 'base plus the mesh triangles')
  assert.ok(glad.every(([, a]) => (a as unknown[]).every((v) => typeof v !== 'number' || Number.isFinite(v))), 'no NaN drawn')
})

test('a soft part turns about the middle of its top end, like a limb', () => {
  near(defaultPivot('soft', box(0.6, 0.3, 0.7, 0.6)), [0.65, 0.3 + 0.3 * 0.08])
})

test('feather width: at least 3 px, a quarter of a percent of the long side', () => {
  assert.equal(featherPx(300, 200), 3)
  assert.equal(featherPx(1000, 4000), 10)
  assert.equal(featherPx(2048, 1024), 5)
})

test('a hand on a jointed arm follows the forearm; the arm itself and parts above the joint do not bend', () => {
  // Arm from the shoulder (55, 0) down to y 50, elbow at (55, 25); hand below, a patch on the upper arm.
  const arm = { ...part('arm-l', 'armL', box(50, 0, 60, 50), [55, 0]), joint: [55, 25] as Point }
  const hand = part('hand-l', 'handL', box(50, 50, 60, 60), [55, 50], 'arm-l')
  const patch = part('patch', 'custom', box(52, 5, 58, 10), [55, 8], 'arm-l')
  const parts = [arm, hand, patch]
  const bent = { ...REST, elbowL: 90 }
  near(apply(partMatrix(parts, hand, bent, 1, 1), [55, 50]), [30, 25]) // the wrist swings about the elbow
  assert.ok(isIdentity(partMatrix(parts, arm, bent, 1, 1)), 'the limb bends in its mesh, not its matrix')
  assert.ok(isIdentity(partMatrix(parts, patch, bent, 1, 1)), 'above the joint')
  // Bend first, then the shoulder: elbow 90 and shoulder -90 leave the upper arm pointing right, the forearm down.
  near(apply(partMatrix(parts, hand, { ...bent, armL: -90 }, 1, 1), [55, 50]), [80, 25])
  // Without a joint the elbow angle is ignored.
  assert.ok(isIdentity(partMatrix([{ ...arm, joint: undefined }, hand], hand, bent, 1, 1)))
})

test('joint bend: per role, clamped, zero without a joint; flex signs per side', () => {
  const j: Point = [0.5, 0.5]
  const pose = { ...REST, elbowL: 30, elbowR: -40, kneeL: 500, kneeR: -5 }
  assert.equal(jointBend({ role: 'armL', joint: j }, pose), 30)
  assert.equal(jointBend({ role: 'armR', joint: j }, pose), -40)
  assert.equal(jointBend({ role: 'legL', joint: j }, pose), 150)
  assert.equal(jointBend({ role: 'legR', joint: j }, pose), -5)
  assert.equal(jointBend({ role: 'armL' }, pose), 0)
  assert.equal(jointBend({ role: 'handL', joint: j }, pose), 0)
  assert.equal(bendSign('armL') * bendSign('armR'), -1)
  assert.equal(bendSign('legL'), 1)
  // A flex of the arm on the image's right (armL, hanging down) brings its forearm towards the middle (left).
  const arm = { ...part('a', 'armL', box(50, 0, 60, 50), [55, 0]), joint: [55, 25] as Point }
  const hand = part('h', 'handL', box(50, 50, 60, 60), [55, 50], 'a')
  assert.ok(apply(partMatrix([arm, hand], hand, { ...REST, elbowL: bendSign('armL') * 30 }, 1, 1), [55, 50])[0] < 55)
})

test('a bent limb is drawn as a mesh; straight, it is one rigid sprite', () => {
  const run = (pose: typeof REST) => {
    const calls: [string, unknown[]][] = []
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (_, k: string) =>
        k === 'getTransform' ? () => ({ a: 1, b: 0, c: 0, d: 1 }) : k === 'canvas' ? {} : (...a: unknown[]) => void calls.push([k, a]),
      set: () => true,
    })
    const doc = (globalThis as { document?: unknown }).document
    ;(globalThis as { document?: unknown }).document = { createElement: () => ({ getContext: () => ctx, width: 1, height: 1 }) }
    try {
      const rig = {
        parts: [
          { ...part('a', 'armL', box(0.45, 0.1, 0.55, 0.9), [0.5, 0.1]), joint: [0.5, 0.5] },
          part('h', 'handL', box(0.45, 0.9, 0.55, 0.95), [0.5, 0.9], 'a'),
        ],
        mask: { points: [] },
      } as unknown as Rig
      drawRig(ctx as unknown as CanvasRenderingContext2D, rig, {} as CanvasImageSource, 400, 400, pose)
    } finally {
      ;(globalThis as { document?: unknown }).document = doc
    }
    return calls
  }
  const blits = (c: [string, unknown[]][]) => c.filter(([k, a]) => k === 'drawImage' && a.length === 9).length
  const rest = run(REST)
  assert.equal(blits(rest), 0, 'no mesh at rest')
  const bent = run({ ...REST, elbowL: 60 })
  assert.ok(blits(bent) > 50 && blits(bent) <= 400, `${blits(bent)} triangles`)
  assert.equal(rest.filter(([k]) => k === 'drawImage').length, 1, 'the base alone')
  const last = bent.filter(([k]) => k === 'drawImage').at(-1)!
  assert.equal(last[1].length, 3, 'the hand is drawn as one sprite after the arm mesh')
  assert.ok(bent.every(([, a]) => (a as unknown[]).every((v) => typeof v !== 'number' || Number.isFinite(v))), 'no NaN drawn')
})
