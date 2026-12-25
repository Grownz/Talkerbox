// Swinging hair, ears, tail and bust for 3D models without spring data: which bone chains of a model are such parts, by
// their names (findChains), and for models without any such bones the zones the user placed (look3d.zones): the shape,
// joints and skin weights of a zone on the model's surface (surfaceGraph, zoneShape, mixWeights). Pure and without
// three.js, so it is unit-tested in node (tests/swing3d.test.ts); vrmPuppet.ts builds bones and springs from it.
import type { SwingKind, SwingZone, Vec3 } from './look3d.ts'

export type ChainKind = SwingKind | 'skirt' | 'cloth'

/**
 * How each kind swings: `k` (1/s²) pulls a joint back to rest and `c` (1/s) brakes it, as in x'' = -k x - c x';
 * `limit` is the farthest a joint turns, degrees.
 */
export const SWING: Record<ChainKind, { k: number; c: number; limit: number }> = {
  hair: { k: 200, c: 15, limit: 30 },
  ear: { k: 320, c: 12, limit: 15 },
  tail: { k: 160, c: 14, limit: 25 },
  bust: { k: 450, c: 16, limit: 10 },
  skirt: { k: 250, c: 20, limit: 25 },
  cloth: { k: 200, c: 15, limit: 30 },
}

/**
 * three-vrm's stiffness and drag for a joint of `length` world metres in a chain of `n` that swings as its kind; its
 * Verlet step runs at 60 Hz (view3d.springSteps). Every joint adds to the swing of the one before, so a long chain of
 * joints with the values of a short one never comes to rest (more drag alone makes it worse): past three joints each is
 * stiffer. The step stays stable below k = 3600 at MAX_SPRING_PCT.
 */
export function springOf(kind: ChainKind, length: number, n: number) {
  const m = Math.max(1, n / 3)
  return { stiffness: (Math.min(1800, SWING[kind].k * m * m) * length) / 60, dragForce: Math.min(1, (SWING[kind].c * Math.sqrt(m)) / 60) }
}

/** Name patterns per kind, tried in this order (a pony tail is hair), on names split into lower-case words (`words`). */
const KINDS: [ChainKind, RegExp][] = [
  ['hair', /hair(?! ?(band|pin|clip|acc))|\bbangs?\b|fringe|\b(pony|pig|twin) ?tails?\b|braid|ahoge|\baho\b|\bkami\b|maegami|髪(?!飾)|前髪|アホ毛|おさげ|ツインテ|ポニテ|もみあげ|三つ編/],
  ['tail', /(?<!de)tails?\b|shippo|尻尾|しっぽ|シッポ/],
  ['ear', /\b(cat|fox|dog|bunny|animal)? ?ears?\b|\bmimi\b|耳(?!飾)/],
  ['bust', /\bbusts?\b|breasts?|\bboobs?\b|oppai|\bmune\b|胸|乳|おっぱい/],
  ['skirt', /skirt|\bdress\b|スカート/],
  ['cloth', /ribbon|scarf|\bcape\b|cloak|\bmantle\b|\b(neck ?)?tie\b|\bbow\b|\byure\b|リボン|マフラー|マント|ネクタイ|揺/],
]
/** Bones that only steer others or share a turn: never swung, whatever else their name says. */
const HELPER = /\bik[pk]?\b|twist|捩|helper|\bctrl\b|control|\btarget\b|\bpole\b|dummy|ダミー|キャンセル|親/
const words = (name: string) =>
  name
    .normalize('NFKC') // MMD names often have full-width letters
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[\s\d_.:|-]+/g, ' ')

/** What a bone is by its name, or null. */
export function chainKind(name: string): ChainKind | null {
  const w = words(name)
  return HELPER.test(w) ? null : (KINDS.find(([, re]) => re.test(w))?.[0] ?? null)
}

export interface ChainJoint {
  name: string
  /** Index of the parent joint, -1 for none. */
  parent: number
  /** A humanoid bone (it, and every bone above one, never swings). */
  human: boolean
  /** Sum of the skin weights on it. */
  weight: number
}
/** Joints that swing one after the other, each with the joint its bone points to (-1: none, it ends at its own skin). */
export interface Chain {
  kind: ChainKind
  links: [joint: number, child: number][]
}

