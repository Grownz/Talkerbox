// Elbows and knees: a limb part with a `joint` bends there. Its polygon becomes a triangle grid, and every grid point
// turns about the joint by a share of the bend: none on the upper segment, all of it on the lower one, easing in
// between (a single-joint dual-quaternion blend). Far from the joint the lower segment therefore turns exactly like
// `rotateAbout(bend, joint)`, which is what the parts hanging on it (the hand) get in `partMatrix`. Geometry is built
// once per part and size; each frame only rotates the grid points. Pure, image pixel space (w*h), like the renderer.
import type { Mesh, Tri } from './mouthWarp.ts'
import type { Point, RigPart } from './rig.ts'

/** Largest bend (degrees) either way; the blend zone is wide enough that the strip does not fold up to here. */
export const MAX_BEND = 150
/** Grid cells per limb at most (two triangles each). */
const MAX_CELLS = 160

export interface LimbGeo {
  joint: Point
  /** The rest chain (limbChain) the geometry was built from. */
  chain: [Point, Point, Point]
  /**
   * Largest bend (degrees, <= MAX_BEND) the grid takes without folding: below MAX_BEND when the blend zone had to stay
   * short (a stubby limb with its joint near an end). The mesh and the parts hanging on the limb use the same limit.
   */
  maxBend: number
  /** Grid points (image px at rest), the triangles over the cells near the polygon, and per point its share of the bend. */
  src: Point[]
  tris: Tri[]
  wt: Float64Array
}

const sub = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1]]
const dot = (a: Point, b: Point) => a[0] * b[0] + a[1] * b[1]
const len = (a: Point) => Math.hypot(a[0], a[1])

/**
 * Rest chain of a jointed limb in pixels: shoulder or hip (the pivot), the joint, and the tip (the polygon point
 * farthest from the pivot, as soft parts use). Null without a joint or when a segment is shorter than 2 px.
 */
export function limbChain(part: Pick<RigPart, 'polygon' | 'pivot' | 'joint'>, w: number, h: number): [Point, Point, Point] | null {
  if (!part.joint) return null
  const root: Point = [part.pivot[0] * w, part.pivot[1] * h]
  const joint: Point = [part.joint[0] * w, part.joint[1] * h]
  let tip = root
  let far = 0
  for (const [x, y] of part.polygon) {
    const d = Math.hypot(x * w - root[0], y * h - root[1])
    if (d > far) [far, tip] = [d, [x * w, y * h]]
  }
  return len(sub(joint, root)) < 2 || len(sub(tip, joint)) < 2 ? null : [root, joint, tip]
}

/** Unit direction through the joint halfway between the two segments; the blend is even across it. */
function axis([root, joint, tip]: [Point, Point, Point]): Point {
  const u = sub(joint, root)
  const v = sub(tip, joint)
  const lu = len(u)
  const lv = len(v)
  const m: Point = [u[0] / lu + v[0] / lv, u[1] / lu + v[1] / lv]
  const lm = len(m)
  return lm > 1e-6 ? [m[0] / lm, m[1] / lm] : [u[0] / lu, u[1] / lu]
}

/** Whether point `p` (px) lies past the joint, on the lower segment's side: a part hanging there follows the bend. */
export const pastJoint = (chain: [Point, Point, Point], p: Point) => dot(sub(p, chain[1]), axis(chain)) > 0

function inside(poly: Point[], x: number, y: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

function edgeDist(poly: Point[], p: Point): number {
  let best = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j]
    const ab = sub(poly[i], a)
    const l2 = dot(ab, ab)
    const t = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0
    best = Math.min(best, Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t))
  }
  return best
}

/**
 * Bend mesh of a jointed limb at w*h, or null without a usable joint. `margin` (px): how far the grid reaches beyond
 * the polygon, so a feathered edge is carried along.
 */
