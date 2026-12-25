// Skin that lies on or in front of the clothes over it. Many models, Blender ones above all, have clothes that cut a few
// millimetres into the body; there the skin is moved in under the cloth. Nothing is hidden: skin without cloth over it
// stays as it is. vrmPuppet.ts applies it whenever other parts are shown. Unit-tested in node (tests/skinUnder.test.ts).
import { BufferAttribute, Matrix3, Matrix4, Vector3, type Object3D, type SkinnedMesh } from 'three'
import { bodyOf, shown, Skin, skinnedOf, trianglesOf } from './clothBody.ts'
import { materialKind } from './skinHair3d.ts'
import type { Vrm3d } from './vrmPuppet.ts'

/** The skin ends up this far under the cloth, metres. */
const GAP = 0.003
/** Cloth farther inside the body than this is none that should cover it (on a finger it could be the glove's other side). */
const PIERCED = 0.007
/** Triangles seen more edge-on than this (cosine) are rims, not cover. */
const EDGE_ON = 0.3
const CELL = 0.02
/** The way out of the body goes by the skin this far around: the sides of a small bump look along the cloth. */
const AROUND = 0.012, CLOSE = 0.004
/** A triangle over more cells than this per axis goes to a vertex a broken exporter threw far away. */
const MAX_CELLS = 64
/** Lies on the skin by design. */
const NAILS = /nail|爪/i

const cell = (v: number) => Math.floor(v / CELL), key = (x: number, y: number, z: number) => (x * 4096 + y) * 4096 + z
/** The vertices by the cubes of side CELL they lie in. */
function cellsOf(points: ArrayLike<number>) {
  const cells = new Map<number, number[]>()
  for (let i = 0; i < points.length / 3; i++) {
    const k = key(cell(points[3 * i]), cell(points[3 * i + 1]), cell(points[3 * i + 2]))
    cells.get(k)?.push(i) ?? cells.set(k, [i])
  }
  return cells
}

/** The sum of the normals within `reach` of each vertex, unit length; with `like` only of those that do not look away from it (as those across a finger do). */
function around(points: ArrayLike<number>, normals: ArrayLike<number>, cells: Map<number, number[]>, reach: number, like?: Float32Array) {
  const out = new Float32Array(points.length)
  for (let o = 0; o < out.length; o += 3) {
    const px = points[o], py = points[o + 1], pz = points[o + 2]
    let [sx, sy, sz] = [0, 0, 0]
    for (let x = cell(px - reach); x <= cell(px + reach); x++) for (let y = cell(py - reach); y <= cell(py + reach); y++) for (let z = cell(pz - reach); z <= cell(pz + reach); z++) {
      const near = cells.get(key(x, y, z))
      if (near) for (const i of near) {
        const j = 3 * i, dx = points[j] - px, dy = points[j + 1] - py, dz = points[j + 2] - pz
        if (dx * dx + dy * dy + dz * dz > reach * reach || (like && normals[j] * like[o] + normals[j + 1] * like[o + 1] + normals[j + 2] * like[o + 2] < -0.1)) continue
        sx += normals[j]
        sy += normals[j + 1]
        sz += normals[j + 2]
      }
    }
    const l = Math.hypot(sx, sy, sz) || 1
    out.set([sx / l, sy / l, sz / l], o)
  }
  return out
}

/** The way out of the body at each vertex. First from close by, as a single normal can be wrong (outline shells have such), then from farther. */
export function smoothWays(points: ArrayLike<number>, normals: ArrayLike<number>): Float32Array {
  const cells = cellsOf(points)
  return around(points, normals, cells, AROUND, around(points, normals, cells, CLOSE))
}

/** How far each skin vertex has to go in, against its way out of the body (`normals`), to lie GAP under the triangles `tris` of `cover`; 0 where none is near. */
export function depthsUnder(points: ArrayLike<number>, normals: ArrayLike<number>, cover: ArrayLike<number>, tris: ArrayLike<number>): Float64Array {
  const depth = new Float64Array(points.length / 3), cells = cellsOf(points)
  // plain numbers: this runs over every triangle of the clothes
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const [a, b, c] = [3 * tris[t], 3 * tris[t + 1], 3 * tris[t + 2]], ax = cover[a], ay = cover[a + 1], az = cover[a + 2]
    const ux = cover[b] - ax, uy = cover[b + 1] - ay, uz = cover[b + 2] - az, vx = cover[c] - ax, vy = cover[c + 1] - ay, vz = cover[c + 2] - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, size = Math.hypot(nx, ny, nz)
    const x0 = cell(ax + Math.min(0, ux, vx) - PIERCED), x1 = cell(ax + Math.max(0, ux, vx) + PIERCED)
    const y0 = cell(ay + Math.min(0, uy, vy) - PIERCED), y1 = cell(ay + Math.max(0, uy, vy) + PIERCED)
    const z0 = cell(az + Math.min(0, uz, vz) - PIERCED), z1 = cell(az + Math.max(0, uz, vz) + PIERCED)
    if (!(size > 0 && x1 - x0 <= MAX_CELLS && y1 - y0 <= MAX_CELLS && z1 - z0 <= MAX_CELLS)) continue
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
      const own = cells.get(key(x, y, z))
      if (own) for (const i of own) {
        const o = 3 * i, dx = normals[o], dy = normals[o + 1], dz = normals[o + 2], facing = nx * dx + ny * dy + nz * dz
        if (Math.abs(facing) < EDGE_ON * size) continue
        const px = points[o] - ax, py = points[o + 1] - ay, pz = points[o + 2] - az
        // where the line through the vertex along its way out meets the cloth: outside the skin above 0
        const out = -(nx * px + ny * py + nz * pz) / facing
        if (out > GAP || out < -PIERCED || GAP - out <= depth[i]) continue
        const qx = py * dz - pz * dy, qy = pz * dx - px * dz, qz = px * dy - py * dx
        const s = (vx * qx + vy * qy + vz * qz) / -facing, r = (ux * qx + uy * qy + uz * qz) / facing
        if (s >= 0 && r >= 0 && s + r <= 1) depth[i] = GAP - out
      }
    }
  }
  return depth
}

