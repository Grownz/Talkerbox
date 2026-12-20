// Renderer for a 3D (VRM or plain rigged glTF) character in the avatar window and the docked view: three.js + three-vrm
// on a transparent WebGL canvas. A plain glTF model is wrapped in a three-vrm VRM (glbVrm): a humanoid guessed from its
// bone names and an expression per morph target, so the animation below drives both alike. PuppetView and the model editor import this module dynamically, so both libraries are a separate chunk
// that is loaded only when a 3D character is shown. MToon materials with their outlines, three lights, a soft blob
// shadow under the feet, spring bones (hair, clothes) and procedural animation from the Pose (pose3d.ts): lip-sync,
// moods, blinking, thinking, arm gestures, sway and the bob, plus breathing and eyes on the camera. The character's
// look3d (look3d.ts: expression choices, light, outline, shadow, camera, collider size) is applied by `setLook`.
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import {
  VRM,
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
  VRMHumanoid,
  VRMLoaderPlugin,
  VRMUtils,
  type VRMHumanBones,
  type VRMSpringBoneJoint,
} from '@pixiv/three-vrm'
import { ESSENTIAL_BONES, groupMorphs, resolveHumanoid, type HumanBone } from './humanoidMap.ts'
import { jointKeys, shapeHumanoid } from './humanoidShape.ts'
import type { Puppet } from './demoPuppet'
import type { Pose } from './rigRender'
import { adjustCamera, colliderRadius, defaultLook3d, framingFull, lighting, resolveMap, type Look3d, type Target } from './look3d.ts'
import { ARM_DOWN, MOOD_PRESETS, MOUTH_PART, MOUTH_PRESETS, THINK_LOOK_UP, armRestDown, blankPose3d, pose3d, speechEnvelope, splitMorph } from './pose3d.ts'
import { BodyShift, FOV, FrameBudget, MAX_FPS, View3dError, frameCamera, isSoftwareRenderer, pixelRatio, scaleSpring, springSteps } from './view3d.ts'

/** Elbows slightly bent, radians. */
const ELBOW = 0.15
/** Strength of the generated room light (image-based light) that plain glTF (PBR) materials need, metals above all. */
const ENV_INTENSITY = 0.5
/** A plain glTF model outside this height (metres) is scaled to GLB_HEIGHT: the bust framing works in metres. */
const GLB_HEIGHTS = [0.5, 3]
const GLB_HEIGHT = 1.6

/** three-vrm keeps a joint's Verlet tail positions in its `center` space (private fields of the pinned 3.6.1). */
type Tails = { _currentTail: THREE.Vector3; _prevTail: THREE.Vector3 }
const linear = new THREE.Matrix3()
const toCenter = new THREE.Vector3()

/**
 * The body moved by (dx, dy, 0) world metres. Chains without a `center` simulate in world space, so their tails stay
 * behind and swing. Chains with one keep their tails relative to it and would move along without swinging: their
 * tails are moved back by the same distance (in center space), so they swing exactly like the others.
 */
export function holdCenterChains(joints: Iterable<VRMSpringBoneJoint>, dx: number, dy: number) {
  if (!dx && !dy) return
  for (const j of joints) {
    if (!j.center) continue
    toCenter.set(-dx, -dy, 0).applyMatrix3(linear.setFromMatrix4(j.center.matrixWorld).invert())
    const t = j as unknown as Tails
    t._currentTail.add(toCenter)
    t._prevTail.add(toCenter)
  }
}

