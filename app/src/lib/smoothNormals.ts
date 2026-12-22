// Smooth shading for imported models (vrmPuppet.ts, look3d `smooth`): vertex normals averaged over every triangle at
// the same position (UV seams and per-polygon vertices of FBX files count as one point), except across edges sharper
// than a crease angle, which stay hard. Pure: arrays in, normals out, unit-tested in node (tests/smoothNormals.test.ts).

/** Above this many triangles in all a model keeps its own normals (the work grows with the mesh). */
export const MAX_SMOOTH_TRIANGLES = 1_000_000
/** At most about this many triangles at one position are averaged (evenly picked), so a huge fan does not take quadratic time. */
export const MAX_GROUP_TRIANGLES = 256

/**
 * Normals for the vertices `pos` (x, y, z each) of the triangles `index` (three vertex numbers each; null: every three
 * vertices in order). A vertex gets the area-weighted sum of the face normals of all triangles at its position whose
 * face normal lies within `creaseDeg` of its own faces' mean normal, so a vertex used by one side of a hard edge only
 * gets that side. The topology is not changed: a vertex shared by faces on both sides of a crease (smooth in the model
 * itself) stays smooth. Vertices of no triangle keep `fallback` (or 0, 0, 1).
 */
export function creasedNormals(pos: ArrayLike<number>, index: ArrayLike<number> | null, creaseDeg: number, fallback?: ArrayLike<number>): Float32Array {
  const n = Math.floor(pos.length / 3)
  const tris = Math.floor((index ? index.length : n) / 3)
  const corner = (t: number, c: number) => (index ? index[t * 3 + c] : t * 3 + c)
  // Face normals: the cross product (its length is twice the area), and unit length.
  const face = new Float64Array(tris * 3)
  const unit = new Float64Array(tris * 3)
  for (let t = 0; t < tris; t++) {
    const [a, b, c] = [corner(t, 0) * 3, corner(t, 1) * 3, corner(t, 2) * 3]
    const [ux, uy, uz] = [pos[b] - pos[a], pos[b + 1] - pos[a + 1], pos[b + 2] - pos[a + 2]]
    const [vx, vy, vz] = [pos[c] - pos[a], pos[c + 1] - pos[a + 1], pos[c + 2] - pos[a + 2]]
    const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx]
    const l = Math.hypot(x, y, z)
    // A triangle without area or with a broken corner (NaN) counts for nothing.
    if (!(l > 0 && l < Infinity)) continue
    face.set([x, y, z], t * 3)
    unit.set([x / l, y / l, z / l], t * 3)
  }
  // Vertices at one position (to a millionth of the model's size) form a group.
  let size = 0
  for (let i = 0; i < n * 3; i++) if (Math.abs(pos[i]) > size && Math.abs(pos[i]) < Infinity) size = Math.abs(pos[i])
  const q = 1 / (size * 1e-6 || 1)
  const groups = new Map<string, number>()
  const group = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    const k = `${Math.round(pos[i * 3] * q)},${Math.round(pos[i * 3 + 1] * q)},${Math.round(pos[i * 3 + 2] * q)}`
    let g = groups.get(k)
    if (g === undefined) groups.set(k, (g = groups.size))
    group[i] = g
  }
  // Triangles per group and per vertex (compressed lists).
  const lists = (key: (v: number) => number, count: number) => {
    const start = new Int32Array(count + 1)
    for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) start[key(corner(t, c)) + 1]++
    for (let g = 0; g < count; g++) start[g + 1] += start[g]
    const at = start.slice(0, count)
    const items = new Int32Array(start[count])
    for (let t = 0; t < tris; t++) for (let c = 0; c < 3; c++) items[at[key(corner(t, c))]++] = t
    return { start, items }
  }
  const byGroup = lists((v) => group[v], groups.size)
  const byVertex = lists((v) => v, n)
  const cos = Math.cos((Math.min(180, Math.max(0, creaseDeg)) * Math.PI) / 180) - 1e-9
  const out = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    let [rx, ry, rz] = [0, 0, 0]
    for (let k = byVertex.start[i]; k < byVertex.start[i + 1]; k++) {
      const t = byVertex.items[k] * 3
      rx += unit[t]
      ry += unit[t + 1]
      rz += unit[t + 2]
    }
    const rl = Math.hypot(rx, ry, rz)
    if (!(rl > 0)) {
      out.set(fallback ? [fallback[i * 3], fallback[i * 3 + 1], fallback[i * 3 + 2]] : [0, 0, 1], i * 3)
      continue
    }
    let [x, y, z] = [0, 0, 0]
    const g = group[i]
    let last = -1
    const step = Math.ceil((byGroup.start[g + 1] - byGroup.start[g]) / MAX_GROUP_TRIANGLES)
    for (let k = byGroup.start[g]; k < byGroup.start[g + 1]; k += step) {
      const t = byGroup.items[k]
      // A triangle with two corners in the group (degenerate) counts once.
      if (t === last) continue
      last = t
      if ((unit[t * 3] * rx + unit[t * 3 + 1] * ry + unit[t * 3 + 2] * rz) / rl < cos) continue
      x += face[t * 3]
      y += face[t * 3 + 1]
      z += face[t * 3 + 2]
    }
    const l = Math.hypot(x, y, z)
    // None of the picked triangles on this side of the crease: the vertex's own faces.
    out.set(l > 0 ? [x / l, y / l, z / l] : [rx / rl, ry / rl, rz / rl], i * 3)
  }
  return out
}
