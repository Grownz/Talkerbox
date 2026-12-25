// Loose clothes of a 3D character as cloth (look3d `cloth`): the chosen meshes are fitted to the solver (clothFit.ts),
// simulated on the GPU over the figure's skin (clothGpu.ts) and drawn as skinned meshes whose bones are the simulated
// vertices. vrmPuppet.ts imports this module dynamically, only for a character that has cloth switched on. Without
// WebGPU, after a lost device, or when the GPU cannot keep up, the clothes go back to plain skinning.
import { Box3, BufferAttribute, Matrix4, Skeleton, Vector3, type BufferGeometry, type Mesh, type Object3D, type SkinnedMesh } from 'three'
import { buildCloth, HEADER, insets, packStep, SHAPE_FLOATS, type Cloth, type Shape } from './cloth.ts'
import { bodyOf, Colliders, countOf, shown, Skin, skinnedOf, trianglesOf } from './clothBody.ts'
import { apart, copies, covered, Drape, hold, loose, oneSided, pieces, reduce, weld, type Pieces, type Welded } from './clothFit.ts'
import { GpuCloth, requestDevice } from './clothGpu.ts'
import { Pacer, type Timed } from './clothPace.ts'
import { LEVELS, Quality } from './clothQuality.ts'
import type { ClothLook } from './look3d.ts'
import type { MeshPart, Vrm3d } from './vrmPuppet.ts'

/** Pull towards the skinned place where a vertex is almost held, 1/s^2 per mass: at rest it hangs 2.7 mm below it. */
const PULL = 3600
/** Skin this far below the hem still counts as under the garment: a leg that lifts brings it up. */
const BELOW = 0.1
/** Trimmings this far from the cloth do not hang on it: they stay skinned. */
const FAR = 0.02
/** What is drawn under the cloth (skin, tights, a tucked shirt) lies this much deeper, if it is this close. */
const TUCK = 0.002, UNDER = 0.04
/** Cloth farther than this from where skinning puts it has come apart, metres. */
const LOST = 1.5
/** The cloth goes off when it has broken this often, or was LATE seconds behind for a good while (TIRED seconds beyond a quarter of the time). */
const BREAKS = 3, LATE = 0.05, TIRED = 5

/** The surface of some meshes in their present pose, in the order of the file, without those that only outline an earlier one. */
function surfaceOf(meshes: readonly SkinnedMesh[], points: Float32Array): Welded {
  const tris: number[] = []
  let start = 0
  for (const m of meshes) {
    const own = trianglesOf(m).map((v) => start + v)
    if (!tris.length || !copies(own, points, tris)) for (const v of own) tris.push(v)
    start += countOf(m)
  }
  return weld(points, Uint32Array.from(tris))
}

/** The positions of what lies under a garment, tucked in; kept, as the GPU's copy of an attribute is only freed with its geometry. */
const tuckedIn = new WeakMap<BufferGeometry, BufferAttribute>()

/** The chosen parts of a figure as one garment: the cloth, what holds it, what it lies on and how it is drawn. */
export class Garment {
  readonly cloth: Cloth
  /** The part that hangs, before and after it was reduced for the solver; the skin, and the numbers of both in their meshes. */
  readonly surface: Welded
  readonly sim: Welded
  readonly body: Pieces
  readonly meshes: SkinnedMesh[]
  readonly skin: SkinnedMesh[]
  private held: Float64Array
  private seam: Float64Array
  private targets: Skin
  private colliders: Colliders
  private drape: Drape
  private drawn: { mesh: SkinnedMesh; own: [BufferGeometry, Skeleton]; hung: [BufferGeometry, Skeleton] }[] = []
  private under: { mesh: Mesh; own: BufferGeometry['attributes']['position']; tucked: BufferAttribute }[] = []
  private on = false