/** A loaded model with its scene, ready to be shown by a VrmPuppet; nothing is in the DOM yet. */
export interface Vrm3d {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  vrm: VRM
  /** Rest-pose bounds (arms down) and head height, metres: the camera framing. */
  box: THREE.Box3
  headY: number
  /** -1 for VRM 0.x: its normalized bones face -z, so rotations about x and z turn the other way (three-vrm docs). */
  xz: number
  /** Left and right upper arm turn from the rest pose to hang (ARM_DOWN for VRM's T-pose; measured for plain glTF). */
  armDown: [number, number]
  /** Plain glTF: essential humanoid bones not found (they do not move); empty for VRM. */
  missingBones: HumanBone[]
  /** Plain glTF: the joints and how the bones were found (for the editor's Bones section); null for VRM. */
  skeleton: Skeleton | null
  /** The model's expression names at load (presets and custom ones), for the expression choices. */
  names: string[]
  /** Spring-bone joints with the model's own stiffness and drag, which the global sliders scale; empty: a stiff model. */
  springs: { joint: VRMSpringBoneJoint; stiffness: number; dragForce: number }[]
  /** Sphere and capsule colliders with their own radius, which the collider slider scales. */
  colliders: { shape: { radius: number }; radius: number }[]
  lights: { ambient: THREE.AmbientLight; key: THREE.DirectionalLight; fill: THREE.DirectionalLight; rim: THREE.DirectionalLight }
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  /** MToon outline materials (three-vrm draws the outline as a second material of each mesh). */
  outlines: THREE.Material[]
}

type Bind = VRMExpression['binds'][number]
/** What splitMood changed in an expression, so `unsplit` can put it back when the expression choice changes. */
interface Split {
  e: VRMExpression
  override: VRMExpression['overrideMouth']
  removed: Bind[]
  added: Bind[]
  mouth: VRMExpression | null
}

/**
 * Moves the mouth morphs of the mood expression `name` (pose3d.splitMorph) into a hidden expression `<name>__mouth`, so
 * speech can hold back the mood's smile or open mouth while its eyes and brows stay. Material and texture binds stay
 * with the mood; a mood without recognisable mouth morphs keeps them all (no mouth part).
 */
export function splitMood(em: VRMExpressionManager, name: string): Split | null {
  const e = em.getExpression(name)
  if (!e) return null
  const s: Split = { e, override: e.overrideMouth, removed: [], added: [], mouth: null }
  // A mood must never switch the speech shapes off (some models set overrideMouth to block); pose3d ducks it instead.
  e.overrideMouth = 'none'
  const mouth = new VRMExpression(name + MOUTH_PART)
  for (const b of [...e.binds]) {
    if (!(b instanceof VRMExpressionMorphTargetBind)) continue
    const dict = b.primitives[0]?.morphTargetDictionary
    const morph = dict && Object.keys(dict).find((k) => dict[k] === b.index)
    if (!morph) continue
    const parts = splitMorph(morph, (m) => m in dict)
    if (!parts.mouth.length) continue
    const bind = (m: string) => new VRMExpressionMorphTargetBind({ primitives: b.primitives, index: dict[m], weight: b.weight })
    e.deleteBind(b)
    s.removed.push(b)
    for (const m of parts.eye) {
      const eb = bind(m)
      e.addBind(eb)
      s.added.push(eb)
    }
    for (const m of parts.mouth) mouth.addBind(bind(m))
  }
  // A new expression overrides nothing and is not binary.
  if (mouth.binds.length) em.registerExpression((s.mouth = mouth))
  return s
}

/** Puts a split expression back as the model had it; morphs only the split drove are reset, or they would stick. */
export function unsplit(em: VRMExpressionManager, s: Split) {
  for (const b of s.added) {
    s.e.deleteBind(b)
    b.clearAppliedWeight()
  }
  for (const b of s.removed) s.e.addBind(b)
  s.e.overrideMouth = s.override
  if (s.mouth) {
    s.mouth.clearAppliedWeight()
    em.unregisterExpression(s.mouth)
  }
}

/** Frees the GPU side of a model (geometries, materials, textures, skeletons, room light) and the WebGL context. */
export function release(renderer: Pick<THREE.WebGLRenderer, 'dispose' | 'forceContextLoss' | 'domElement'>, scene?: THREE.Object3D) {
  if (scene) VRMUtils.deepDispose(scene)
  ;(scene as Partial<THREE.Scene> | undefined)?.environment?.dispose()
  renderer.dispose()
  renderer.forceContextLoss()
  renderer.domElement.remove()
}

