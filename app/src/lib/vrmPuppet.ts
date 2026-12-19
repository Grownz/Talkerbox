// Renderer for a 3D (VRM) character in the avatar window and the docked view: three.js + three-vrm on a transparent
// WebGL canvas. PuppetView imports this module dynamically, so both libraries are a separate chunk that is loaded only
// when a 3D character is shown. MToon materials with their outlines, three fixed lights, a soft blob shadow under the
// feet, spring bones (hair, clothes) and procedural animation from the Pose (pose3d.ts): lip-sync, moods, blinking,
// thinking, arm gestures, sway and the bob, plus breathing and eyes on the camera.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMExpression, VRMExpressionMorphTargetBind, VRMLoaderPlugin, VRMUtils, type VRM, type VRMExpressionManager, type VRMSpringBoneJoint } from '@pixiv/three-vrm'
import type { Puppet } from './demoPuppet'
import type { Pose } from './rigRender'
import { MOOD_PRESETS, MOUTH_PART, MOUTH_PRESETS, THINK_LOOK_UP, blankPose3d, pose3d, speechEnvelope, splitMorph } from './pose3d.ts'
import { BodyShift, FOV, FrameBudget, MAX_FPS, View3dError, frameCamera, fullBody, isSoftwareRenderer, pixelRatio, scaleSpring, springSteps } from './view3d.ts'

/** Upper arms down from the T-pose the models are made in, radians (about 70 degrees); elbows slightly bent. */
const ARM_DOWN = 1.22
const ELBOW = 0.15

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
  /** Mood expressions split into an eye and a mouth part (splitMoods); the others duck as a whole while speaking. */
  moodSplits: number
  /** Spring-bone joints with the model's own stiffness and drag, which the global sliders scale; empty: a stiff model. */
  springs: { joint: VRMSpringBoneJoint; stiffness: number; dragForce: number }[]
}

/**
 * Moves the mouth morphs of each mood expression (pose3d.splitMorph) into a hidden expression `<mood>__mouth`, so
 * speech can hold back the mood's smile or open mouth while its eyes and brows stay. Material and texture binds stay
 * with the mood. Returns how many moods were split; a mood without recognisable mouth morphs is left as it is.
 */
function splitMoods(em: VRMExpressionManager): number {
  let count = 0
  for (const n of Object.values(MOOD_PRESETS)) {
    const e = em.getExpression(n)
    if (!e) continue
    const mouth = new VRMExpression(n + MOUTH_PART)
    for (const b of [...e.binds]) {
      if (!(b instanceof VRMExpressionMorphTargetBind)) continue
      const dict = b.primitives[0]?.morphTargetDictionary
      const name = dict && Object.keys(dict).find((k) => dict[k] === b.index)
      if (!name) continue
      const parts = splitMorph(name, (m) => m in dict)
      if (!parts.mouth.length) continue
      const bind = (m: string) => new VRMExpressionMorphTargetBind({ primitives: b.primitives, index: dict[m], weight: b.weight })
      e.deleteBind(b)
      for (const m of parts.eye) e.addBind(bind(m))
      for (const m of parts.mouth) mouth.addBind(bind(m))
    }
    if (!mouth.binds.length) continue
    // A new expression overrides nothing and is not binary.
    em.registerExpression(mouth)
    count++
  }
  return count
}

/** Frees the GPU side of a model (geometries, materials, textures, skeletons) and the WebGL context. */
export function release(renderer: Pick<THREE.WebGLRenderer, 'dispose' | 'forceContextLoss' | 'domElement'>, scene?: THREE.Object3D) {
  if (scene) VRMUtils.deepDispose(scene)
  renderer.dispose()
  renderer.forceContextLoss()
  renderer.domElement.remove()
}

/**
 * Starts WebGL and parses the model from `bytes` (only fetched once WebGL works). Throws a View3dError when WebGL is
 * unavailable, runs in software (several CPU cores for one figure) or the model cannot be read; nothing is left
 * allocated then.
 */
