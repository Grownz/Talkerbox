// Humanoid bones from the SHAPE of a skeleton, for models whose bone names say nothing (auto-riggers write `bone_0`,
// `bone_1` …): the fallback of humanoidMap.ts's name resolver. Pure and without three.js (tests/humanoidShape.test.ts);
// vrmPuppet.ts (glbVrm) and fbxConvert.ts (placement) pass the joints' parents and rest-pose world positions.
//
// For each joint with at least two children and each of the six axis directions as "up", it tries to read a figure:
// the joint is the hips if one child's subtree rises to the head (the spine: a mostly vertical chain, followed through
// the most central child at each fork, so ears and hair are not taken) and two reach down to the floor on opposite
// sides (the legs, followed to their lowest point; they may hang from a pelvis bone beside the spine). The arms are the two side branches of the spine below the head that
// reach furthest sideways, on opposite sides (tails, ears and hair reach less far); each is followed to the joint where
// its fingers fork (else its end). A short first segment is a clavicle; the elbow is the joint halfway along the arm.
// Left is +x (the figure faces +z, as VRM 1.0 and every import here); +z is the side axis for a figure lying along x.
// The best reading (most bones, highest confidence) wins; null when none fits, so a quadruped, a prop or a tiny
// skeleton is not animated as a person.
import type { HumanBone } from './humanoidMap.ts'

export interface Joint {
  /** Index of the parent joint, -1 for a root (a parent outside the list counts as none). */
  parent: number
  /** Rest-pose world position (any unit). */
  pos: readonly [number, number, number]
}
export interface ShapeGuess {
  bones: Partial<Record<HumanBone, number>>
  /** 0..1 per found bone: how clear the rule that chose it was. */
  confidence: Partial<Record<HumanBone, number>>
}

type V = readonly [number, number, number]
const AXES: V[] = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const dist = (a: V, b: V) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Fewer joints than a head, a spine and four limbs can have. */
export const MIN_JOINTS = 7
/** Shares of the figure's height along "up". */
const SPINE_RISE = 0.2
const LEG_DROP = 0.3
const FLOOR = 0.1
const ARM_REACH = 0.08
const ARM_LENGTH = 0.2
const UPPER_HALF = 0.4
/** A spine chain at least this vertical (cosine of hips -> head against up): a quadruped's is not. */
const UPRIGHT = 0.7
/** A first arm segment shorter than this share of the arm is a clavicle. */
const CLAVICLE = 0.3
/** A leg joint this close to the leg's lowest point (share of the leg's height) is the foot. */
const FOOT = 0.15

