// Swinging hair lies on the figure instead of going through its clothes: what the figure shows below the head is
// sampled once from its skin, bone by bone, and every spring joint below the head collides with those samples
// (a collider shape of our own for three-vrm's spring bones). Unit-tested in node (tests/hairColliders.test.ts).
import { Matrix4, Sphere, Vector3, type Object3D, type SkinnedMesh } from 'three'
import { VRMSpringBoneCollider, VRMSpringBoneColliderShape, type VRM } from '@pixiv/three-vrm'
import type { HumanBone } from './humanoidMap.ts'

/** Metres. shortcut: points and not triangles, mesh collision if hair still slips through coarse meshes. Samples are this far apart at most, one kept per cube of this size and facing. */
const SPACING = 0.012
/** How far to the side of a sample it still counts. */
const AROUND = 0.014
/** A sample counts down to this far below it, on thin parts less (they have another side close behind). */
const DEPTH = 0.03
/** Half the width of a strand: the joints run inside the hair. */
const STRAND = 0.008

/** The bones that carry surface, each with the bone its axis runs to (none: upright; a hand: on from the forearm). */
const CARRIERS: [HumanBone, HumanBone?][] = [
  ['hips'], ['spine'], ['chest'], ['upperChest'], ['neck'], ['leftUpperLeg', 'leftLowerLeg'], ['rightUpperLeg', 'rightLowerLeg'],
  ['leftShoulder', 'leftUpperArm'], ['rightShoulder', 'rightUpperArm'],
  ['leftUpperArm', 'leftLowerArm'], ['rightUpperArm', 'rightLowerArm'],
  ['leftLowerArm', 'leftHand'], ['rightLowerArm', 'rightHand'],
  ['leftHand'], ['rightHand'],
]

/** Surface points with outward normals, in the collider's own space; answers how deep a point sits below them. */
export class SurfaceShape extends VRMSpringBoneColliderShape {
  private readonly cells = new Map<number, number[]>()
  private readonly bounds = new Sphere()
  private readonly inverse = new Matrix4()
  private readonly local = new Vector3()
  private readonly samples: Float32Array
  private readonly unit: number

  /** `samples`: point, normal and depth, seven numbers each. `unit`: one metre in the collider's space. */
  constructor(samples: Float32Array, unit: number) {
    super()
    this.samples = samples
    this.unit = unit
    const points: Vector3[] = []
    for (let i = 0; i < samples.length; i += 7) {
      points.push(new Vector3(samples[i], samples[i + 1], samples[i + 2]))
      const key = this.key(samples[i], samples[i + 1], samples[i + 2])
      this.cells.get(key)?.push(i) ?? this.cells.set(key, [i])
    }
    this.bounds.setFromPoints(points)
    this.bounds.radius += DEPTH * unit
  }

  get type() {
    return 'surface'
  }

  private key(x: number, y: number, z: number, i = 0, j = 0, k = 0) {
    const size = DEPTH * this.unit
    return (Math.floor(x / size) + i) * 1048576 + (Math.floor(y / size) + j) * 1024 + Math.floor(z / size) + k
  }

  calculateCollision(matrix: Matrix4, position: Vector3, radius: number, target: Vector3): number {
    const p = this.local.copy(position).applyMatrix4(this.inverse.copy(matrix).invert())
    const thick = (radius + STRAND) * this.unit
    if (p.distanceTo(this.bounds.center) > this.bounds.radius + thick) return 1
    const s = this.samples
    let lowest = thick
    let hit = -1
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++)
          for (const at of this.cells.get(this.key(p.x, p.y, p.z, i, j, k)) ?? []) {
            const [x, y, z] = [p.x - s[at], p.y - s[at + 1], p.z - s[at + 2]]
            const height = x * s[at + 3] + y * s[at + 4] + z * s[at + 5]
            // The lowest height is the outermost layer: a shirt wins over the skin below it.
            if (height >= lowest || height < -s[at + 6]) continue
            if (x * x + y * y + z * z - height * height > (AROUND * this.unit) ** 2) continue
            lowest = height
            hit = at
          }
    if (hit < 0) return 1
    target.set(s[hit + 3], s[hit + 4], s[hit + 5]).transformDirection(matrix)
    return (lowest - thick) / this.unit
  }
}

const under = (o: Object3D | null, top: Object3D): boolean => o !== null && (o === top || under(o.parent, top))

/**
 * Call with the figure in its rest pose, matrices current, before the springs first move. The head's own skin is left
 * out: it carries the hair, and the model brings head colliders.
 */
