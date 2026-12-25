// Bust zones (look3d.zones) as soft bodies: a bone and a tip bone per zone, moved by the springs of soft.ts, which feel
// how the chest speeds up and slows down. vrmPuppet.addZones makes the bones and the skin weights, VrmPuppet.frame runs
// the springs. Unit-tested in node (tests/softZones.test.ts).
import { Box3, Matrix4, Quaternion, Ray, Triangle, Vector3, type Object3D } from 'three'
import type { SwingZone, Vec3 } from './look3d.ts'
import type { Surface } from './swing3d.ts'
import { FIGURE, MASS_RADIUS, SoftPair, type Mat3, type Pose } from './soft.ts'
import { scaleSpring } from './view3d.ts'

/** Zone size (percent of the figure) that covers a mass of MASS_RADIUS; smaller zones move less, larger ones only reach further. */
const FULL_SIZE = 5
/** The foremost point of the skin lies this far in front of the middle of the mass, and the tip's middle here from it. */
const FRONT = 0.07
const TIP: Vec3 = [0, -0.005, 0.042]
/** Around the tip's middle the skin follows the tip up to the first distance and no longer from the second on. */
const TIP_REACH = [0.032, 0.044]
/** Layers up to this far apart (metres of soft.ts) move together (layerOf), by the one whose triangles are this many times as large; away from the point BEHIND the mass is outward. */
const LAYER = 0.025
const COARSER = 1.2
const BEHIND = 0.1
/** A longer frame is a pause, and a farther way in one frame (in figure heights) a jump: neither pushes. The figure's dt is cut to this (VrmPuppet.frame). */
export const MAX_DT = 0.1
const MAX_WAY = 0.2
/** Least pull back to rest: without any the mass would stay where it was pushed. */
const MIN_STIFFNESS = 0.1

/** Model units per metre of soft.ts. */
export const softScale = (z: SwingZone, height: number) => (height / FIGURE) * Math.min(1, z.size / FULL_SIZE)

/** Where the mass, its tip and the zone's end lie; `forward` is where the figure faces, all in the model's space. */
export function softJoints(z: SwingZone, forward: Vector3, scale: number): Vec3[] {
  const end = new Vector3(...z.tip)
  const mass = end.clone().addScaledVector(forward, -FRONT * scale)
  const tip = mass.clone().addScaledVector(forward, TIP[2] * scale)
  tip.y += TIP[1] * scale
  return [mass, tip, end].map((p) => p.toArray())
}

/** The shares of the mass and the tip in skin `distance` model units from the middle of the tip. */
export function softWeights(distance: number, scale: number): [joint: number, weight: number][] {
  const t = Math.min(1, Math.max(0, (TIP_REACH[1] - distance / scale) / (TIP_REACH[1] - TIP_REACH[0])))
  const tip = t * t * (3 - 2 * t)
  return [[0, 1 - tip], [1, tip]]
}

/**
 * What lies close over or under the `vertices` of a zone on larger triangles: for each vertex the corners of the largest
 * one and their shares of the place across from it. Between its corners a coarse shirt moves along straight lines, while
 * the finer skin below (or a finer tie above) would follow the curved weights exactly and cut through it: it takes the
 * shirt's weights at that place instead. The surface at rest: `points`, their `node` (swing3d.surfaceGraph) and `tris`;
 * `mass`: the middle of the mass.
 */