/**
 * The bone chains of a model that swing: they start at a bone named as one of the kinds and go on through its
 * descendants, as far as skin hangs on them. A named bone with several named children (the hair as a whole) stays
 * still and each child starts its own chain; further branches of a chain are chains of their own.
 */
export function findChains(joints: readonly ChainJoint[]): Chain[] {
  const kids = joints.map((_, i) => joints.flatMap((j, k) => (j.parent === i ? [k] : [])))
  const own = joints.map((j) => (j.human || HELPER.test(words(j.name)) ? null : chainKind(j.name)))
  const above = joints.map(() => false)
  const skin = joints.map((j) => j.weight)
  joints.forEach((j, i) => {
    for (let p = j.parent, n = 0; p >= 0 && n < joints.length; p = joints[p].parent, n++) {
      skin[p] += j.weight
      above[p] ||= j.human
    }
    above[i] ||= j.human
  })
  const swings = (i: number) => !above[i] && !HELPER.test(words(joints[i].name)) && skin[i] > 0
  const out: Chain[] = []
  const visit = (i: number, from: ChainKind | null, chain: Chain | null) => {
    const kind = swings(i) ? (own[i] ?? from) : null
    const hub = !from && kids[i].filter((k) => own[k] && swings(k)).length > 1
    if (!kind || hub) return kids[i].forEach((k) => visit(k, null, null))
    const live = kids[i].filter(swings).sort((a, b) => skin[b] - skin[a])
    if (!chain) out.push((chain = { kind, links: [] }))
    chain.links.push([i, live[0] ?? kids[i][0] ?? -1])
    for (const k of kids[i]) visit(k, kind, k === live[0] && (own[k] ?? kind) === kind ? chain : null)
  }
  joints.forEach((j, i) => j.parent < 0 && visit(i, null, null))
  return out
}

/** The model's surface as a graph: its vertices gathered into cells, joined along triangle edges and across small gaps. */
export interface Surface {
  /** Vertex positions, x y z. */
  points: Float32Array
  /** Node of each vertex, -1 for a broken one. */
  node: Int32Array
  /** Mean position of each node. */
  at: Float32Array
  /** Neighbours of node n: `to[from[n]] .. to[from[n + 1]]`. */
  from: Int32Array
  to: Int32Array
}

/** Grid cells per axis: their number fits a double exactly. */
const CELLS = 2 ** 17

/**
 * The graph of the triangles `tris` (three vertex numbers each) over `points`. Vertices in one cell of side `gap` are
 * one node; nodes are neighbours when a triangle edge joins them or when they lie within `gap`, so the separate shells
 * a texture atlas cuts a model into hang together. Vertices at one place always share a node.
 */
export function surfaceGraph(points: Float32Array, tris: Uint32Array, gap: number): Surface {
  const n = points.length / 3
  const node = new Int32Array(n).fill(-1)
  const min = [Infinity, Infinity, Infinity]
  for (let i = 0; i < n * 3; i++) if (points[i] < min[i % 3]) min[i % 3] = points[i]
  const cell = (v: number, c: number) => Math.min(CELLS - 3, Math.floor((v - min[c]) / gap)) + 1
  const key = (x: number, y: number, z: number) => (x * CELLS + y) * CELLS + z
  const grid = new Map<number, number>()
  const sum: number[] = []
  const count: number[] = []
  const cells: number[] = []
  for (let i = 0; i < n; i++) {
    const [x, y, z] = [points[i * 3], points[i * 3 + 1], points[i * 3 + 2]]
    if (!Number.isFinite(x + y + z)) continue
    const c = [cell(x, 0), cell(y, 1), cell(z, 2)]
    const k = key(c[0], c[1], c[2])
    let at = grid.get(k)
    if (at === undefined) {
      grid.set(k, (at = count.length))
      count.push(0)
      sum.push(0, 0, 0)
      cells.push(...c)
    }
    node[i] = at
    count[at]++
    sum[at * 3] += x
    sum[at * 3 + 1] += y
    sum[at * 3 + 2] += z
  }
  const at = Float32Array.from(sum, (v, i) => v / count[Math.floor(i / 3)])
  const ends: number[] = []
  for (let t = 0; t < tris.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const [a, b] = [node[tris[t + e]], node[tris[t + ((e + 1) % 3)]]]
      if (a >= 0 && b >= 0 && a !== b) ends.push(a, b)
    }
  for (let a = 0; a < count.length; a++)
    for (let d = 14; d < 27; d++) {
      const b = grid.get(key(cells[a * 3] + Math.floor(d / 9) - 1, cells[a * 3 + 1] + (Math.floor(d / 3) % 3) - 1, cells[a * 3 + 2] + (d % 3) - 1))
      if (b !== undefined && Math.hypot(at[a * 3] - at[b * 3], at[a * 3 + 1] - at[b * 3 + 1], at[a * 3 + 2] - at[b * 3 + 2]) <= gap) ends.push(a, b)
    }
  const from = new Int32Array(count.length + 1)
  for (const e of ends) from[e + 1]++
  for (let i = 0; i < count.length; i++) from[i + 1] += from[i]
  const next = from.slice()
  const to = new Int32Array(ends.length)
  for (let i = 0; i < ends.length; i += 2) {
    to[next[ends[i]]++] = ends[i + 1]
    to[next[ends[i + 1]]++] = ends[i]
  }
  return { points, node, at, from, to }
}