  /** With the figure in its rest pose and its matrices current. `v.parts` as they are switched on now. Throws when nothing can hang. */
  constructor(v: Pick<Vrm3d, 'vrm' | 'soft' | 'parts'>, look: ClothLook) {
    const parts = v.parts.filter((p) => look.parts.includes(p.key) && shown(p)), skinPart = bodyOf(v, parts)
    if (!parts.length) throw new Error('The chosen parts are not shown.')
    if (!skinPart) throw new Error('No skin found to lie on.')
    const meshes = (this.meshes = parts.flatMap(skinnedOf)), every = new Skin(meshes), points = new Float32Array(3 * every.count), normals = points.slice()
    every.place(points, normals)
    // how much each vertex is held, by the height of its own part
    const everywhere = new Float64Array(every.count)
    let start = 0
    for (const p of parts) {
      const end = start + skinnedOf(p).reduce((n, m) => n + countOf(m), 0)
      let [low, high] = [Infinity, -Infinity]
      for (let i = start; i < end; i++) [low, high] = [Math.min(low, points[3 * i + 1]), Math.max(high, points[3 * i + 1])]
      const down = (percent: number) => high - (percent / 100) * (high - low)
      for (let i = start; i < end; i++) everywhere[i] = hold(points[3 * i + 1], down(look.hold) - 1e-6, down(look.free))
      start = end
    }
    const heldOf = (w: Welded) => Float64Array.from(w.from, (i) => everywhere[i])
    this.skin = skinnedOf(skinPart)
    const all = new Skin(this.skin), whole = surfaceOf(meshes, points), body = (this.body = pieces(surfaceOf(this.skin, all.place(new Float32Array(3 * all.count))), true))
    const cloths = pieces(oneSided(whole, body.points)), surface = (this.surface = loose(cloths, heldOf(cloths)))
    if (!surface.faces.length) throw new Error('Nothing here can hang freely.')
    const sim = (this.sim = reduce(surface)), held = (this.held = heldOf(sim))
    // the cloth is drawn towards the skinned place already: only the seam to the held part needs more
    this.seam = held.map((h) => h ** 8)
    this.cloth = buildCloth(sim.points, sim.faces, Uint8Array.from(held, (h) => (h >= 1 ? 1 : 0)), true)
    const room = new Box3().setFromArray(sim.points)
    room.min.y -= BELOW
    this.colliders = new Colliders(v, new Skin(this.skin, body.from), body.points, room)
    if (!this.colliders.count) throw new Error('No skin under these parts.')
    this.targets = new Skin(meshes, sim.from)
    const shapes = this.shapes()
    this.cloth.inset = insets(this.cloth, packStep(shapes, shapes, [0, 0, 0], 1, 'fallback', true, this.goal()))

    // trimmings that do not hang on the cloth stay skinned
    start = 0
    const below = meshes.flatMap((m) => { const own = trianglesOf(m).map((i) => start + i); start += countOf(m); return own })
      .filter((_, i, tris) => [0, 1, 2].some((k) => everywhere[tris[i - (i % 3) + k]] < 1))
    for (const i of apart(points, below, sim.points, sim.faces, FAR)) everywhere[i] = 1
    this.drape = new Drape(sim)
    const free = [...new Set(below)].filter((i) => everywhere[i] < 1), hung = this.drape.hang(free.flatMap((i) => [points[3 * i], points[3 * i + 1], points[3 * i + 2]]))
    const skeletons = new Map<Skeleton, Skeleton>(), p = new Vector3()
    start = 0
    for (const mesh of meshes) {
      const own = mesh.skeleton, bones = own.bones.length, count = countOf(mesh), geometry = mesh.geometry.clone(), { position, normal, tangent, skinIndex, skinWeight } = mesh.geometry.attributes
      let skeleton = skeletons.get(own)
      if (!skeleton) skeletons.set(own, (skeleton = new Skeleton([...own.bones, ...this.drape.bones], [...own.boneInverses, ...this.drape.bones.map(() => new Matrix4())])))
      const copy = (a: typeof position, type: Float32ArrayConstructor | Uint16ArrayConstructor) => {
        const out = new BufferAttribute(new type(count * a.itemSize), a.itemSize)
        for (let i = 0; i < count; i++) for (let c = 0; c < a.itemSize; c++) out.setComponent(i, c, a.getComponent(i, c))
        return out
      }
      const made = { position: copy(position, Float32Array), skinIndex: copy(skinIndex, Uint16Array), skinWeight: copy(skinWeight, Float32Array), ...(normal && { normal: copy(normal, Float32Array) }), ...(tangent && { tangent: copy(tangent, Float32Array) }) }
      // what hangs is stored as it is drawn at rest in the world: its bones move it from there
      const back = mesh.bindMatrix.clone().invert()
      free.forEach((i, k) => {
        if (i < start || i >= start + count) return
        const { ids, share, at } = hung[k], j = i - start
        p.set(...at).applyMatrix4(back)
        made.position.setXYZ(j, p.x, p.y, p.z)
        for (const a of [made.normal, made.tangent]) {
          if (!a) continue
          p.set(...every.turn(i, [a.getX(j), a.getY(j), a.getZ(j)])).transformDirection(back)
          a.setXYZ(j, p.x, p.y, p.z)
        }
        made.skinIndex.setXYZW(j, bones + ids[0], bones + ids[1], bones + ids[2], 0)
        made.skinWeight.setXYZW(j, share[0], share[1], share[2], 0)
      })
      for (const [name, a] of Object.entries(made)) geometry.setAttribute(name, a)
      this.drawn.push({ mesh, own: [mesh.geometry, own], hung: [geometry, skeleton] })
      start += count
    }
    for (const mesh of v.parts.filter((o) => !parts.includes(o) && shown(o)).flatMap(skinnedOf)) {
      const s = new Skin([mesh]), at = new Float32Array(3 * s.count), out = at.slice(), deep = new Float64Array(s.count)
      s.place(at, out)
      const near = Array.from({ length: s.count }, (_, i) => i).filter((i) => room.containsPoint(p.fromArray(at, 3 * i)))
      // the inside of what has a thickness looks the other way, and goes along with its outside
      covered(near.flatMap((i) => [at[3 * i], at[3 * i + 1], at[3 * i + 2]]), surface.points, surface.faces, UNDER).forEach((way, k) => {
        if (way) deep[near[k]] = p.fromArray(out, 3 * near[k]).dot(new Vector3(...way)) < 0 ? -TUCK : TUCK
      })
      if (!deep.some((d) => d)) continue
      const tucked = tuckedIn.get(mesh.geometry) ?? new BufferAttribute(new Float32Array(3 * s.count), 3)
      tuckedIn.set(mesh.geometry, tucked)
      ;(tucked.array as Float32Array).set(s.tuck((i) => deep[i]))
      tucked.needsUpdate = true
      this.under.push({ mesh, own: mesh.geometry.attributes.position, tucked })
    }
  }