/** A plain glTF model's joints and humanoid bones, for the editor. */
export interface Skeleton {
  /** Every joint in hierarchy order: its key (look3d.bones value, humanoidShape.jointKeys) and a label. */
  joints: { key: string; label: string }[]
  /** Bone -> joint key as found without the user's choices (by name, or by shape). */
  auto: Partial<Record<HumanBone, string>>
  /** Bones found from the skeleton's shape, with their confidence (0..1); empty when the names gave them. */
  guessed: Partial<Record<HumanBone, number>>
}

/**
 * A three-vrm VRM for a plain rigged glTF model: the humanoid from the skeleton's node names (humanoidMap.ts), or from
 * its shape when the names do not give the essential bones (humanoidShape.ts), then the user's choices (`bones`,
 * look3d.bones; unknown joints are ignored). Bones not found do not move, `missing` lists the essential ones. One
 * expression per morph target name, bound to every mesh that has it. No lookAt, spring bones or MToon. The model keeps
 * its rest pose: VRMHumanoid measures it as it is.
 */
export function glbVrm(gltf: GLTF, bones: Partial<Record<HumanBone, string>> = {}): { vrm: VRM; missing: HumanBone[]; skeleton: Skeleton } {
  const scene = gltf.scene
  const nodes = (gltf.parser.json as { nodes?: { name?: unknown }[] }).nodes ?? []
  // The original names: GLTFLoader drops ':' and '.' from object names (mixamorig:Hips becomes mixamorigHips).
  const joints: [THREE.Object3D, string][] = []
  scene.traverse((o) => {
    const name = nodes[gltf.parser.associations.get(o)?.nodes ?? -1]?.name
    if ((o as THREE.Bone).isBone) joints.push([o, typeof name === 'string' ? name : ''])
  })
  const names = joints.map(([, n]) => n)
  const keys = jointKeys(names)
  const pick: Partial<Record<HumanBone, number>> = {}
  for (const [b, name] of Object.entries(resolveHumanoid(names))) pick[b as HumanBone] = names.indexOf(name)
  let guessed: Skeleton['guessed'] = {}
  scene.updateMatrixWorld(true)
  const found = (m: Partial<Record<HumanBone, number>>) => ESSENTIAL_BONES.filter((b) => m[b] !== undefined).length
  if (found(pick) < ESSENTIAL_BONES.length) {
    const g = shapeHumanoid(joints.map(([o]) => ({ parent: joints.findIndex(([p]) => p === o.parent), pos: o.getWorldPosition(new THREE.Vector3()).toArray() })))
    if (g && found(g.bones) > found(pick)) {
      for (const b of Object.keys(pick) as HumanBone[]) delete pick[b]
      Object.assign(pick, g.bones)
      guessed = g.confidence
    }
  }
  const auto = Object.fromEntries(Object.entries(pick).map(([b, i]) => [b, keys[i]]))
  for (const [b, key] of Object.entries(bones) as [HumanBone, string][]) {
    const i = keys.indexOf(key)
    if (i < 0) continue
    // One joint is one bone: the user's choice takes it from the bone that had it.
    for (const o of Object.keys(pick) as HumanBone[]) if (pick[o] === i) delete pick[o]
    pick[b] = i
  }
  const human: Partial<VRMHumanBones> = {}
  for (const [b, i] of Object.entries(pick)) human[b as HumanBone] = { node: joints[i][0] }
  const label = (i: number) => {
    const p = joints.findIndex(([o]) => o === joints[i][0].parent)
    return `${names[i] || '(unnamed)'}${keys[i] !== names[i] ? ` ${keys[i]}` : ''}${p >= 0 ? ` (child of ${names[p] || keys[p]})` : ''}`
  }
  const skeleton: Skeleton = { joints: keys.map((key, i) => ({ key, label: label(i) })), auto, guessed }
  const humanoid = new VRMHumanoid(human as VRMHumanBones)
  // As VRMHumanoidLoaderPlugin does: the normalized bones move with the scene.
  scene.add(humanoid.normalizedHumanBonesRoot)
  const meshes: THREE.Mesh[] = []
  scene.traverse((o) => void ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).morphTargetDictionary && meshes.push(o as THREE.Mesh)))
  const expressionManager = new VRMExpressionManager()
  for (const [name, binds] of groupMorphs(meshes.map((m) => m.morphTargetDictionary))) {
    const e = new VRMExpression(name)
    for (const { mesh, index } of binds) e.addBind(new VRMExpressionMorphTargetBind({ primitives: [meshes[mesh]], index, weight: 1 }))
    expressionManager.registerExpression(e)
  }
  const vrm = new VRM({ scene, humanoid, expressionManager, meta: { metaVersion: '1', name: '', authors: [], licenseUrl: '' } })
  return { vrm, missing: ESSENTIAL_BONES.filter((b) => pick[b] === undefined), skeleton }
}