/** Shortest ways over the surface from the nodes `start` up to `limit` (or until `stop` is reached): length and the node before; -1 where not reached. */
function walk(s: Surface, start: readonly number[], limit: number, stop = -1) {
  const n = s.at.length / 3
  const dist = new Float64Array(n).fill(Infinity)
  const prev = new Int32Array(n).fill(-1)
  // A binary heap of [distance, node].
  const heap: [number, number][] = []
  const push = (d: number, a: number) => {
    let i = heap.length
    heap.push([d, a])
    for (let p; i > 0 && heap[(p = (i - 1) >> 1)][0] > d; i = p) [heap[i], heap[p]] = [heap[p], heap[i]]
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ; ) {
        let c = 2 * i + 1
        if (c >= heap.length) break
        if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++
        if (heap[c][0] >= heap[i][0]) break
        ;[heap[i], heap[c]] = [heap[c], heap[i]]
        i = c
      }
    }
    return top
  }
  for (const a of start) push((dist[a] = 0), a)
  while (heap.length) {
    const [d, a] = pop()
    if (a === stop) break
    if (d > dist[a]) continue
    for (let e = s.from[a]; e < s.from[a + 1]; e++) {
      const b = s.to[e]
      const l = d + Math.hypot(s.at[a * 3] - s.at[b * 3], s.at[a * 3 + 1] - s.at[b * 3 + 1], s.at[a * 3 + 2] - s.at[b * 3 + 2])
      if (l > limit || l >= dist[b]) continue
      dist[b] = l
      prev[b] = a
      push(l, b)
    }
  }
  return { dist, prev }
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const mix = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const smoothstep = (lo: number, hi: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)))
  return t * t * (3 - 2 * t)
}

/**
 * How the zone of each kind reaches over the surface. `near`: up to this share of the size everything swings fully,
 * then less and less until the size is reached. `over`: the same for the way over the surface from the zone's middle
 * line, in sizes: skin that is close but not connected nearby (a cheek under a strand) stays; null: everything close
 * swings (the bust with what is worn over it). `joint`: the length of a joint in figure heights, `most` joints at most.
 * `round`: the line runs through the middle of the part, not along its surface.
 */
const SHAPES: Record<SwingKind, { near: number; over: [number, number] | null; joint: number; least: number; most: number; round: boolean }> = {
  hair: { near: 0.6, over: [1.1, 1.7], joint: 0.07, least: 1, most: 5, round: false },
  ear: { near: 0.6, over: [1.6, 2.2], joint: 0.12, least: 1, most: 2, round: true },
  tail: { near: 0.6, over: [2.5, 3.2], joint: 0.08, least: 3, most: 6, round: true },
  bust: { near: 0.25, over: null, joint: 1, least: 1, most: 1, round: false },
}
/** Pieces the middle line of a zone is made of. */
const PIECES = 16

export interface ZoneShape {
  /** The joints from the root on, and last the end of the chain. */
  joints: Vec3[]
  /** Vertices that swing. */
  vertices: number[]
  /** For each of them how much it follows the zone (0..1) and where it lies along the chain (0 .. number of joints). */
  weight: number[]
  along: number[]
}

/**
 * The skin of a zone on the surface of a figure `height` high, or null when its points are the same place. The middle
 * line follows the surface from root to tip, so it bends with a curled tail; without a connection it is straight. The
 * weight is a continuous function of the place, so vertices of different shells that meet get the same.
 */