  get about() {
    return { hanging: this.surface.points.length / 3, simulated: this.cloth.count, triangles: this.cloth.faces.length / 3, held: this.held.filter((h) => h >= 1).length, colliders: this.colliders.count }
  }
  get shapeCount() { return this.colliders.count }

  /** The body as the bones are now. */
  shapes(): Shape[] { return this.colliders.now() }

  /** Where skinning puts the cloth as the bones are now, and the pull towards it. */
  goal(): Float32Array {
    const out = this.targets.place(new Float32Array(4 * this.cloth.count), undefined, 4)
    this.held.forEach((h, i) => { out[4 * i + 3] = PULL * h * h })
    return out
  }

  /** Draws the parts as cloth, or skinned as they were. */
  hang(on: boolean) {
    if (on === this.on) return
    this.on = on
    for (const { mesh, own, hung } of this.drawn) {
      // the anime look keeps its two materials in the groups, which it may have changed meanwhile
      const { groups } = mesh.geometry
      ;[mesh.geometry, mesh.skeleton] = on ? hung : own
      mesh.geometry.groups = groups
    }
    for (const { mesh, own, tucked } of this.under) mesh.geometry.setAttribute('position', on ? tucked : own)
  }

  /** Puts the drawn garment on the cloth at `x` (three numbers each), with the skinned places `goal` that belong to it. */
  set(x: ArrayLike<number>, goal: ArrayLike<number>) {
    const now = Float64Array.from(x)
    this.seam.forEach((h, i) => { for (let a = 0; h > 0 && a < 3; a++) now[3 * i + a] += h * (goal[4 * i + a] - now[3 * i + a]) })
    this.drape.set(now)
  }