export async function loadVrm(bytes: () => Promise<ArrayBuffer>): Promise<Vrm3d> {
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
    const vrm = gltf.userData.vrm as VRM | undefined
    if (!vrm) {
      VRMUtils.deepDispose(gltf.scene)
      throw new Error('no VRM data')
    }
    scene = new THREE.Scene()
    scene.add(vrm.scene)
    VRMUtils.removeUnnecessaryVertices(vrm.scene)
    VRMUtils.combineSkeletons(vrm.scene)
    // VRM 0.x models face -z; this turns them like 1.0 models (not yet tried with a real 0.x model).
    VRMUtils.rotateVRM0(vrm)
    // Skinned meshes keep their bind-pose bounds, so culling would cut moving arms and hair.
    // A mood must never switch the speech shapes off (some models set overrideMouth to block); pose3d ducks it instead.
    for (const n of Object.values(MOOD_PRESETS)) {
      const e = vrm.expressionManager?.getExpression(n)
      if (e) e.overrideMouth = 'none'
    }
    const moodSplits = vrm.expressionManager ? splitMoods(vrm.expressionManager) : 0
    vrm.scene.traverse((o) => (o.frustumCulled = false))
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    const xz = vrm.meta.metaVersion === '0' ? -1 : 1
    for (const [side, s] of [['left', -1], ['right', 1]] as const) {
      const upper = bone(`${side}UpperArm`)
      const lower = bone(`${side}LowerArm`)
      if (upper) upper.rotation.z = xz * s * ARM_DOWN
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
    vrm.update(0)
    vrm.scene.updateMatrixWorld(true)
    // Precise: the skinned vertices with the arms down, not the T-pose bounds of the geometry.
    const box = new THREE.Box3().setFromObject(vrm.scene, true)
    const headY = bone('head')?.getWorldPosition(new THREE.Vector3()).y ?? box.max.y - 0.1

    scene.add(new THREE.AmbientLight(0xffffff, 0.5))
    // Fixed three-point light: key from the front right, fill from the left, rim from behind.
    for (const [x, y, z, i] of [[1, 1.5, 2, 1.6], [-1.5, 0.5, 1, 0.5], [0, 1, -2, 0.6]]) {
      const l = new THREE.DirectionalLight(0xffffff, i)
      l.position.set(x, y, z)
      scene.add(l)
    }
    scene.add(blobShadow(Math.max(0.5, box.max.x - box.min.x)))
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 50)
    renderer.setClearColor(0x000000, 0)
    return { renderer, scene, camera, vrm, box, headY, xz, moodSplits, springs }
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

  /** Shows a model from `loadVrm` in `host` (replacing what is there); `destroy` frees it. */
  constructor(host: HTMLElement, v: Vrm3d, docked: boolean, name: string) {
    this.host = host
    this.v = v
    this.docked = docked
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
    const c = frameCamera(fullBody(w, h), box.min.y, box.max.y, box.max.x - box.min.x, headY, w / h)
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
    // Presets the model lacks (and mood mouth parts of unsplit moods) are skipped by setValue.
    if (em) {
      for (const n of MOUTH_PRESETS) em.setValue(n, p[n])
      em.setValue('blink', p.blink)
      for (const n of Object.values(MOOD_PRESETS)) {
        em.setValue(n, p[n])
        em.setValue(n + MOUTH_PART, p[`${n}${MOUTH_PART}`])
      }
    }
    // Eyes up: through vrm.lookAt (bones or the model's lookUp expression, whichever it uses), else the lookUp preset.
    this.look.position.copy(camera.position)
    this.look.position.y += camera.position.z * Math.tan(THREE.MathUtils.degToRad(p.lookUp))
    if (!vrm.lookAt) em?.setValue('lookUp', p.lookUp / THINK_LOOK_UP)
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
  private arm(s: number, upper: THREE.Object3D | null, lower: THREE.Object3D | null, inward: number, fwd: number, elbow: number) {
    const { xz } = this.v
    upper?.rotation.set(-xz * fwd, 0, xz * s * (ARM_DOWN + inward))
    lower?.rotation.set(0, s * elbow, xz * s * ELBOW)
  }

  nudge(sx: number, sy: number) {
    this.shift.push(sx, sy)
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