export function addHairColliders(vrm: Pick<VRM, 'humanoid' | 'springBoneManager' | 'scene'>) {
  const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)
  const head = raw('head')
  const hair = [...(vrm.springBoneManager?.joints ?? [])].filter((j) => head && under(j.bone, head))
  if (!hair.length) return
  const at = (o: Object3D) => o.getWorldPosition(new Vector3())
  // Above the head joint there is only head and what hangs in the hair, whatever it is skinned to.
  const top = at(head!).y
  const carriers = new Map<Object3D, { from: Vector3; to: Vector3; samples: number[]; taken: Set<string> }>()
  for (const [name, next] of CARRIERS) {
    const [bone, end] = [raw(name), next && raw(next)]
    if (!bone) continue
    const from = at(bone)
    const forearm = name.endsWith('Hand') ? raw(name.replace('Hand', 'LowerArm') as HumanBone) : null
    const to = end ? at(end) : forearm ? from.clone().multiplyScalar(2).sub(at(forearm)) : from.clone().add(new Vector3(0, 1, 0))
    carriers.set(bone, { from, to, samples: [], taken: new Set() })
  }
  /** The carrier a joint's skin moves with: the nearest one above it (fingers: the hand, a sleeve's spring: the arm). */
  const carrier = (joint: Object3D) => {
    if (under(joint, head!)) return undefined
    for (let o: Object3D | null = joint; o; o = o.parent) {
      const found = carriers.get(o)
      if (found) return found
    }
  }

  const [a, b, c, normal, p, out, line] = [new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3(), new Vector3()]
  vrm.scene.traverseVisible((o) => {
    const m = o as SkinnedMesh
    if (!m.isSkinnedMesh) return
    const { position, skinIndex, skinWeight } = m.geometry.attributes
    const bones = m.skeleton.bones.map(carrier)
    const world = Array.from({ length: position.count }, (_, i) => m.getVertexPosition(i, new Vector3()).applyMatrix4(m.matrixWorld))
    const owner = world.map((_, i) => {
      let best = 0
      for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, best)) best = k
      return bones[skinIndex.getComponent(i, best)]
    })
    const index = m.geometry.index
    for (let t = 0, n = index?.count ?? position.count; t + 2 < n; t += 3) {
      const [i, j, k] = [0, 1, 2].map((v) => (index ? index.getX(t + v) : t + v))
      const on = owner[i]
      if (!on) continue
      a.copy(world[i]), b.copy(world[j]), c.copy(world[k])
      normal.subVectors(b, a).cross(p.subVectors(c, a)).normalize()
      const steps = Math.max(1, Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)) / SPACING))
      for (let u = 0; u <= steps; u++)
        for (let v = 0; v <= steps - u; v++) {
          p.copy(a).multiplyScalar(u / steps).addScaledVector(b, v / steps).addScaledVector(c, (steps - u - v) / steps)
          if (p.y > top) continue
          // Outward is away from the bone, whichever way the triangle winds (linings, mirrored parts).
          line.subVectors(on.to, on.from)
          const along = Math.max(0, Math.min(1, out.subVectors(p, on.from).dot(line) / line.lengthSq()))
          out.addScaledVector(line, -along)
          const sign = normal.dot(out) < 0 ? -1 : 1
          const key = [p.x, p.y, p.z].map((x) => Math.round(x / SPACING)).join() + [normal.x, normal.y, normal.z].map((x) => Math.round(x * sign)).join()
          if (on.taken.has(key)) continue
          on.taken.add(key)
          on.samples.push(p.x, p.y, p.z, normal.x * sign, normal.y * sign, normal.z * sign, Math.min(DEPTH, 0.9 * out.length()))
        }
    }
  })

  const colliders: VRMSpringBoneCollider[] = []
  for (const [bone, { samples }] of carriers) {
    if (!samples.length) continue
    bone.updateWorldMatrix(true, false)
    const unit = 1 / bone.getWorldScale(new Vector3()).x
    const local = new Float32Array(samples.length)
    const inverse = bone.matrixWorld.clone().invert()
    for (let i = 0; i < samples.length; i += 7) {
      p.fromArray(samples, i).applyMatrix4(inverse).toArray(local, i)
      p.fromArray(samples, i + 3).transformDirection(inverse).toArray(local, i + 3)
      local[i + 6] = samples[i + 6] * unit
    }
    const collider = new VRMSpringBoneCollider(new SurfaceShape(local, unit))
    bone.add(collider)
    collider.updateWorldMatrix(false, false)
    colliders.push(collider)
  }
  // Every joint gets a list of its own: three-vrm shares the groups of the model between joints.
  for (const j of hair) j.colliderGroups = [...j.colliderGroups, { colliders }]
}
