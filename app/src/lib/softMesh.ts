// Soft parts on screen: the part's polygon becomes a triangle grid, and the grid follows the simulated chain of nodes
// (softBody.ts) like a bending strip. Geometry is built once per rig load; each frame only the chain is stepped and the
// grid points are moved. Image pixel space (w*h), like the renderer.
import type { Point, Rig, RigPart } from './rig.ts'
import { SoftChain, softParams } from './softBody.ts'
import type { Mesh, Tri } from './mouthWarp.ts'
import { bbox, mul, partMatrix, rotateAbout, type Mat, type Pose, type Tex } from './rigRender.ts'

const MAX_QUADS = 300
/** A swing below this many pixels is not drawn as a mesh: the part is then drawn as a rigid texture. */
const REST_PX = 0.1

export interface SoftGeo {
  id: string
  /** Chain nodes at rest, root (the pivot) first, then evenly along the axis to the farthest polygon point. */
  nodes: Point[]
  length: number
  /** Grid points in the texture frame, the triangles over the cells that touch the polygon, and per point the
   *  position along the axis (0..1) with the leftover along and across the axis. */
  src: Point[]
  tris: Tri[]
  t: Float64Array
  a: Float64Array
  s: Float64Array
  /** deformGeometry's reused output and node directions (filled anew by each call). */
  out?: Point[]
  dir?: Float64Array
}

function inside(poly: Point[], x: number, y: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

/** Mesh of a soft part, or null when it has no length to bend (polygon within 2 px of its pivot). */
export function softGeometry(part: RigPart, w: number, h: number): SoftGeo | null {
  const poly = part.polygon.map(([x, y]): Point => [x * w, y * h])
  const root: Point = [part.pivot[0] * w, part.pivot[1] * h]
  let tip = root
  let length = 0
  for (const p of poly) {
    const d = Math.hypot(p[0] - root[0], p[1] - root[1])
    if (d > length) [length, tip] = [d, p]
  }
  if (length < 2) return null
  const seg = Math.round(softParams(part).segments)
  const ex = (tip[0] - root[0]) / length
  const ey = (tip[1] - root[1]) / length
  const nodes = Array.from({ length: seg + 1 }, (_, i): Point => [root[0] + ((tip[0] - root[0]) * i) / seg, root[1] + ((tip[1] - root[1]) * i) / seg])
  const b = bbox(poly)
  const bw = Math.max(1, b.x1 - b.x0)
  const bh = Math.max(1, b.y1 - b.y0)
  const cell = Math.max(length / (seg * 2), Math.sqrt((bw * bh) / MAX_QUADS), 4)
  const nx = Math.ceil(bw / cell)
  const ny = Math.ceil(bh / cell)
  const cw = bw / nx
  const ch = bh / ny
  // Cells that touch the polygon: any of 5x5 samples inside it, or one of its points inside the cell.
  const keep = (i: number, j: number) => {
    const x0 = b.x0 + i * cw
    const y0 = b.y0 + j * ch
    for (let u = 0; u <= 4; u++) for (let v = 0; v <= 4; v++) if (inside(poly, x0 + (cw * u) / 4, y0 + (ch * v) / 4)) return true
    return poly.some(([x, y]) => x >= x0 - 1 && x <= x0 + cw + 1 && y >= y0 - 1 && y <= y0 + ch + 1)
  }
  const src: Point[] = []
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) src.push([b.x0 + i * cw, b.y0 + j * ch])
  const tris: Tri[] = []
  const at = (i: number, j: number) => j * (nx + 1) + i
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++)
      if (keep(i, j)) tris.push([at(i, j), at(i + 1, j), at(i, j + 1)], [at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)])
  const t = new Float64Array(src.length)
  const a = new Float64Array(src.length)
  const s = new Float64Array(src.length)
  src.forEach(([x, y], k) => {
    const rx = x - root[0]
    const ry = y - root[1]
    const along = rx * ex + ry * ey
    t[k] = Math.min(1, Math.max(0, along / length))
    a[k] = along - t[k] * length
    s[k] = -rx * ey + ry * ex
  })
  return { id: part.id, nodes, length, src, tris, t, a, s }
}

/**
 * Grid points for the chain `nodes` (same count and order as `geo.nodes`): the strip bent along the chain. The result
 * is an array kept on `geo` and overwritten by the next call, so draw it (or copy it) before deforming `geo` again.
 */
