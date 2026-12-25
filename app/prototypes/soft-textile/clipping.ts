// Counts where the drawn body shows through the drawn cloth. Works on the two meshes alone and knows nothing of the
// ellipsoids the cloth is kept out of, so it also finds what they miss.

/** Cloth this far behind the skin still counts as pierced; thinner than any part of the body. */
const REACH = 0.05
const CELL = 0.02

export interface Clipping { count: number; depth: number; /** Which body vertices. */ vertices: number[] }

/** Is the point inside the closed mesh? By its winding number. */
function inside(mesh: ArrayLike<number>, index: ArrayLike<number>, x: number, y: number, z: number) {
  let turns = 0
  for (let t = 0; t < index.length; t += 3) {
    const a = 3 * index[t], b = 3 * index[t + 1], c = 3 * index[t + 2]
    const ax = mesh[a] - x, ay = mesh[a + 1] - y, az = mesh[a + 2] - z, bx = mesh[b] - x, by = mesh[b + 1] - y, bz = mesh[b + 2] - z, cx = mesh[c] - x, cy = mesh[c + 1] - y, cz = mesh[c + 2] - z
    const la = Math.sqrt(ax * ax + ay * ay + az * az), lb = Math.sqrt(bx * bx + by * by + bz * bz), lc = Math.sqrt(cx * cx + cy * cy + cz * cz)
    turns += Math.atan2(ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx),
      la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy * ay + cz * az) * lb)
  }
  return turns > Math.PI
}

/**
 * Body vertices with cloth right behind them, inside the body, facing the same way; and the deepest, in metres. Without
 * the inside test, cloth in front of a fold would count: from the skin in the fold the way in leads out of the body again.
 * `solid`: triangles between fewer of the body's vertices, good enough for that test and much faster on a detailed body.
 */
export function clipping(body: ArrayLike<number>, bodyIndex: ArrayLike<number>, cloth: ArrayLike<number>, faces: ArrayLike<number>, solid = bodyIndex): Clipping {
  const normals = new Float64Array(body.length)
  const corner = (x: ArrayLike<number>, i: number) => [x[3 * i], x[3 * i + 1], x[3 * i + 2]]
  const normalOf = (a: number[], b: number[], c: number[]) => {
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]]
    return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
  }
  for (let t = 0; t < bodyIndex.length; t += 3) {
    const n = normalOf(corner(body, bodyIndex[t]), corner(body, bodyIndex[t + 1]), corner(body, bodyIndex[t + 2]))
    for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) normals[3 * bodyIndex[t + k] + a] += n[a]
  }
  const key = (x: number, y: number, z: number) => (x + 100) * 40000 + (y + 100) * 200 + z + 100
  const cells = new Map<number, number[]>()
  for (let i = 0; i < body.length / 3; i++) {
    const k = key(...(corner(body, i).map((v) => Math.floor(v / CELL)) as [number, number, number]))
    const cell = cells.get(k)
    if (cell) cell.push(i)
    else cells.set(k, [i])
  }
  for (let i = 0; i < normals.length; i += 3) {
    const size = Math.hypot(normals[i], normals[i + 1], normals[i + 2])
    for (let k = i; k < i + 3; k++) normals[k] /= size
  }
  const deepest = new Map<number, number>()
  for (let t = 0; t < faces.length; t += 3) {
    const a = corner(cloth, faces[t]), b = corner(cloth, faces[t + 1]), c = corner(cloth, faces[t + 2]), n = normalOf(a, b, c)
    const size = n[0] * n[0] + n[1] * n[1] + n[2] * n[2]
    const low = [0, 1, 2].map((k) => Math.floor((Math.min(a[k], b[k], c[k]) - REACH) / CELL))
    const high = [0, 1, 2].map((k) => Math.floor((Math.max(a[k], b[k], c[k]) + REACH) / CELL))
    for (let x = low[0]; x <= high[0]; x++) for (let y = low[1]; y <= high[1]; y++) for (let z = low[2]; z <= high[2]; z++) {
      // skip cells that lie wholly under the triangle's plane or out of reach above it
      const height = ((x + 0.5) * CELL - a[0]) * n[0] + ((y + 0.5) * CELL - a[1]) * n[1] + ((z + 0.5) * CELL - a[2]) * n[2]
      if (height < -CELL * Math.sqrt(size) || height > (REACH + CELL) * Math.sqrt(size)) continue
      for (const i of cells.get(key(x, y, z)) ?? []) {
        // where does the line through the vertex along its normal meet the triangle?
        const dx = normals[3 * i], dy = normals[3 * i + 1], dz = normals[3 * i + 2], facing = dx * n[0] + dy * n[1] + dz * n[2]
        const px = body[3 * i] - a[0], py = body[3 * i + 1] - a[1], pz = body[3 * i + 2] - a[2], above = px * n[0] + py * n[1] + pz * n[2]
        if (!(facing > 0 && above > 0 && above < REACH * facing)) continue
        const depth = above / facing
        if (depth <= (deepest.get(i) ?? 0)) continue
        const hx = px - depth * dx, hy = py - depth * dy, hz = pz - depth * dz
        const v = ((hy * (c[2] - a[2]) - hz * (c[1] - a[1])) * n[0] + (hz * (c[0] - a[0]) - hx * (c[2] - a[2])) * n[1] + (hx * (c[1] - a[1]) - hy * (c[0] - a[0])) * n[2]) / size
        const w = (((b[1] - a[1]) * hz - (b[2] - a[2]) * hy) * n[0] + ((b[2] - a[2]) * hx - (b[0] - a[0]) * hz) * n[1] + ((b[0] - a[0]) * hy - (b[1] - a[1]) * hx) * n[2]) / size
        if (v >= 0 && w >= 0 && v + w <= 1 && inside(body, solid, body[3 * i] - depth * dx, body[3 * i + 1] - depth * dy, body[3 * i + 2] - depth * dz)) deepest.set(i, depth)
      }
    }
  }
  return { count: deepest.size, depth: Math.max(0, ...deepest.values()), vertices: [...deepest.keys()] }
}