export function layerOf({ points, node }: Pick<Surface, 'points' | 'node'>, tris: ArrayLike<number>, vertices: readonly number[], mass: Vec3, forward: Vector3, scale: number) {
  const out = new Map<number, [vertex: number, share: number][]>()
  const reach = LAYER * scale
  const behind = new Vector3(...mass).addScaledVector(forward, -BEHIND * scale)
  const near = new Set(vertices)
  const box = new Box3()
  const at = (v: number) => new Vector3().fromArray(points, v * 3)
  /** Outward per node, over a few millimetres: small folds and the inside-out shells of outlines do not count. */
  const outward = new Map<number, Vector3>()
  /** The longest edge at each vertex. */
  const longest = new Map<number, number>()
  const edge = new Vector3()
  /** The triangles by the cubes of side `reach` they pass through. */
  const layers = new Map<string, { corners: number[]; t: Triangle; size: number }[]>()
  const cubes = (box: Box3) => {
    const [lo, hi] = [box.min, box.max].map((p) => p.toArray().map((v) => Math.floor(v / reach)))
    const keys: string[] = []
    // A triangle to a vertex a broken exporter threw far away is no layer.
    if (hi.some((h, i) => h - lo[i] > 64)) return keys
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) keys.push(`${x},${y},${z}`)
    return keys
  }
  for (let i = 0; i + 2 < tris.length; i += 3) {
    const corners = [tris[i], tris[i + 1], tris[i + 2]]
    if (!corners.some((v) => near.has(v))) continue
    const t = new Triangle(...(corners.map(at) as [Vector3, Vector3, Vector3]))
    const size = Math.max(t.a.distanceTo(t.b), t.b.distanceTo(t.c), t.c.distanceTo(t.a))
    const normal = new Vector3().subVectors(t.b, t.a).cross(edge.subVectors(t.c, t.a))
    if (normal.dot(t.getMidpoint(edge).sub(behind)) < 0) normal.negate()
    for (const v of corners) {
      outward.set(node[v], (outward.get(node[v]) ?? new Vector3()).add(normal))
      longest.set(v, Math.max(longest.get(v) ?? 0, size))
    }
    for (const k of cubes(box.setFromPoints([t.a, t.b, t.c]))) layers.get(k)?.push({ corners, t, size }) ?? layers.set(k, [{ corners, t, size }])
  }
  const ray = new Ray()
  const hit = new Vector3()
  const share = new Vector3()
  for (const v of vertices) {
    const way = outward.get(node[v])
    if (!way) continue
    // One ray through both sides.
    ray.direction.copy(way).normalize()
    ray.origin.fromArray(points, v * 3).addScaledVector(ray.direction, -reach)
    let most = COARSER * longest.get(v)!
    const end = ray.at(2 * reach, hit)
    for (const { corners, t, size } of cubes(box.setFromPoints([ray.origin, end])).flatMap((k) => layers.get(k) ?? [])) {
      if (size <= most || corners.includes(v) || !ray.intersectTriangle(t.a, t.b, t.c, false, hit)) continue
      if (hit.distanceTo(ray.origin) > 2 * reach || !t.getBarycoord(hit, share)) continue
      most = size
      out.set(v, corners.map((c, i) => [c, share.getComponent(i)]))
    }
  }
  return out
}

/**
 * Which zones are the two sides of one bust, by how far each lies to the side of the chest's middle: every zone goes
 * with the free one on the other side that is nearest to its mirror image. The rest swing on their own.
 */
export function pairSides(side: readonly number[]): ([number] | [number, number])[] {
  const free = new Set(side.keys())
  const out: ([number] | [number, number])[] = []
  for (const a of side.keys()) {
    if (!free.delete(a)) continue
    let best = -1
    for (const b of free) if (side[a] * side[b] < 0 && (best < 0 || Math.abs(side[a] + side[b]) < Math.abs(side[a] + side[best]))) best = b
    free.delete(best)
    out.push(best < 0 ? [a] : [a, best])
  }
  return out
}

/** The bones of one zone, and world metres per metre of soft.ts. */
export interface SoftBones {
  mass: Object3D
  tip: Object3D
  scale: number
}
interface Group {
  chest: Object3D
  soft: SoftPair
  sides: { mass: Object3D; tip: Object3D; at: Vector3; tipAt: Vector3; turn: Quaternion }[]
  scale: number
  /** Units of the chest's space per metre of soft.ts. */
  local: number
  /** The middle of the masses in the chest's space; its last place (null: none to compare with) and speed in the world. */
  middle: Vector3
  last: Vector3 | null
  speed: Vector3 | null
}