export function deformGeometry(geo: SoftGeo, nodes: ArrayLike<number> | Point[]): Point[] {
  const n = geo.nodes.length
  const px = (k: number) => (Array.isArray(nodes) ? (nodes as Point[])[k][0] : (nodes as ArrayLike<number>)[k * 2])
  const py = (k: number) => (Array.isArray(nodes) ? (nodes as Point[])[k][1] : (nodes as ArrayLike<number>)[k * 2 + 1])
  const [rx, ry] = [geo.nodes[n - 1][0] - geo.nodes[0][0], geo.nodes[n - 1][1] - geo.nodes[0][1]]
  const rest = Math.hypot(rx, ry) || 1
  // Direction at each node from its neighbours, so the strip bends smoothly instead of kinking at the joints.
  const dir = (geo.dir ??= new Float64Array(n * 2))
  for (let k = 0; k < n; k++) {
    const lo = Math.max(0, k - 1)
    const hi = Math.min(n - 1, k + 1)
    const dx = px(hi) - px(lo)
    const dy = py(hi) - py(lo)
    const d = Math.hypot(dx, dy)
    dir[k * 2] = d > 1e-9 ? dx / d : rx / rest
    dir[k * 2 + 1] = d > 1e-9 ? dy / d : ry / rest
  }
  const seg = n - 1
  const out = (geo.out ??= geo.src.map((): Point => [0, 0]))
  for (let k = 0; k < out.length; k++) {
    const f = geo.t[k] * seg
    const i = Math.min(seg - 1, Math.floor(f))
    const u = f - i
    let dx = dir[i * 2] + (dir[i * 2 + 2] - dir[i * 2]) * u
    let dy = dir[i * 2 + 1] + (dir[i * 2 + 3] - dir[i * 2 + 1]) * u
    const d = Math.hypot(dx, dy) || 1
    dx /= d
    dy /= d
    const cx = px(i) + (px(i + 1) - px(i)) * u
    const cy = py(i) + (py(i + 1) - py(i)) * u
    out[k][0] = cx + geo.a[k] * dx - geo.s[k] * dy
    out[k][1] = cy + geo.a[k] * dy + geo.s[k] * dx
  }
  return out
}

/** All soft parts of a rig, simulated frame by frame; the renderer draws what `step` returns. */
export class SoftBodies {
  // `targets` and `nodes`: per-frame point buffers, overwritten in place.
  private items: { part: RigPart; geo: SoftGeo; chain: SoftChain; started: boolean; targets: Point[]; nodes: Point[] }[] = []
  private last = NaN
  private rig: Rig
  private w: number
  private h: number
  private tex: Map<string, Tex> | undefined

  /** `tex`: the parts' textures when the caller has no sprites to draw them from (the editor). */
  constructor(rig: Rig, w: number, h: number, tex?: Map<string, Tex>) {
    this.tex = tex
    this.rig = rig
    this.w = w
    this.h = h
    for (const part of rig.parts) {
      if (part.role !== 'soft') continue
      const geo = softGeometry(part, w, h)
      const buf = () => geo!.nodes.map((): Point => [0, 0])
      if (geo) this.items.push({ part, geo, chain: new SoftChain(softParams(part), geo.nodes, geo.length), started: false, targets: buf(), nodes: buf() })
    }
  }

  get count() {
    return this.items.length
  }

  /** Pushes every soft part by (`sx`, `sy`) part lengths per second, x to the right and y down (about 3 is a clear swing). */
  nudge(sx: number, sy: number) {
    for (const it of this.items) it.chain.kick(sx * it.geo.length, sy * it.geo.length)
  }

  /** Meshes (by part id) of the soft parts that are swinging; a part not in the map is drawn as an unbent texture. */
  /** `lift`: how far the caller moves the whole picture down (px) around the drawing, e.g. the speech bob. */
  step(nowMs: number, pose: Pose, lift = 0): Map<string, Mesh & { tex?: Tex }> {
    const dt = Number.isFinite(this.last) ? Math.min(0.25, Math.max(0, (nowMs - this.last) / 1000)) : 0
    this.last = nowMs
    const out = new Map<string, Mesh & { tex?: Tex }>()
    if (!this.items.length) return out
    const sway = rotateAbout(pose.sway, [this.w / 2, this.h])
    const unsway = rotateAbout(-pose.sway, [this.w / 2, this.h])
    const down: Mat = [1, 0, 0, 1, 0, lift]
    for (const it of this.items) {
      // Where the nodes would be without lag: the parent chain's transform, then the sway of the whole figure.
      const m = mul(down, mul(sway, partMatrix(this.rig.parts, it.part, pose, this.w, this.h)))
      const { targets, nodes } = it
      it.geo.nodes.forEach(([x, y], i) => {
        targets[i][0] = m[0] * x + m[2] * y + m[4]
        targets[i][1] = m[1] * x + m[3] * y + m[5]
      })
      if (!it.started) {
        it.chain.reset(targets)
        it.started = true
      } else it.chain.step(dt, targets)
      const pos = it.chain.pos
      let swing = 0
      for (let i = 0; i < targets.length; i++) swing = Math.max(swing, Math.hypot(pos[i * 2] - targets[i][0], pos[i * 2 + 1] - targets[i][1]))
      if (swing < REST_PX) continue
      // The picture is drawn under the lift and sway transforms, so the nodes go back into the frame before them.
      for (let i = 0; i < nodes.length; i++) {
        const x = pos[i * 2]
        const y = pos[i * 2 + 1] - lift
        nodes[i][0] = unsway[0] * x + unsway[2] * y + unsway[4]
        nodes[i][1] = unsway[1] * x + unsway[3] * y + unsway[5]
      }
      out.set(it.part.id, { src: it.geo.src, dst: deformGeometry(it.geo, nodes), tris: it.geo.tris, tex: this.tex?.get(it.part.id) })
    }
    return out
  }
}