/**
 * Starts WebGL and parses the model from `bytes` (only fetched once WebGL works). Throws a View3dError when WebGL is
 * unavailable, runs in software (several CPU cores for one figure) or the model cannot be read; nothing is left
 * allocated then.
 */
export async function loadVrm(bytes: () => Promise<ArrayBuffer>, bones: Partial<Record<HumanBone, string>> = {}): Promise<Vrm3d> {
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true, failIfMajorPerformanceCaveat: true })
  } catch (e) {
    throw new View3dError('webgl', e instanceof Error ? e.message : undefined)
  }
  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
  if (isSoftwareRenderer(name)) {
    release(renderer)
    throw new View3dError('software', name)
  }
  let scene: THREE.Scene | undefined
  try {
    const loader = new GLTFLoader()
    loader.register((parser) => {
      // Decode textures through <img> (img-src allows blob:): the default ImageBitmapLoader uses fetch(blob:), which the CSP blocks.
      parser.textureLoader = new THREE.TextureLoader()
      return new VRMLoaderPlugin(parser)
    })
    const gltf = await loader.parseAsync(await bytes(), '')
    // No VRM data: a plain glTF model (the import has checked it has a skeleton).
    const glb = gltf.userData.vrm ? null : glbVrm(gltf, bones)
    const vrm = glb?.vrm ?? (gltf.userData.vrm as VRM)
    scene = new THREE.Scene()
    scene.add(vrm.scene)
    VRMUtils.removeUnnecessaryVertices(vrm.scene)
    VRMUtils.combineSkeletons(vrm.scene)
    // VRM 0.x models face -z; this turns them like 1.0 models (not yet tried with a real 0.x model).
    VRMUtils.rotateVRM0(vrm)
    const names = Object.keys(vrm.expressionManager?.expressionMap ?? {})
    // Skinned meshes keep their bind-pose bounds, so culling would cut moving arms and hair.
    const outlines = new Set<THREE.Material>()
    vrm.scene.traverse((o) => {
      o.frustumCulled = false
      const m = (o as THREE.Mesh).material
      for (const x of Array.isArray(m) ? m : m ? [m] : []) if ((x as { isOutline?: boolean }).isOutline) outlines.add(x)
    })
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    const xz = vrm.meta.metaVersion === '0' ? -1 : 1
    const armDown: [number, number] = [ARM_DOWN, ARM_DOWN]
    for (const [i, side, s] of [[0, 'left', -1], [1, 'right', 1]] as const) {
      const upper = bone(`${side}UpperArm`)
      const lower = bone(`${side}LowerArm`)
      // A plain glTF model may rest in a T-pose, an A-pose or with its arms down: measured from shoulder to elbow (or hand).
      const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3())
      const [a, b] = [raw(`${side}UpperArm`), raw(`${side}LowerArm`) ?? raw(`${side}Hand`)]
      if (glb && a && b) armDown[i] = armRestDown(b.x - a.x, b.y - a.y, s)
      if (upper) upper.rotation.z = xz * s * armDown[i]
      if (lower) lower.rotation.z = xz * s * ELBOW
    }
    const sb = vrm.springBoneManager
    if (sb) {
      // Each frame in steps of at most 1/60 s (view3d.springSteps); the rest of vrm.update keeps the whole frame time.
      const step = sb.update.bind(sb)
      sb.update = (dt: number) => {
        const n = springSteps(dt)
        for (let i = 0; i < n; i++) step(dt / n)
      }
    }
    const springs = [...(sb?.joints ?? [])].map((joint) => ({ joint, stiffness: joint.settings.stiffness, dragForce: joint.settings.dragForce }))
    const colliders = (sb?.colliders ?? []).flatMap((c) => {
      const shape = c.shape as unknown as { radius?: number }
      return typeof shape.radius === 'number' ? [{ shape: shape as { radius: number }, radius: shape.radius }] : []
    })
    vrm.update(0)
    vrm.scene.updateMatrixWorld(true)
    // Precise: the skinned vertices with the arms down, not the T-pose bounds of the geometry.
    let box = new THREE.Box3().setFromObject(vrm.scene, true)
    const height = box.max.y - box.min.y
    if (glb && height > 0 && (height < GLB_HEIGHTS[0] || height > GLB_HEIGHTS[1])) {
      // Made in centimetres or at another scale: brought to human size (a plain glTF model has no spring bones to upset).
      vrm.scene.scale.setScalar(GLB_HEIGHT / height)
      vrm.scene.updateMatrixWorld(true)
      box = new THREE.Box3().setFromObject(vrm.scene, true)
    }
    const headY = bone('head')?.getWorldPosition(new THREE.Vector3()).y ?? box.max.y - 0.1
    if (glb) {
      // PBR materials reflect their surroundings; without any, metals turn black. A generated room, no HDR file.
      const pmrem = new THREE.PMREMGenerator(renderer)
      const room = new RoomEnvironment()
      scene.environment = pmrem.fromScene(room, 0.04).texture
      scene.environmentIntensity = ENV_INTENSITY
      room.dispose()
      pmrem.dispose()
    }

    // Three-point light (key from the front right, fill from the left, rim from behind), set by setLook (look3d.lighting).
    const lights = { ambient: new THREE.AmbientLight(), key: new THREE.DirectionalLight(), fill: new THREE.DirectionalLight(), rim: new THREE.DirectionalLight() }
    scene.add(...Object.values(lights))
    const shadow = blobShadow(Math.max(0.5, box.max.x - box.min.x))
    scene.add(shadow)
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 50)
    renderer.setClearColor(0x000000, 0)
    return { renderer, scene, camera, vrm, box, headY, xz, armDown, missingBones: glb?.missing ?? [], skeleton: glb?.skeleton ?? null, names, springs, colliders, lights, shadow, outlines: [...outlines] }
  } catch (e) {
    release(renderer, scene)
    throw new View3dError('load', e instanceof Error ? e.message : String(e))
  }
}