export function limbGeometry(part: Pick<RigPart, 'polygon' | 'pivot' | 'joint'>, w: number, h: number, margin = 0): LimbGeo | null {
  const chain = limbChain(part, w, h)
  if (!chain) return null
  const [root, joint, tip] = chain
  const m = axis(chain)
  const poly = part.polygon.map(([x, y]): Point => [x * w, y * h])
  let area = 0
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1]
  area = Math.abs(area) / 2
  // Blend zone: +-R across the joint. Points at a distance s from the axis fold over once R < 0.75 * bend (rad) * s,
  // so R covers the half width plus the margin up to MAX_BEND; it stays clear of the shoulder and the tip.
  const upper = Math.abs(dot(m, sub(joint, root)))
  const lower = Math.abs(dot(m, sub(tip, joint)))
  const width = area / (len(sub(joint, root)) + len(sub(tip, joint)))
  const need = Math.max(1.1 * width + 2.5 * margin, 2)
  const R = Math.max(1, Math.min(need, 0.7 * Math.min(upper, lower)))
  // The fold limit grows linearly with R (R >= 0.75 * bend * s), so a shorter zone allows a proportionally smaller bend.
  const maxBend = MAX_BEND * Math.min(1, R / need)
  const xs = poly.map((p) => p[0])
  const ys = poly.map((p) => p[1])
  const x0 = Math.min(...xs) - margin
  const y0 = Math.min(...ys) - margin
  const bw = Math.max(1, Math.max(...xs) + margin - x0)
  const bh = Math.max(1, Math.max(...ys) + margin - y0)
  let cell = Math.max(2, Math.sqrt((area + margin * (bw + bh) * 2) / MAX_CELLS))
  for (;;) {
    const nx = Math.ceil(bw / cell)
    const ny = Math.ceil(bh / cell)
    const cw = bw / nx
    const ch = bh / ny
    const reach = margin + Math.hypot(cw, ch) / 2
    const kept: [number, number][] = []
    for (let j = 0; j < ny && kept.length <= MAX_CELLS; j++)
      for (let i = 0; i < nx; i++) {
        const cx = x0 + (i + 0.5) * cw
        const cy = y0 + (j + 0.5) * ch
        if (inside(poly, cx, cy) || edgeDist(poly, [cx, cy]) <= reach) kept.push([i, j])
      }
    if (kept.length > MAX_CELLS) {
      cell *= 1.15
      continue
    }
    // Only the points of kept cells, numbered as they are first used.
    const index = new Map<number, number>()
    const src: Point[] = []
    const at = (i: number, j: number) => {
      const k = j * (nx + 1) + i
      let v = index.get(k)
      if (v === undefined) {
        index.set(k, (v = src.length))
        src.push([x0 + i * cw, y0 + j * ch])
      }
      return v
    }
    const tris: Tri[] = []
    for (const [i, j] of kept) tris.push([at(i, j), at(i + 1, j), at(i, j + 1)], [at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)])
    const wt = new Float64Array(src.length)
    src.forEach((p, k) => {
      const s = Math.min(1, Math.max(0, (dot(sub(p, joint), m) + R) / (2 * R)))
      wt[k] = s * s * (3 - 2 * s)
    })
    return { joint, chain, maxBend, src, tris, wt }
  }
}

/** Grid points with the lower segment turned by `deg` (clockwise on screen) about the joint. */
export function bendGeometry(geo: LimbGeo, deg: number): Point[] {
  const [jx, jy] = geo.joint
  const r = (deg * Math.PI) / 180
  return geo.src.map(([x, y], k) => {
    const a = r * geo.wt[k]
    const c = Math.cos(a)
    const s = Math.sin(a)
    const dx = x - jx
    const dy = y - jy
    return [jx + c * dx - s * dy, jy + s * dx + c * dy]
  })
}

/** The mesh `drawMesh` takes for a limb bent by `deg`, every point then moved by `place` (the limb's own matrix). */
export const limbMesh = (geo: LimbGeo, deg: number, place: (p: Point) => Point): Mesh => ({
  src: geo.src,
  dst: bendGeometry(geo, deg).map(place),
  tris: geo.tris,
})