export function zoneShape(s: Surface, z: SwingZone, height: number): ZoneShape | null {
  const kind = SHAPES[z.kind]
  const r = (z.size / 100) * height
  const at = (n: number): Vec3 => [s.at[n * 3], s.at[n * 3 + 1], s.at[n * 3 + 2]]
  const nearest = (p: Vec3) => {
    let [best, d] = [-1, Infinity]
    for (let n = 0; n * 3 < s.at.length; n++) {
      const e = Math.hypot(s.at[n * 3] - p[0], s.at[n * 3 + 1] - p[1], s.at[n * 3 + 2] - p[2])
      if (e < d) [best, d] = [n, e]
    }
    return best
  }
  if (!(Math.hypot(...sub(z.tip, z.root)) > 0.005 * height) || !(r > 0) || !s.at.length) return null
  let path: number[] = []
  if (kind.over) {
    const [a, b] = [nearest(z.root), nearest(z.tip)]
    const { prev } = walk(s, [a], Infinity, b)
    for (let n = b; n >= 0; n = prev[n]) path.unshift(n)
    if (path[0] !== a) path = []
  }
  const line: Vec3[] = Array.from({ length: PIECES + 1 }, (_, i) => mix(z.root, z.tip, i / PIECES))
  /** The way over the surface to the middle line, and the piece of it each node belongs to. */
  let over: Float64Array | null = null
  const piece = new Int32Array(s.at.length / 3).fill(-1)
  if (path.length > 1) {
    const len = [0]
    for (let i = 1; i < path.length; i++) len.push(len[i - 1] + Math.hypot(...sub(at(path[i]), at(path[i - 1]))))
    path.forEach((n, i) => (piece[n] = Math.round((len[i] / len[len.length - 1]) * PIECES)))
    const w = walk(s, path, kind.over![1] * r)
    over = w.dist
    for (let n = 0; n < piece.length; n++) {
      if (over[n] === Infinity || piece[n] >= 0) continue
      const way = [n]
      while (piece[way[way.length - 1]] < 0) way.push(w.prev[way[way.length - 1]])
      for (const m of way) piece[m] = piece[way[way.length - 1]]
    }
    const means = (nodes: number[]) => {
      const sum = line.map(() => [0, 0, 0, 0])
      for (const n of nodes) [...at(n), 1].forEach((v, c) => (sum[piece[n]][c] += v))
      return sum
    }
    let sum = means(path)
    // From the way over its front into the middle of a round part, step by step (mean shift): what it touches hardly counts.
    if (kind.round) {
      const all = Array.from(piece.keys()).filter((n) => piece[n] >= 0)
      for (let pass = 0; pass < 5; pass++) {
        const now = sum
        sum = means(all.filter((n) => now[piece[n]][3] && Math.hypot(...sub(at(n), now[piece[n]].slice(0, 3).map((v) => v / now[piece[n]][3]) as Vec3)) < r))
      }
    }
    // Pieces without a node take the place between their neighbours; the ends are where the user put them.
    let last = 0
    for (let i = 1; i <= PIECES; i++) {
      if (i < PIECES && !sum[i][3]) continue
      if (i < PIECES) line[i] = [sum[i][0] / sum[i][3], sum[i][1] / sum[i][3], sum[i][2] / sum[i][3]]
      for (let k = last + 1; k < i; k++) line[k] = mix(line[last], line[i], (k - last) / (i - last))
      last = i
    }
    for (let pass = 0; pass < 2; pass++) {
      const l = line.slice()
      for (let i = 1; i < PIECES; i++) line[i] = mix(l[i], mix(l[i - 1], l[i + 1], 0.5), 0.5)
    }
  }
  const upTo = [0]
  for (let i = 1; i <= PIECES; i++) upTo.push(upTo[i - 1] + Math.hypot(...sub(line[i], line[i - 1])))
  const length = upTo[PIECES]
  const n = Math.min(kind.most, Math.max(kind.least, Math.round(length / (kind.joint * height))))
  const joints = Array.from({ length: n + 1 }, (_, j) => {
    const l = (j / n) * length
    const i = Math.min(PIECES, Math.max(1, upTo.findIndex((u) => u >= l)))
    return mix(line[i - 1], line[i], (l - upTo[i - 1]) / (upTo[i] - upTo[i - 1] || 1))
  })
  joints[n] = line[PIECES]
  const out: ZoneShape = { joints, vertices: [], weight: [], along: [] }
  for (let v = 0; v < s.node.length; v++) {
    const node = s.node[v]
    if (node < 0 || (over && over[node] === Infinity)) continue
    const p: Vec3 = [s.points[v * 3], s.points[v * 3 + 1], s.points[v * 3 + 2]]
    let way = 0
    if (over && kind.over) {
      way = over[node] + Math.hypot(...sub(p, at(node)))
      for (let e = s.from[node]; e < s.from[node + 1]; e++) way = Math.min(way, over[s.to[e]] + Math.hypot(...sub(p, at(s.to[e]))))
    }
    // The nearest place on the line, looked for around the vertex's own piece: a curled part does not jump to the next turn.
    let [d, l] = [Infinity, 0]
    const [lo, hi] = over ? [Math.max(0, piece[node] - 3), Math.min(PIECES, piece[node] + 3)] : [0, PIECES]
    for (let i = lo; i < hi; i++) {
      const [a, ab] = [line[i], sub(line[i + 1], line[i])]
      const t = dot(sub(p, a), ab) / (dot(ab, ab) || 1)
      // Except for the bust, which nothing else bounds, the line goes on straight past both ends: skin the click missed swings along.
      const u = Math.max(!i && kind.over ? -Infinity : 0, Math.min(i === PIECES - 1 && kind.over ? Infinity : 1, t))
      const e = Math.hypot(...sub(p, mix(a, line[i + 1], u)))
      if (e < d) [d, l] = [e, upTo[i] + u * (upTo[i + 1] - upTo[i])]
    }
    let w = 1 - smoothstep(kind.near * r, r, d)
    if (kind.over) w *= (1 - smoothstep(kind.over[0] * r, kind.over[1] * r, way)) * smoothstep(0, Math.min(r, 0.35 * length), l)
    if (w < 0.004) continue
    out.vertices.push(v)
    out.weight.push(w)
    out.along.push(Math.min(n, Math.max(0, (l / length) * n)))
  }
  return out
}