/** Contact shadow: a radial gradient on a plane under the feet; no shadow maps, and it fades out on a transparent window. */
function blobShadow(width: number) {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(0,0,0,0.45)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width * 0.65),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
  )
  m.rotation.x = -Math.PI / 2
  m.position.y = 0.002
  return m
}

export class VrmPuppet implements Puppet {
  private v: Vrm3d
  private host: HTMLElement
  private docked: boolean
  private ro: ResizeObserver
  private budget = new FrameBudget(MAX_FPS)
  private lastMs = -1
  private shift = new BodyShift()
  private p3 = blankPose3d()
  private speech = { level: 0, hold: 0 }
  /** What the eyes follow: the camera, raised while thinking. */
  private look = new THREE.Object3D()
  private settings = defaultLook3d()
  /** The expression that drives each target, the mood splits made for it, and every expression that is driven. */
  private map = {} as Record<Target, string | null>
  private splits: Split[] = []
  private driven = new Set<string>()
  private weights = new Map<string, number>()

  /** Shows a model from `loadVrm` in `host` (replacing what is there) with the character's `look`; `destroy` frees it. */
  constructor(host: HTMLElement, v: Vrm3d, docked: boolean, name: string, look: Look3d = defaultLook3d()) {
    this.host = host
    this.v = v
    this.docked = docked
    this.setLook(look)
    const c = v.renderer.domElement
    c.setAttribute('role', 'img')
    c.setAttribute('aria-label', name)
    c.style.cssText = 'width:100%;height:100%;display:block'
    host.replaceChildren(c)
    this.ro = new ResizeObserver(() => this.resize())
    this.ro.observe(host)
    this.resize()
    if (v.vrm.lookAt) v.vrm.lookAt.target = this.look
  }