export function shapeHumanoid(joints: readonly Joint[]): ShapeGuess | null {
  const n = joints.length
  if (n < MIN_JOINTS) return null
  const kids: number[][] = joints.map(() => [])
  joints.forEach((j, i) => {
    if (Number.isInteger(j.parent) && j.parent >= 0 && j.parent < n && j.parent !== i) kids[j.parent].push(i)
  })
  // Subtrees in pre-order; `seen` guards against a parent cycle in bad input.
  const subtree = (r: number) => {
    const out: number[] = []
    const seen = new Set<number>()
    const stack = [r]
    while (stack.length) {
      const i = stack.pop()!
      if (seen.has(i)) continue
      seen.add(i)
      out.push(i)
      stack.push(...kids[i])
    }
    return out
  }
  const subs = joints.map((_, i) => subtree(i))
  const pos = joints.map((j) => j.pos.map((v) => (Number.isFinite(v) ? v : 0)) as unknown as V)
  let best: { g: ShapeGuess; score: number } | null = null
  for (const up of AXES) {
    const ys = pos.map((p) => dot(p, up))
    const height = Math.max(...ys) - Math.min(...ys)
    if (!(height > 0)) continue
    const side: V = up[0] !== 0 ? [0, 0, 1] : [1, 0, 0]
    for (let h = 0; h < n; h++) {
      if (kids[h].length < 2) continue
      const g = read(h, up, side, height)
      if (g && (!best || g.score > best.score)) best = g
    }
  }
  return best?.g ?? null

  function read(h: number, up: V, side: V, H: number): { g: ShapeGuess; score: number } | null {
    const y = (i: number) => dot(pos[i], up) - dot(pos[h], up)
    const x = (i: number) => dot(pos[i], side) - dot(pos[h], side)
    const top = (c: number) => Math.max(...subs[c].map(y))
    const low = (c: number) => subs[c].reduce((a, i) => (y(i) < y(a) ? i : a), c)
    const floor = Math.min(...pos.map((p) => dot(p, up))) - dot(pos[h], up)
    const bones: ShapeGuess['bones'] = {}
    const confidence: ShapeGuess['confidence'] = {}
    const set = (b: HumanBone, i: number | undefined, c: number) => {
      if (i === undefined) return
      bones[b] = i
      confidence[b] = c
    }
    const pathLen = (chain: number[], a: number, b: number) => {
      let s = 0
      for (let k = a; k < b; k++) s += dist(pos[chain[k]], pos[chain[k + 1]])
      return s
    }
    /** The joint of chain[a..b] (exclusive) halfway along the path. */
    const middle = (chain: number[], a: number, b: number) => {
      let at = -1
      let bestGap = Infinity
      for (let k = a + 1; k < b; k++) {
        const gap = Math.abs(pathLen(chain, a, k) - pathLen(chain, k, b))
        if (gap < bestGap) [at, bestGap] = [k, gap]
      }
      return at
    }

    // Spine: the child rising highest, followed upward through the most central child.
    const spineRoot = kids[h].reduce((a, c) => (top(c) > top(a) ? c : a))
    if (top(spineRoot) < SPINE_RISE * H) return null
    const chain = [spineRoot]
    for (;;) {
      const cur = chain[chain.length - 1]
      const rising = kids[cur].filter((c) => top(c) > y(cur) && !chain.includes(c))
      if (!rising.length) break
      chain.push(rising.reduce((a, c) => (Math.abs(x(c)) < Math.abs(x(a)) || (Math.abs(x(c)) === Math.abs(x(a)) && top(c) > top(a)) ? c : a)))
    }
    const crown = chain[chain.length - 1]
    const rise = dist(pos[crown], pos[h])
    if (y(crown) < SPINE_RISE * H || y(crown) < UPRIGHT * rise) return null

    // Legs: the two other children reaching lowest, down to the floor, on opposite sides.
    const reaching = (cs: number[]) => cs.map((c) => ({ c, end: low(c) })).filter(({ end }) => y(end) <= -LEG_DROP * H && y(end) - floor <= FLOOR * H)
    let below = reaching(kids[h].filter((c) => c !== spineRoot))
    // One child for both legs is a pelvis bone (Daz: hip -> pelvis -> thighs).
    if (below.length === 1) below = reaching(kids[below[0].c])
    const legs = below
      .sort((a, b) => y(a.end) - y(b.end))
      .slice(0, 2)
    if (legs.length < 2 || Math.sign(x(legs[0].end)) === Math.sign(x(legs[1].end)) || x(legs[0].end) === 0) return null

    // Arms: per side the branch off the spine (upper part, below the crown) reaching furthest sideways.
    const arms: { left?: { k: number; c: number; reach: number }; right?: { k: number; c: number; reach: number } } = {}
    for (const [ci, k] of chain.entries()) {
      if (k === crown || y(k) < UPPER_HALF * y(crown)) continue
      for (const c of kids[k]) {
        if (c === chain[ci + 1]) continue
        const far = subs[c].reduce((a, i) => (Math.abs(x(i) - x(k)) > Math.abs(x(a) - x(k)) ? i : a), c)
        const reach = Math.abs(x(far) - x(k))
        const length = Math.max(...subs[c].map((i) => dist(pos[i], pos[c]))) + dist(pos[c], pos[k])
        if (reach < ARM_REACH * H || length < ARM_LENGTH * H) continue
        const s = x(far) > x(k) ? 'left' : 'right'
        if (!arms[s] || reach > arms[s]!.reach) arms[s] = { k, c, reach }
      }
    }
    if (!arms.left || !arms.right) return null

    // Spine bones up to the highest arm branch; neck and head above it.
    const branch = Math.max(chain.indexOf(arms.left.k), chain.indexOf(arms.right.k))
    const torso = chain.slice(0, branch + 1)
    const neckHead = chain.slice(branch + 1)
    set('hips', h, 0.9)
    set('spine', torso[0], 0.8)
    if (torso.length >= 2) set('chest', torso[torso.length >= 4 ? torso.length - 2 : 1], 0.7)
    if (torso.length >= 3) set('upperChest', torso[torso.length - 1], 0.7)
    const k = neckHead.length
    if (!k) return null
    // A leaf at the top of three or more joints is an end bone (HeadTop_End): the head is the joint below it.
    const end = k >= 3 && !kids[neckHead[k - 1]].length ? 1 : 0
    set('head', neckHead[k - 1 - end], k === 1 ? 0.6 : 0.85)
    if (k - end >= 2) set('neck', neckHead[k - 2 - end], 0.8)

    for (const s of ['left', 'right'] as const) {
      const a = [arms[s]!.c]
      for (;;) {
        const cur = a[a.length - 1]
        const next = kids[cur].reduce<number | null>((b, c) => {
          const r = (i: number) => Math.max(...subs[i].map((j) => Math.abs(x(j))))
          return b === null || r(c) > r(b) ? c : b
        }, null)
        if (next === null) break
        a.push(next)
      }
      // The hand is where the fingers fork, else the end of the chain.
      let hand = a.findIndex((j, i) => i >= 1 && kids[j].length >= 2)
      const forked = hand >= 0
      if (!forked) hand = a.length - 1
      const clavicle = hand >= 3 && dist(pos[a[0]], pos[a[1]]) <= CLAVICLE * pathLen(a, 0, hand)
      const u = clavicle ? 1 : 0
      if (clavicle) set(`${s}Shoulder`, a[0], 0.7)
      if (hand <= u) {
        set(`${s}UpperArm`, a[u], 0.4)
        continue
      }
      set(`${s}UpperArm`, a[u], clavicle || hand === 2 ? 0.85 : 0.65)
      const elbow = middle(a, u, hand)
      if (elbow >= 0) set(`${s}LowerArm`, a[elbow], 0.8)
      set(`${s}Hand`, a[hand], forked ? 0.85 : 0.6)
    }

    for (const { c } of legs) {
      const s = x(low(c)) > 0 ? 'left' : 'right'
      const l = [c]
      for (;;) {
        const cur = l[l.length - 1]
        if (!kids[cur].length) break
        l.push(kids[cur].reduce((a, b) => (y(low(b)) < y(low(a)) ? b : a)))
      }
      const bottom = Math.min(...l.map(y))
      const foot = l.findIndex((j, i) => i >= 1 && y(j) - bottom <= FOOT * (y(l[0]) - bottom))
      set(`${s}UpperLeg`, l[0], 0.8)
      if (foot >= 1) {
        set(`${s}Foot`, l[foot], 0.7)
        const knee = middle(l, 0, foot)
        if (knee >= 0) set(`${s}LowerLeg`, l[knee], 0.75)
      }
    }
    const score = Object.values(confidence).reduce((a, c) => a + c, 0)
    return { g: { bones, confidence }, score }
  }
}

/**
 * How a joint is named in look3d.bones: its node name when that is unique and not empty, else `#<n>` (its position in
 * the skeleton's joint list, which stays the same for the stored model file).
 */
export function jointKeys(names: readonly string[]): string[] {
  const count = new Map<string, number>()
  for (const n of names) count.set(n, (count.get(n) ?? 0) + 1)
  return names.map((n, i) => (n && count.get(n) === 1 && !n.startsWith('#') ? n : `#${i}`))
}