/** The bones a place along a chain of `n` joints hangs on: the joint it lies on and the next one near where they meet. */
export function chainWeights(along: number, n: number): [joint: number, weight: number][] {
  const x = Math.min(n - 1, Math.max(0, along - 0.5))
  const j = Math.min(n - 1, Math.floor(x))
  return x > j ? [[j, 1 - (x - j)], [j + 1, x - j]] : [[j, 1]]
}

/**
 * A vertex's four strongest influences after the zones `added` (bone and weight) took their share from its `own`: zones
 * that overlap share, and what they leave stays with the model's bones. The sum is 1. `keep`: the zones have their share
 * in full and only the model's bones give way, so that skin and the clothes over it, which hang on other bones, get the
 * same (bust zones).
 */
export function mixWeights(own: readonly [number, number][], added: readonly [number, number][], keep = false): [number, number][] {
  const total = added.reduce((a, [, w]) => a + w, 0)
  const have = own.reduce((a, [, w]) => a + w, 0)
  const sum = new Map<number, number>()
  const add = (b: number, w: number) => w > 0 && sum.set(b, (sum.get(b) ?? 0) + w)
  for (const [b, w] of own) add(b, (w / (have || 1)) * Math.max(0, 1 - total))
  for (const [b, w] of added) add(b, w / Math.max(1, total))
  const strongest = (list: [number, number][], n: number) => list.sort((a, b) => b[1] - a[1]).slice(0, n)
  if (keep && total > 0 && sum.size > 4) {
    const zone = new Set(added.map(([b]) => b))
    const rest = [...sum].filter(([b]) => !zone.has(b))
    const full = (list: [number, number][], to: number) => {
      const have = list.reduce((a, [, w]) => a + w, 0)
      return list.map(([b, w]): [number, number] => [b, (w / have) * to])
    }
    const left = Math.max(0, 1 - total)
    const kept = strongest([...sum].filter(([b]) => zone.has(b)), rest.length ? 3 : 4)
    return [...full(kept, 1 - left), ...full(strongest(rest, 4 - kept.length), left)]
  }
  const top = strongest([...sum], 4)
  const all = top.reduce((a, [, w]) => a + w, 0)
  return top.map(([b, w]) => [b, w / all])
}
