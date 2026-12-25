// The figure under a garment (cloth3d.ts): its skin on the CPU, and the ellipsoids that follow its bones.
import { Matrix4, Vector3, type Box3, type Mesh, type Object3D, type SkinnedMesh } from 'three'
import { matMul, type Shape } from './cloth.ts'
import { cover } from './clothFit.ts'
import type { HumanBone } from './humanoidMap.ts'
import type { Mat3, Vec3 } from './soft.ts'
import type { MeshPart, Vrm3d } from './vrmPuppet.ts'

export const skinnedOf = (p: MeshPart) => p.meshes.filter((m): m is SkinnedMesh => (m as SkinnedMesh).isSkinnedMesh)
export const shown = (p: MeshPart) => p.meshes.some((m) => m.layers.mask)
export const countOf = (m: Mesh) => m.geometry.attributes.position.count
export const trianglesOf = ({ geometry: { index, attributes } }: Mesh) => Array.from({ length: index ? index.count : attributes.position.count }, (_, i) => index?.getX(i) ?? i)

/** The part that is the figure's skin: the shown one that follows the most humanoid bones, of equals the largest. */
export function bodyOf(v: Pick<Vrm3d, 'vrm' | 'parts'>, without: readonly MeshPart[]): MeshPart | null {
  const human = new Set(Object.values(v.vrm.humanoid.humanBones).map((b) => b?.node))
  let best: MeshPart | null = null, most = [0, 0]
  for (const p of v.parts) {
    if (without.includes(p) || !shown(p)) continue
    const seen = new Set<Object3D>()
    let count = 0
    for (const m of skinnedOf(p)) {
      const { skinIndex, skinWeight } = m.geometry.attributes
      count += skinIndex.count
      for (let i = 0; i < skinIndex.count; i++) for (let c = 0; c < 4; c++) if (skinWeight.getComponent(i, c) >= 0.5) seen.add(m.skeleton.bones[skinIndex.getComponent(i, c)])
    }
    const size = [...seen].filter((b) => human.has(b)).length
    if (size && (size > most[0] || (size === most[0] && count > most[1]))) [best, most] = [p, [size, count]]
  }
  return best
}

/** Some vertices of skinned meshes, moved on the CPU. */
export class Skin {
  private bones: { bone: Object3D; bind: Matrix4 }[] = []
  /** Per vertex: position and normal in the mesh, four of `bones`, four weights. */
  private data: Float64Array
  private matrices: Float64Array

  /** `vertices`: numbers in all meshes one after the other; none: all. */
  constructor(meshes: readonly SkinnedMesh[], vertices?: ArrayLike<number>) {
    const starts: number[] = [], known = new Map<Object3D, Map<SkinnedMesh, number>>()
    let count = 0
    for (const m of meshes) { starts.push(count); count += m.geometry.attributes.position.count }
    const list = vertices ?? Uint32Array.from({ length: count }, (_, i) => i)
    this.data = new Float64Array(14 * list.length)
    for (let i = 0; i < list.length; i++) {
      const k = starts.findLastIndex((s) => s <= list[i]), m = meshes[k], v = list[i] - starts[k], { position, normal, skinIndex, skinWeight } = m.geometry.attributes
      for (let a = 0; a < 3; a++) {
        this.data[14 * i + a] = position.getComponent(v, a)
        this.data[14 * i + 3 + a] = normal.getComponent(v, a)
      }
      const total = [0, 1, 2, 3].reduce((s, c) => s + skinWeight.getComponent(v, c), 0) || 1
      for (let c = 0; c < 4; c++) {
        const weight = skinWeight.getComponent(v, c) / total, j = skinIndex.getComponent(v, c), bone = m.skeleton.bones[j]
        if (!(weight > 0) || !bone) continue
        const of = known.get(bone) ?? new Map<SkinnedMesh, number>()
        known.set(bone, of)
        if (!of.has(m)) of.set(m, this.bones.push({ bone, bind: m.skeleton.boneInverses[j].clone().multiply(m.bindMatrix) }) - 1)
        this.data[14 * i + 6 + c] = of.get(m)!
        this.data[14 * i + 10 + c] = weight
      }
    }
    this.matrices = new Float64Array(12 * this.bones.length)
  }

  get count() { return this.data.length / 14 }

