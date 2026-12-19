// Renderer for a 3D (VRM) character in the avatar window and the docked view: three.js + three-vrm on a transparent
// WebGL canvas. PuppetView imports this module dynamically, so both libraries are a separate chunk that is loaded only
// when a 3D character is shown. MToon materials with their outlines, three fixed lights, a soft blob shadow under the
// feet, spring bones (hair, clothes) and a little procedural life: breathing, blinking, sway, eyes on the camera.
import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { VRMLoaderPlugin, VRMUtils, type VRM } from '@pixiv/three-vrm'
import type { Puppet } from './demoPuppet'
import type { Pose } from './rigRender'
import { FOV, FrameBudget, MAX_FPS, View3dError, frameCamera, fullBody, isSoftwareRenderer, pixelRatio } from './view3d.ts'

/** Upper arms down from the T-pose the models are made in, radians (about 70 degrees); elbows slightly bent. */
const ARM_DOWN = 1.22
const ELBOW = 0.15
/** Root shift (metres) per unit of window-drag push (moveImpulse.ts): the body moves, hair and clothes lag behind. */
const NUDGE = 0.015
const MAX_SHIFT = 0.1
/** Time constant (s) in which the shifted body returns to its place. */
const SHIFT_TAU = 0.12

/** A loaded model with its scene, ready to be shown by a VrmPuppet; nothing is in the DOM yet. */
export interface Vrm3d {
  renderer: THREE.WebGLRenderer
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  vrm: VRM
  /** Rest-pose bounds (arms down) and head height, metres: the camera framing. */
  box: THREE.Box3
  headY: number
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
    vrm.scene.traverse((o) => (o.frustumCulled = false))
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    for (const [side, s] of [['left', -1], ['right', 1]] as const) {
      const upper = bone(`${side}UpperArm`)
      const lower = bone(`${side}LowerArm`)
      if (upper) upper.rotation.z = s * ARM_DOWN
      if (lower) lower.rotation.z = s * ELBOW
    }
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
    if (vrm.lookAt) vrm.lookAt.target = camera
    renderer.setClearColor(0x000000, 0)
    return { renderer, scene, camera, vrm, box, headY }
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
  private shift = new THREE.Vector3()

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
    const { vrm } = this.v
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    // shortcut: of the pose only blink and sway are used; mouth, emotions, gestures and "thinking" come with the Pose binding (roadmap Phase 3).
    vrm.expressionManager?.setValue('blink', pose.blink)
    // Breathing at 0.25 Hz; `t` is 0 with reduced motion, which holds the figure still.
    const breath = t ? Math.sin((t / 1000) * Math.PI * 0.5) : 0
    const spine = bone('spine')
    if (spine) {
      spine.rotation.x = 0.02 * breath
      spine.rotation.z = THREE.MathUtils.degToRad(pose.sway * 1.25)
    }
    const chest = bone('upperChest') ?? bone('chest')
    if (chest) chest.rotation.x = 0.015 * breath
    this.shift.multiplyScalar(Math.exp(-dt / SHIFT_TAU))
    vrm.scene.position.copy(this.shift)
    vrm.update(dt)
    this.v.renderer.render(this.v.scene, this.v.camera)
  }

  // shortcut: spring chains with a `center` node move with the root and do not swing; push them through
  // joint.settings.gravityDir/gravityPower if such models look stiff when the window is dragged (roadmap Phase 4).
  nudge(sx: number, sy: number) {
    // The push is where the soft parts should go (x right, y down); the body moves the other way.
    this.shift.x -= sx * NUDGE
    this.shift.y += sy * NUDGE
    this.shift.clampLength(0, MAX_SHIFT)
  }

  destroy() {
    this.ro.disconnect()
    release(this.v.renderer, this.v.scene)
  }
}