  private resize() {
    const { renderer, camera, box, headY } = this.v
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    renderer.setPixelRatio(pixelRatio(devicePixelRatio, this.docked))
    renderer.setSize(w, h, false)
    const { framing, zoom, pan } = this.settings
    const c = adjustCamera(frameCamera(framingFull(framing, w, h), box.min.y, box.max.y, box.max.x - box.min.x, headY, w / h), zoom, pan)
    camera.aspect = w / h
    camera.position.set(0, c.y, c.dist)
    camera.lookAt(0, c.y, 0)
    camera.updateProjectionMatrix()
    // Setting the size clears the canvas; paint again now, or the window flickers while it is resized (as in rigPuppet.ts).
    renderer.render(this.v.scene, camera)
  }

  frame(pose: Pose, t: number) {
    const now = performance.now()
    if (!this.budget.due(now)) return
    // Paused (hidden, minimised) frames are not called at all; a long gap must not throw the spring bones.
    const dt = this.lastMs < 0 ? 0 : Math.min(0.1, (now - this.lastMs) / 1000)
    this.lastMs = now
    // Moving the window to a screen with another scale changes devicePixelRatio without a resize.
    if (this.v.renderer.getPixelRatio() !== pixelRatio(devicePixelRatio, this.docked)) this.resize()
    const { vrm, camera, box, xz } = this.v
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    const p = pose3d(pose, this.p3, speechEnvelope(this.speech, pose.mouth, dt))
    const em = vrm.expressionManager
    // Each target into the expression chosen for it; two targets on one expression add up (at most 1).
    const w = this.weights
    w.clear()
    const add = (n: string | null, v: number) => n && w.set(n, (w.get(n) ?? 0) + v)
    for (const n of MOUTH_PRESETS) add(this.map[n], p[n])
    add(this.map.blink, p.blink)
    for (const n of Object.values(MOOD_PRESETS)) {
      add(this.map[n], p[n])
      // The mouth part of a split mood (a mood whose mouth morphs could not be told apart has none).
      const m = this.map[n]
      if (m && this.driven.has(m + MOUTH_PART)) add(m + MOUTH_PART, p[`${n}${MOUTH_PART}`])
    }
    // Eyes up: through vrm.lookAt (bones or the model's lookUp expression), else the expression chosen for lookUp.
    this.look.position.copy(camera.position)
    this.look.position.y += camera.position.z * Math.tan(THREE.MathUtils.degToRad(p.lookUp))
    add(this.map.lookUp, p.lookUp / THINK_LOOK_UP)
    if (em) for (const n of this.driven) em.setValue(n, Math.min(1, w.get(n) ?? 0))
    const head = bone('head')
    if (head) head.rotation.set(xz * p.headPitch, p.headYaw, xz * p.headRoll)
    this.arm(-1, bone('leftUpperArm'), bone('leftLowerArm'), p.armInL, p.armFwdL, p.elbowL)
    this.arm(1, bone('rightUpperArm'), bone('rightLowerArm'), p.armInR, p.armFwdR, p.elbowR)
    // Breathing at 0.25 Hz; `t` is 0 with reduced motion, which holds the figure still.
    const breath = t ? Math.sin((t / 1000) * Math.PI * 0.5) : 0
    const spine = bone('spine')
    if (spine) {
      spine.rotation.x = xz * 0.02 * breath
      spine.rotation.z = xz * THREE.MathUtils.degToRad(pose.sway * 1.25)
    }
    const chest = bone('upperChest') ?? bone('chest')
    if (chest) chest.rotation.x = xz * 0.015 * breath
    // shortcut: legs and knees (legL/R, kneeL/R) are not used: without foot IK turning them slides the feet; add a two-bone IK if the weight shift is wanted.
    const [dx, dy] = this.shift.step(dt)
    holdCenterChains(vrm.springBoneManager?.joints ?? [], dx, dy)
    // `lift` is a share of the figure's height, positive down (rigRender.ts).
    vrm.scene.position.set(this.shift.x, this.shift.y - pose.lift * (box.max.y - box.min.y), 0)
    vrm.update(dt)
    this.v.renderer.render(this.v.scene, this.v.camera)
  }