  /** World positions, and normals if asked for, as the bones are now. `stride`: numbers from one vertex to the next. */
  place(out: Float32Array, normals?: Float32Array, stride = 3) {
    const { data: d, matrices: m } = this, now = new Matrix4()
    this.bones.forEach(({ bone, bind }, b) => {
      const e = now.multiplyMatrices(bone.matrixWorld, bind).elements
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) m[12 * b + 4 * r + c] = e[4 * c + r]
    })
    for (let i = 0, o = 0; o < d.length; i++, o += 14) for (let r = 0; r < 3; r++) {
      let [p, n] = [0, 0]
      for (let c = 0; c < 4; c++) {
        const w = d[o + 10 + c], k = 12 * d[o + 6 + c] + 4 * r
        if (w === 0) continue
        p += w * (m[k] * d[o] + m[k + 1] * d[o + 1] + m[k + 2] * d[o + 2] + m[k + 3])
        if (normals) n += w * (m[k] * d[o + 3] + m[k + 1] * d[o + 4] + m[k + 2] * d[o + 5])
      }
      out[stride * i + r] = p
      if (normals) normals[3 * i + r] = n
    }
    for (let i = 0; normals && i < normals.length; i += 3) {
      const l = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1
      for (let a = 0; a < 3; a++) normals[i + a] /= l
    }
    return out
  }

  /** A direction in the mesh at vertex `i`, as it was turned and scaled by the last place(). */
  turn(i: number, v: ArrayLike<number>): Vec3 {
    const { data: d, matrices: m } = this, o = 14 * i
    return [0, 1, 2].map((r) => [0, 1, 2, 3].reduce((s, c) => s + d[o + 10 + c] * [0, 1, 2].reduce((t, a) => t + m[12 * d[o + 6 + c] + 4 * r + a] * v[a], 0), 0)) as Vec3
  }

  /** Moves every vertex `depth` metres against its normal, in every stance; returns all positions in the mesh. */
  tuck(depth: (i: number) => number): Float32Array {
    const { data: d } = this, out = new Float32Array(3 * this.count)
    for (let i = 0, o = 0; o < d.length; i++, o += 14) {
      const deep = depth(i)
      if (deep) {
        // the length of the normal once it is skinned: the size of the mesh's unit in the world
        const k = deep / (Math.hypot(...this.turn(i, d.subarray(o + 3, o + 6))) || 1)
        for (let a = 0; a < 3; a++) d[o + a] -= k * d[o + 3 + a]
      }
      for (let a = 0; a < 3; a++) out[3 * i + a] = d[o + a]
    }
    return out
  }

  /** The name of the bone a vertex follows most. */
  boneOf(i: number) {
    const weights = this.data.subarray(14 * i + 10, 14 * i + 14)
    return this.bones[this.data[14 * i + 6 + weights.indexOf(Math.max(...weights))]].bone.name
  }

  /** How much each vertex follows the bones for which `of` gives a number, summed by that number. */
  shares(of: (bone: Object3D) => number, groups: number): Float64Array {
    const mine = this.bones.map(({ bone }) => of(bone)), out = new Float64Array(groups * this.count)
    for (let i = 0; i < this.count; i++) for (let c = 0; c < 4; c++) {
      const w = this.data[14 * i + 10 + c], g = w > 0 ? mine[this.data[14 * i + 6 + c]] : -1
      if (g >= 0) out[groups * i + g] += w
    }
    return out
  }
}

/** The next joint of a limb: its skin is measured along the way there. The trunk is measured upwards, each side on its own. */
const NEXT: Partial<Record<HumanBone, HumanBone>> = {}
for (const s of ['left', 'right'] as const) Object.assign(NEXT, { [`${s}UpperLeg`]: `${s}LowerLeg`, [`${s}LowerLeg`]: `${s}Foot`, [`${s}Shoulder`]: `${s}UpperArm`, [`${s}UpperArm`]: `${s}LowerArm`, [`${s}LowerArm`]: `${s}Hand`, [`${s}Foot`]: `${s}Toes` })
const TRUNK: HumanBone[] = ['hips', 'spine', 'chest', 'upperChest', 'neck']
/** Skin that follows a bone at least this much belongs to its ellipsoids too, so that they overlap where a joint bends. */
const SHARE = 0.3

/** The body under a garment as ellipsoids on the humanoid's bones, from its skin at rest. */
export class Colliders {
  private parts: { bone: Object3D; back: Matrix4; shape: Shape }[] = []

  /** `points`: the skin at rest; `room`: where it matters. The bones' world matrices are taken as they are: the rest pose may be in them alone. */
  constructor(v: Pick<Vrm3d, 'vrm' | 'soft'>, skin: Skin, points: ArrayLike<number>, room: Box3) {
    const names = [...TRUNK, ...Object.keys(NEXT)] as HumanBone[]
    // the bust zones move on their own: their skin gets ellipsoids that go with them
    const raw = [...names.map((n) => v.vrm.humanoid.getRawBoneNode(n)), ...v.soft.masses], count = raw.length
    const owner = (o: Object3D | null): number => (o ? (raw.indexOf(o) >= 0 ? raw.indexOf(o) : owner(o.parent)) : -1)
    // hands and head are no part of what a garment hangs on
    const others = (['head', 'leftHand', 'rightHand'] as const).map((n) => v.vrm.humanoid.getRawBoneNode(n))
    const under = (o: Object3D | null): boolean => !!o && (others.includes(o) || under(o.parent))
    const shares = skin.shares((b) => (under(b) ? -1 : owner(b)), count), place = (o: Object3D) => new Vector3().setFromMatrixPosition(o.matrixWorld)
    raw.forEach((bone, b) => {
      if (!bone) return
      const own: Vec3[] = [], p = new Vector3()
      for (let i = 0; i < skin.count; i++) if (shares[count * i + b] >= SHARE && room.containsPoint(p.fromArray(points, 3 * i))) own.push(p.toArray())
      const next = NEXT[names[b]] && v.vrm.humanoid.getRawBoneNode(NEXT[names[b]]!), middle = place(bone).x
      const groups = !TRUNK.includes(names[b]) || names[b] === 'neck' ? [own] : [own.filter((p) => p[0] > middle - 0.01), own.filter((p) => p[0] < middle + 0.01)]
      const back = bone.matrixWorld.clone().invert(), axis = next ? place(next).sub(place(bone)).toArray() : [0, 1, 0]
      for (const g of groups) if (g.length > 20) for (const shape of cover(g, axis as Vec3)) this.parts.push({ bone, back, shape })
    })
  }

  get count() { return this.parts.length }

  /** The ellipsoids as the bones are now. */
  now(): Shape[] {
    const move = new Matrix4()
    return this.parts.map(({ bone, back, shape }) => {
      const e = move.multiplyMatrices(bone.matrixWorld, back).elements
      const turn: Mat3 = [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]]
      return { c: new Vector3(...shape.c).applyMatrix4(move).toArray(), m: matMul(turn, shape.m) }
    })
  }
}