  dispose() {
    this.hang(false)
    for (const { hung: [geometry, skeleton] } of this.drawn) {
      geometry.dispose()
      skeleton.dispose()
    }
  }
}

/** What a finished time step was made with. */
interface Moment extends Timed { goal: Float32Array }
/** The figure in one drawn frame: all its matrices, and what the solver needs of it. */
interface Pose { time: number; matrices: Float64Array; goal: Float32Array; shapes: Shape[] }

const mix = <T extends Float32Array | Float64Array>(a: T, b: T, t: number): T => a.map((v, i) => v + t * (b[i] - v)) as T
const mixShapes = (a: Shape[], b: Shape[], t: number): Shape[] =>
  a.map((s, i) => ({ c: s.c.map((v, k) => v + t * (b[i].c[k] - v)) as Shape['c'], m: s.m.map((v, k) => v + t * (b[i].m[k] - v)) as Shape['m'] }))
/** The cloth of `from`, moved along by what skinning did since: for the moments the solver has nothing for. */
const carry = (from: Moment, goal: Float32Array) => from.x!.map((v, k) => { const j = 4 * Math.floor(k / 3) + (k % 3); return v + goal[j] - from.goal[j] })

/**
 * The cloth of a figure, kept in step with its animation. The solver can only work on motion that has happened, so the
 * figure is drawn about two updates late, body and cloth of the same moment. Between two frames every matrix goes
 * straight from one to the other, and with them the skin and the ellipsoids. When the solver is late the body goes on in
 * time and takes the cloth along as it is.
 */
export class ClothView {
  readonly garment: Garment
  readonly pacer: Pacer<Moment>
  private v: Pick<Vrm3d, 'scene' | 'vrm'>
  private objects: Object3D[]
  private device: GPUDevice
  private solver: GpuCloth
  private poses: Pose[] = []
  private known = 0
  private drawn: Float64Array | null = null
  private before: Shape[] | null = null
  private tired = 0
  private gone = false

  private constructor(v: ClothView['v'], objects: Object3D[], garment: Garment, device: GPUDevice, solver: GpuCloth) {
    ;[this.v, this.objects, this.garment, this.device, this.solver] = [v, objects, garment, device, solver]
    this.pacer = new Pacer<Moment>({ goal: garment.goal() }, (l, time) => {
      const { goal, shapes } = this.at(time), step = packStep(this.before ?? shapes, shapes, [0, 0, 0], l.dt, l.optimiser, true, goal)
      this.before = shapes
      return { step, moment: { goal: step.subarray(HEADER + SHAPE_FLOATS * shapes.length) } }
    }, (time, last) => {
      const { goal } = this.at(time), x = last?.x ? carry(last, goal) : goal.filter((_, k) => k % 4 < 3)
      solver.reset([0, 0, 0], x)
      this.before = null
      return { goal, x }
    })
    this.pacer.known = 0
    // at the lowest level, 7 iterations, a dense garment breaks
    this.pacer.quality.fallback = new Quality(LEVELS.fallback.slice(0, -1))
    this.pacer.sound = (x, { goal }) => x.every((p, k) => Math.abs(p - goal[4 * Math.floor(k / 3) + (k % 3)]) < LOST)
  }