  /** One arm (`s` -1 left, 1 right); Euler XYZ turns about z first: down (further: towards the body), then forward about x. */
  private arm(s: -1 | 1, upper: THREE.Object3D | null, lower: THREE.Object3D | null, inward: number, fwd: number, elbow: number) {
    const { xz, armDown } = this.v
    upper?.rotation.set(-xz * fwd, 0, xz * s * (armDown[s < 0 ? 0 : 1] + inward))
    lower?.rotation.set(0, s * elbow, xz * s * ELBOW)
  }

  nudge(sx: number, sy: number) {
    this.shift.push(sx, sy)
  }

  /**
   * The character's look3d: expression choices (mood splits are redone for the chosen expressions), light, outline,
   * shadow, camera and collider size. Applied live; colliders always from the model's own radii.
   */
  setLook(look: Look3d) {
    const v = this.v
    this.settings = look
    const em = v.vrm.expressionManager
    if (em) {
      for (const s of this.splits) unsplit(em, s)
      // Expressions that were driven and no longer are must not keep their last weight.
      for (const n of this.driven) em.setValue(n, 0)
      this.map = resolveMap(look.map, v.names)
      // With lookAt the eyes turn by it (bones, or the model's own lookUp expression, which three-vrm drives itself).
      if (v.vrm.lookAt) this.map.lookUp = null
      const moods = new Set(Object.values(MOOD_PRESETS).map((n) => this.map[n]).filter((n) => n !== null))
      this.splits = [...moods].flatMap((n) => splitMood(em, n) ?? [])
      this.driven = new Set(Object.values(this.map).filter((n) => n !== null))
      for (const s of this.splits) if (s.mouth) this.driven.add(s.mouth.expressionName)
    }
    const l = lighting(look)
    for (const k of ['key', 'fill', 'rim'] as const) {
      v.lights[k].color.setHex(l[k].color)
      v.lights[k].intensity = l[k].intensity
      v.lights[k].position.set(...l[k].position)
    }
    v.lights.ambient.color.setHex(l.ambient.color)
    v.lights.ambient.intensity = l.ambient.intensity
    for (const m of v.outlines) m.visible = look.outline
    v.shadow.visible = look.shadow && look.shadowStrength > 0
    v.shadow.material.opacity = look.shadowStrength / 100
    for (const c of v.colliders) c.shape.radius = colliderRadius(c.radius, look.colliderRadius)
    if (this.ro) this.resize()
  }

  /** The model's expression names (for the editor's choices) and whether it turns its eyes with lookAt. */
  get expressions() {
    return { names: this.v.names, lookAt: !!this.v.vrm.lookAt }
  }

  /** For the editor: outlines exist (MToon) and spring bones; a plain glTF model's skeleton and missing essential bones. */
  get traits() {
    return { outline: this.v.outlines.length > 0, springs: this.v.springs.length > 0, missingBones: this.v.missingBones, skeleton: this.v.skeleton }
  }

  /** The global spring sliders (percent, 100 = the model's own); applied live, always from the model's values. */
  springs(stiffness: number, damping: number) {
    for (const s of this.v.springs) Object.assign(s.joint.settings, scaleSpring(s.stiffness, s.dragForce, stiffness, damping))
  }

  destroy() {
    this.ro.disconnect()
    release(this.v.renderer, this.v.scene)
  }
}