/** Whether the normals look into the body: outlines in the file are shells turned inside out. */
function insideOut(points: ArrayLike<number>, normals: ArrayLike<number>, tris: ArrayLike<number>) {
  let volume = 0
  for (let t = 0; t + 2 < tris.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [0, 1, 2].map((x) => points[3 * tris[t + k] + x]))
    const [u, v] = [b, c].map((p) => p.map((x, k) => x - a[k]))
    const area = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    // from the first vertex: a volume does not depend on where it is measured from
    for (let x = 0; x < 3; x++) volume += area * (a[x] - points[x]) * normals[3 * tris[t] + x]
  }
  return volume < 0
}

const named = (m: SkinnedMesh) => [m.material].flat().map((x) => x.name)

/**
 * Moves the skin of the shown parts in under their clothes, starting from the model's own positions each time. `rest`: the
 * matrices of the model's objects in its rest pose. Skin goes by the materials' names (a mesh
 * called "hand" can be a bracelet), else it is the part that follows the most bones. The head, with its hair, brows and lashes, is left alone.
 */
export function sinkSkin(v: Pick<Vrm3d, 'vrm' | 'parts'>, rest: ReadonlyMap<Object3D, Matrix4>) {
  const body = bodyOf(v, [])
  if (!body) return
  const meshes = v.parts.filter(shown).flatMap(skinnedOf).filter((m) => m.geometry.attributes.normal && m.geometry.attributes.skinWeight), own = skinnedOf(body)
  const isSkin = (m: SkinnedMesh) => named(m).some((n) => materialKind(n, '') === 'skin')
  // names that find a face but not the body say nothing about the body
  const skin = new Set(meshes.filter((m) => isSkin(m) || (own.includes(m) && !own.some(isSkin))))
  const head = v.vrm.humanoid.getRawBoneNode('head')
  const onHead = (o: Object3D | null): boolean => !!o && (o === head || onHead(o.parent))
  const now = [...rest.keys()].map((o) => [o, o.matrixWorld.clone()] as const)
  rest.forEach((m, o) => o.matrixWorld.copy(m))
  try {
    const cover: number[] = [], tris: number[] = [], sinking: { mesh: SkinnedMesh; placed: Skin; points: Float32Array; normals: Float32Array; head: Float64Array }[] = []
    for (const mesh of meshes) {
      const g = mesh.geometry
      if (skin.has(mesh) && !g.userData.ownPosition) {
        // of its own: meshes of one file can share their positions
        const { position } = g.attributes, a = new Float32Array(3 * position.count)
        for (let i = 0; i < a.length; i++) a[i] = position.getComponent(Math.floor(i / 3), i % 3)
        g.setAttribute('position', new BufferAttribute(a, 3))
        g.userData.ownPosition = a.slice()
      } else if (g.userData.ownPosition) (g.attributes.position.array as Float32Array).set(g.userData.ownPosition)
      if (g.userData.ownPosition) g.attributes.position.needsUpdate = true
      if (!skin.has(mesh) && named(mesh).some((n) => NAILS.test(n))) continue
      const placed = new Skin([mesh]), points = new Float32Array(3 * placed.count), normals = points.slice(), share = placed.shares((b) => (onHead(b) ? 0 : -1), 1)
      placed.place(points, normals)
      if (skin.has(mesh)) sinking.push({ mesh, placed, points, normals, head: share })
      else {
        const start = cover.length / 3, faces = trianglesOf(mesh)
        for (const p of points) cover.push(p)
        for (let t = 0; t + 2 < faces.length; t += 3) if (share[faces[t]] < 0.5) tris.push(start + faces[t], start + faces[t + 1], start + faces[t + 2])
      }
    }
    for (const { mesh, placed, points, normals, head } of sinking) {
      const side = insideOut(points, normals, trianglesOf(mesh)) ? -1 : 1, ways = smoothWays(points, normals.map((n) => side * n))
      const position = mesh.geometry.attributes.position.array as Float32Array, turn = new Matrix3(), way = new Vector3()
      depthsUnder(points, ways, cover, tris).forEach((deep, i) => {
        if (!deep || head[i] >= 0.5) return
        // from the world back into the mesh, as the bones hold the vertex
        const [x, y, z] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((axis) => placed.turn(i, axis))
        turn.set(x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]).invert()
        way.fromArray(ways, 3 * i).multiplyScalar(-deep).applyMatrix3(turn)
        for (let a = 0; a < 3; a++) position[3 * i + a] += way.getComponent(a)
      })
    }
  } finally {
    for (const [o, m] of now) o.matrixWorld.copy(m)
  }
}