export class SoftZones {
  private groups: Group[]
  private height: number

  /** With the figure at rest, at its final place and size (`height` in world metres). */
  constructor(zones: readonly SoftBones[], height: number) {
    this.height = height
    const at = (o: Object3D) => o.getWorldPosition(new Vector3())
    this.groups = pairSides(zones.map(({ mass }) => at(mass).x - at(mass.parent!).x)).map((pair) => {
      const own = pair.map((i) => zones[i])
      const chest = own[0].mass.parent!
      const scale = Math.min(...own.map((z) => z.scale))
      const centres = own.map(({ mass }) => at(mass).divideScalar(scale).toArray()) as [Vec3] | [Vec3, Vec3]
      const middle = own.reduce((sum, { mass }) => sum.addScaledVector(mass.position, 1 / own.length), new Vector3())
      const sides = own.map(({ mass, tip }) => ({ mass, tip, at: mass.position.clone(), tipAt: tip.position.clone(), turn: mass.quaternion.clone() }))
      return { chest, soft: new SoftPair(centres), sides, scale, local: scale / chest.getWorldScale(new Vector3()).x, middle, last: null, speed: null }
    })
  }

  get size() {
    return this.groups.length
  }

  /** The bones of the masses. */
  get masses() {
    return this.groups.flatMap((g) => g.sides.map((s) => s.mass))
  }

  /** The spring sliders, percent (100 = soft.ts). */
  springs(stiffness: number, damping: number) {
    // Half the most drag scaleSpring allows, so that all of the slider counts.
    const s = scaleSpring(1, 0.5, stiffness, damping)
    for (const { soft } of this.groups) Object.assign(soft, { stiffness: Math.max(MIN_STIFFNESS, s.stiffness), damping: 2 * s.dragForce })
  }

  /**
   * One frame of `dt` seconds, with the figure's bones in their new pose. (`x`, `y`): how far (world metres) the chest is
   * behind where a window drag should have taken it (planted feet).
   */
  update(dt: number, x = 0, y = 0) {
    for (const g of this.groups) {
      // No time passes: nothing moves, and what the chest does meanwhile is no push.
      if (!(dt > 0)) {
        g.last = g.speed = null
        continue
      }
      g.chest.updateWorldMatrix(true, false)
      const now = g.chest.localToWorld(g.middle.clone())
      now.x += x
      now.y += y
      const way = g.last && dt < MAX_DT ? now.clone().sub(g.last) : null
      const speed = way && way.length() < MAX_WAY * this.height ? way.divideScalar(dt) : null
      g.soft.drive = [0, 0, 0]
      if (speed && g.speed) {
        // Into the springs' axes, which turn with the chest.
        const back = g.chest.getWorldQuaternion(new Quaternion()).multiply(g.sides[0].turn).invert()
        g.soft.drive = speed.clone().sub(g.speed).multiplyScalar(-1 / (dt * g.scale)).applyQuaternion(back).toArray()
      }
      g.last = now
      g.speed = speed
      g.soft.advance(dt)
      g.soft.poses().forEach((pose, i) => place(g.sides[i], pose, g.local))
    }
  }
}

const rotation = new Matrix4()
const none = new Vector3()
/** A turn with scaling (soft.lean) as a bone's rotation and scale. */
function turnTo(bone: Object3D, [a, b, c, d, e, f, g, h, i]: Mat3) {
  rotation.set(a, b, c, 0, d, e, f, 0, g, h, i, 0, 0, 0, 0, 1).decompose(none, bone.quaternion, bone.scale)
}
function place({ mass, tip, at, tipAt, turn }: Group['sides'][number], pose: Pose, local: number) {
  turnTo(mass, pose.turn)
  mass.quaternion.premultiply(turn)
  mass.position.set(...pose.move).multiplyScalar(local).applyQuaternion(turn).add(at)
  turnTo(tip, pose.tipTurn)
  tip.position.set(...pose.tipMove).multiplyScalar(local).add(tipAt)
}