  /**
   * Fits and starts the cloth; the figure is animated meanwhile. `rest`: the matrices of the model's objects in its rest
   * pose. Null when `alive` said no in between; throws when the cloth cannot run here. Nothing is left allocated then.
   */
  static async create(v: Vrm3d, rest: ReadonlyMap<Object3D, Matrix4>, look: ClothLook, alive: () => boolean): Promise<ClothView | null> {
    const device = await requestDevice()
    let garment: Garment | null = null, solver: GpuCloth | null = null, problem = ''
    const lost = device.lost.then((e) => { problem ||= `GPU device lost: ${e.message}` })
    device.onuncapturederror = (e) => { problem ||= e.error.message }
    try {
      if (alive()) {
        // the editor's zones need the meshes as they were loaded
        v.swing.rest?.()
        v.scene.updateMatrixWorld()
        const objects = [...rest.keys()], now = objects.map((o) => o.matrixWorld.clone())
        objects.forEach((o) => o.matrixWorld.copy(rest.get(o)!))
        try { garment = new Garment(v, look) } finally { objects.forEach((o, i) => o.matrixWorld.copy(now[i])) }
        solver = await GpuCloth.create(device, garment.cloth, garment.shapeCount)
        if (alive()) {
          const view = new ClothView(v, objects, garment, device, solver)
          view.record()
          await view.pacer.warmUp(solver)
          if (problem) throw new Error(problem)
          if (alive()) {
            // the figure has moved on: the cloth starts where it is now, as it hangs
            v.scene.updateMatrixWorld()
            view.poses = []
            view.record()
            view.pacer.restart()
            device.onuncapturederror = (e) => { view.pacer.fail(e.error.message) }
            void lost.then(() => view.pacer.fail(problem))
            return view
          }
        }
      }
    } catch (e) {
      garment?.dispose()
      device.destroy()
      throw e
    }
    garment?.dispose()
    solver?.destroy()
    device.destroy()
    return null
  }

  /** Why the cloth cannot go on; '' while it can. */
  get problem() {
    return !this.pacer.solver ? this.pacer.note || 'The solver stopped.' : this.pacer.broken >= BREAKS ? 'The cloth came apart.' : this.tired > TIRED ? 'The graphics card is too slow or too busy.' : ''
  }

  private record() {
    const { objects } = this, matrices = new Float64Array(16 * objects.length)
    objects.forEach((o, i) => o.matrixWorld.toArray(matrices, 16 * i))
    this.poses.push({ time: this.known, matrices, goal: this.garment.goal(), shapes: this.garment.shapes() })
  }

  /** The two frames around `time`, and how far it is from the first to the second. */
  private around(time: number): [Pose, Pose, number] {
    const i = Math.max(1, this.poses.findIndex((p) => p.time >= time)), last = this.poses.length - 1
    const [a, b] = time >= this.poses[last].time ? [this.poses[last], this.poses[last]] : [this.poses[i - 1], this.poses[i]]
    return [a, b, b.time > a.time ? Math.max(0, (time - a.time) / (b.time - a.time)) : 0]
  }
  private at(time: number) {
    const [a, b, t] = this.around(time)
    return { goal: mix(a.goal, b.goal, t), shapes: mixShapes(a.shapes, b.shapes, t) }
  }

  /** A new frame, `dt` seconds after the last one: the bones are in their new pose. */
  frame(dt: number) {
    const { pacer, poses } = this
    this.v.scene.updateMatrixWorld()
    if (dt > 0) {
      this.known += dt
      this.record()
    }
    pacer.known = this.known
    const [a, b, t] = pacer.tick(1000 * dt), { shown } = pacer
    while (poses.length > 2 && poses[1].time <= Math.min(shown, pacer.end)) poses.shift()
    const [p, q, s] = this.around(shown), goal = mix(p.goal, q.goal, s)
    const late = shown > b.time
    this.tired = Math.max(0, this.tired + (shown > b.time + LATE ? 0.75 : -0.25) * dt)
    this.garment.set(late ? carry(b, goal) : shown < a.time ? carry(a, goal) : mix(a.x!, b.x!, t), goal)
    this.drawn = mix(p.matrices, q.matrices, s)
    this.garment.hang(true)
  }

  private place(matrices: Float64Array) {
    this.objects.forEach((o, i) => o.matrixWorld.fromArray(matrices, 16 * i))
  }

  /** Puts the figure where the cloth belongs for drawing; call the result to put it back. */
  pose(): () => void {
    const { scene, vrm } = this.v, { drawn } = this
    if (!drawn) return () => {}
    for (const o of scene.children) if (o !== vrm.scene) o.updateMatrixWorld()
    scene.matrixWorldAutoUpdate = false
    this.place(drawn)
    return () => {
      this.place(this.poses[this.poses.length - 1].matrices)
      scene.matrixWorldAutoUpdate = true
    }
  }

  /** Back to plain skinning; frees everything. */
  destroy() {
    if (this.gone) return
    this.gone = true
    this.pacer.paused = true
    this.garment.dispose()
    this.solver.destroy()
    this.device.destroy()
  }
}
