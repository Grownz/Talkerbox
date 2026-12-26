// Renderer for a 3D (VRM or plain rigged glTF) character in the avatar window and the docked view: three.js + three-vrm
// on a transparent WebGL canvas. A plain glTF model is wrapped in a three-vrm VRM (glbVrm): a humanoid guessed from its
// bone names and an expression per morph target, so the animation below drives both alike. PuppetView and the model editor import this module dynamically, so both libraries are a separate chunk
// that is loaded only when a 3D character is shown. MToon materials with their outlines, three lights, a soft blob
// shadow under the feet, spring bones (hair, clothes) and procedural animation from the Pose (pose3d.ts): lip-sync,
// moods, blinking, thinking, arm gestures, sway and the bob with the feet planted (legIk.ts), plus breathing and eyes on the camera. The character's
// look3d (look3d.ts: expression choices, light, outline, shadow, camera, collider size) is applied by `setLook`; its
// face landmarks become generated expressions at load (addFaceMorphs, face3d.ts), and swing zones and named bone chains
// of models without spring data become spring bones (addZones, nameChains, addSprings; swing3d.ts), bust zones soft
// bodies (softZones.ts). Loose clothes (look3d `cloth`) are simulated by cloth3d.ts, a chunk of its own.
import * as THREE from 'three'
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js'
import {
  VRM,
  VRMExpression,
  VRMExpressionManager,
  VRMExpressionMorphTargetBind,
  VRMHumanoid,
  VRMLoaderPlugin,
  VRMSpringBoneCollider,
  VRMSpringBoneColliderShapeCapsule,
  VRMSpringBoneJoint,
  VRMSpringBoneLimitCone,
  VRMSpringBoneManager,
  VRMUtils,
  type VRMHumanBones,
} from '@pixiv/three-vrm'
import { ESSENTIAL_BONES, groupMorphs, resolveHumanoid, type HumanBone } from './humanoidMap.ts'
import { jointKeys, shapeHumanoid } from './humanoidShape.ts'
import type { Puppet } from './demoPuppet'
import { envLight } from './envLight.ts'
import { GRAPHICS_OFF, needsPost, renderRatio, type Graphics } from './graphics3d.ts'
import { Post, TONE_MAPPING, patch } from './post3d.ts'
import { Toon } from './toon3d.ts'
import { setPcss } from './pcss3d.ts'
import { SkinHair, lookUp } from './skinHair3d.ts'
import { REST, type Pose } from './rigRender.ts'
import { faceDeltas, faceFrame, lidLines, lipPos, mouthInterior, solve3, surface, toPlane, type Extra } from './face3d.ts'
import {
  FACE_PREFIX,
  FACE_TARGETS,
  MAX_PART_CHARS,
  THUMB_SIZE,
  adjustCamera,
  colliderRadius,
  defaultLook3d,
  faceReady,
  fitSide,
  framingFull,
  lighting,
  resolveMap,
  shadowLevel,
  shownParts,
  thumbLook,
  validName,
  type ClothLook,
  type Face,
  type Look3d,
  type Part,
  type Springs,
  type SwingKind,
  type SwingZone,
  type Target,
  type Vec3,
} from './look3d.ts'
import { ARM_DOWN, MOOD_MOUTH_DUCK, MOOD_PRESETS, MOUTH_PART, MOUTH_PRESETS, THINK_LOOK_UP, armRestDown, blankPose3d, pose3d, speechEnvelope, splitMorph } from './pose3d.ts'
import { BodyShift, FOV, FrameBudget, MAX_FPS, SHADOW_MAP, View3dError, addReach, centreOffset, dockedShadowMap, frameCamera, shadowFrustum, isBareMetal, isSoftwareRenderer, scaleSpring, springSteps, type Reach } from './view3d.ts'
import { SWING, chainKind, chainWeights, findChains, mixWeights, springOf, surfaceGraph, zoneShape, type ChainKind, type Surface } from './swing3d.ts'
import { MAX_DT, SoftZones, layerOf, softJoints, softScale, softWeights } from './softZones.ts'
import { canStand, legLength, stand, type Leg } from './legIk.ts'
import { CHANNELS, FacePlayer, type FaceFrame } from './faceClips.ts'
import { faceBinding, morphValue, type MorphMix } from './faceRigs.ts'
import { GesturePlayer } from './gesturePlayer.ts'
import { EmotionGestures } from './gestureRecipes.ts'
import { armPose } from './armPose.ts'
import { joinDeformRig } from './deformRig.ts'
import { addHairColliders } from './hairColliders.ts'
import { clearArms, measureBody, type Body } from './armClear.ts'
import clips from './gestureClips.json' with { type: 'json' }
import { sinkSkin } from './skinUnder.ts'
import { MAX_SMOOTH_TRIANGLES, creasedNormals } from './smoothNormals.ts'
import type { ClothView } from './cloth3d.ts'

/** Elbows slightly bent, radians. */
const ELBOW = 0.15
/** Strength of the generated room light (image-based light) that plain glTF (PBR) materials need, metals above all. */
const ENV_INTENSITY = 0.5
/** A plain glTF model outside this height (metres) is scaled to GLB_HEIGHT: the bust framing works in metres. */
const GLB_HEIGHTS = [0.5, 3]
const GLB_HEIGHT = 1.6
/** Cloth is fitted once its settings have rested this long, ms: a slider in the editor changes them many times. */
const CLOTH_REST = 300
/** Roughness of a material whose own values are unknown (view3d.isBareMetal). */
const PLAIN_ROUGHNESS = 0.7

/** three-vrm keeps a joint's Verlet tail positions in its `center` space (private fields of the pinned 3.6.1). */
type Tails = { _currentTail: THREE.Vector3; _prevTail: THREE.Vector3 }
const linear = new THREE.Matrix3()
const UP = new THREE.Vector3(0, 1, 0)
const toCenter = new THREE.Vector3()

/**
 * The body moved by (dx, dy, 0) world metres. Chains without a `center` simulate in world space, so their tails stay
 * behind and swing. Chains with one keep their tails relative to it and would move along without swinging: their
 * tails are moved back by the same distance (in center space), so they swing exactly like the others. `world`: the
 * chains without a center too, for a push the body did not follow (planted feet).
 */
export function holdCenterChains(joints: Iterable<VRMSpringBoneJoint>, dx: number, dy: number, world = false) {
  if (!dx && !dy) return
  for (const j of joints) {
    if (!j.center && !world) continue
    toCenter.set(-dx, -dy, 0)
    if (j.center) toCenter.applyMatrix3(linear.setFromMatrix4(j.center.matrixWorld).invert())
    const t = j as unknown as Tails
    t._currentTail.add(toCenter)
    t._prevTail.add(toCenter)
  }
}

/** A loaded model with its scene, ready to be shown by a VrmPuppet; nothing is in the DOM yet. */
export interface Vrm3d {
  renderer: THREE.WebGLRenderer
  /** Whether the canvas was made with antialiasing (it cannot be changed later). */
  antialias: boolean
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  vrm: VRM
  /** The model's meshes that can be switched on and off (look3d `hidden`), with their own `box` and `reach`. */
  parts: MeshPart[]
  /** The generated mouth interior and lid lines (addFaceMorphs), shown while the skin they belong to is. */
  faceExtras: THREE.Mesh[]
  /** Where the model's scene stands (x, z), so that a figure made away from the origin is in front of the camera. */
  offset: { x: number; z: number }
  /** Rest-pose bounds (arms down) of the shown parts and head height, metres: the camera framing. */
  box: THREE.Box3
  headY: number
  /** How high and low the figure reaches as the camera sees it (view3d.addReach): the whole-figure framing. */
  reach: Reach
  /** Plain glTF: the model's own geometries, whose normals look3d `smooth` recomputes; empty for VRM (authored normals). */
  smoothable: THREE.BufferGeometry[]
  /** -1 for VRM 0.x: its normalized bones face -z, so rotations about x and z turn the other way (three-vrm docs). */
  xz: number
  /** Left and right upper arm turn from the rest pose to hang (ARM_DOWN for VRM's T-pose; measured for plain glTF). */
  armDown: [number, number]
  /** The legs that keep the feet planted; null: incomplete legs, or a mesh that does not follow them (legRig). */
  legs: LegRig | null
  body: Body | null
  /** Plain glTF: essential humanoid bones not found (they do not move); empty for VRM. */
  missingBones: HumanBone[]
  /** Plain glTF: the joints and how the bones were found (for the editor's Bones section); null for VRM. */
  skeleton: Skeleton | null
  /** The model's expression names at load (presets and custom ones), for the expression choices. */
  names: string[]
  /** Swinging parts of a model without spring data: chains found by name, and what the editor places zones with. */
  swing: { found: SwingChain[]; anchors: Anchors; rest: (() => RestSkin) | null }
  /** Spring-bone joints with the model's own (or the kind's, swing3d.SWING) stiffness and drag, which the global sliders scale; empty: a stiff model. */
  springs: { joint: VRMSpringBoneJoint; stiffness: number; dragForce: number }[]
  /** The user's bust zones. */
  soft: SoftZones
  /** Sphere and capsule colliders with their own radius, which the collider slider scales. */
  colliders: { shape: { radius: number }; radius: number }[]
  lights: { ambient: THREE.AmbientLight; key: THREE.DirectionalLight; fill: THREE.DirectionalLight; rim: THREE.DirectionalLight }
  shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>
  /** The figure's own shadow on the floor (graphics3d `groundShadow`), shown instead of `shadow`. */
  floor: ReturnType<typeof floorShadow>
  /** Plain glTF: the generated surroundings (envLight.ts) behind `scene.environment`; null for VRM. */
  env: THREE.WebGLRenderTarget | null
  /** MToon outline materials (three-vrm draws the outline as a second material of each mesh). */
  outlines: THREE.Material[]
}

/**
 * MMD draws every material in the model's order and writes depth, also for blended ones. three.js sorts blended meshes by
 * their centres and GLTFLoader gives them no depth, so the body would be drawn over the clothes. Fully transparent pixels
 * are discarded, so they hide nothing. `root`: the loaded glTF scene, whose meshes are in material order (pmx.rs).
 */
export function mmdDrawOrder(root: THREE.Object3D) {
  let order = 0
  root.traverse((o) => {
    const { isMesh, material } = o as THREE.Mesh
    if (!isMesh) return
    o.renderOrder = ++order
    for (const m of [material].flat()) if (m.transparent) Object.assign(m, { depthWrite: true, alphaTest: 1 / 255 })
  })
}

/** The normalized bones moved to keep the feet planted, in the space of their rig. */
export interface LegRig {
  hips: THREE.Object3D
  /** Rest position of the hips. */
  rest: THREE.Vector3
  legs: (Leg & Record<'upper' | 'lower' | 'foot', THREE.Object3D>)[]
  /** Spring joints simulated relative to a node that moves with the hips, and all others. */
  carried: VRMSpringBoneJoint[]
  others: VRMSpringBoneJoint[]
}

const SIDES = ['left', 'right'] as const
const under = (o: THREE.Object3D | null, top: THREE.Object3D): boolean => o !== null && (o === top || under(o.parent, top))

/**
 * Second leg chains join the humanoid one: MMD models carry the leg skin on `左足D`, `左ひざD` and `左足首D`, which stand
 * exactly at the leg bones, beside them in the hierarchy, and copy their turns by a rule the import does not keep. Every
 * joint outside a leg that stands at one of its bones becomes a child of that bone, where it is.
 */
function followLegs(joints: readonly THREE.Object3D[], leg: readonly (THREE.Object3D | undefined)[]) {
  const [upper, lower, foot] = leg
  if (!upper || !lower || !foot) return
  const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3())
  const near = 0.01 * at(upper).distanceTo(at(foot))
  const outside = joints.filter((o) => !under(o, upper) && !under(upper, o))
  for (const b of [upper, lower, foot]) {
    const p = at(b)
    for (const o of outside) if (at(o).distanceTo(p) < near) b.attach(o)
  }
}

/** Least share of the skin around a knee and an ankle (if it has vertices there) that must hang on the leg bones for the feet to be planted. */
const LEG_SKIN = 0.3
/** Vertices looked at per mesh for it. */
const SKIN_SAMPLES = 20_000

/**
 * The legs for legIk.ts, or null when the figure keeps standing as it is and moves as a whole: a leg bone is missing,
 * the bones are not one hierarchy (hips above both legs and the head), the figure does not stand on them (canStand), or
 * the skin hangs on other joints (none on the leg bones, or most around a knee or an ankle) and would stay behind. Called in the rest pose, matrices current.
 */
export function legRig(vrm: Pick<VRM, 'humanoid' | 'scene' | 'springBoneManager'>): LegRig | null {
  const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)
  const node = (n: HumanBone) => vrm.humanoid.getNormalizedBoneNode(n)
  const [hips, rawHips, body] = [node('hips'), raw('hips'), raw('head') ?? raw('spine')]
  if (!hips || !rawHips || !under(body, rawHips)) return null
  const legs: LegRig['legs'] = []
  const zones: { at: THREE.Vector3; r: number; top: THREE.Object3D; any: boolean; on: number; all: number }[] = []
  for (const s of SIDES) {
    const [upper, lower, foot] = [node(`${s}UpperLeg`), node(`${s}LowerLeg`), node(`${s}Foot`)]
    const [u, l, f] = [raw(`${s}UpperLeg`), raw(`${s}LowerLeg`), raw(`${s}Foot`)]
    if (!upper || !lower || !foot || !u || !l || !f || !under(f, l) || !under(l, u) || !under(u, rawHips)) return null
    legs.push({ hip: upper.position.clone(), thigh: lower.position.clone(), shin: foot.position.clone(), upper, lower, foot })
    const [knee, ankle] = [l, f].map((o) => o.getWorldPosition(new THREE.Vector3()))
    const r = 0.25 * knee.distanceTo(ankle)
    zones.push({ at: knee, r, top: u, any: false, on: 0, all: 0 }, { at: ankle, r, top: l, any: false, on: 0, all: 0 })
  }
  if (!canStand(legs)) return null
  const p = new THREE.Vector3()
  vrm.scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh
    if (!m.isSkinnedMesh) return
    const { position, skinIndex, skinWeight } = m.geometry.attributes
    const on = zones.map((z) => m.skeleton.bones.map((b) => under(b, z.top)))
    for (let i = 0, step = Math.max(1, Math.floor(position.count / SKIN_SAMPLES)); i < position.count; i += step) {
      m.getVertexPosition(i, p).applyMatrix4(m.matrixWorld)
      zones.forEach((z, k) => {
        const near = p.distanceTo(z.at) <= z.r
        for (let c = 0; c < 4; c++) {
          const w = skinWeight.getComponent(i, c) * step
          const own = w > 0 && on[k][skinIndex.getComponent(i, c)]
          z.any ||= own
          if (!near) continue
          z.all += w
          if (own) z.on += w
        }
      })
    }
  })
  if (!zones.every((z) => z.any && z.on >= LEG_SKIN * z.all)) return null
  const joints = [...(vrm.springBoneManager?.joints ?? [])]
  const carried = (j: VRMSpringBoneJoint) => under(j.center, rawHips)
  return { hips, rest: hips.position.clone(), legs, carried: joints.filter(carried), others: joints.filter((j) => !carried(j)) }
}

/**
 * The hips moved by (`x`, `y`) world metres, leant by `lean` and rolled by `roll` radians (Pose3d) over planted feet
 * (legIk.stand), of which (`sx`, `sy`) is the window-drag shift; returns how far (world metres) that shift got.
 */
export function standOn(r: LegRig, scale: number, xz: number, y: number, lean: number, roll: number, sx: number, sy: number): [number, number] {
  const fwd = xz < 0 ? -1 : 1
  const x = Math.sin(lean) * Math.min(...r.legs.map(legLength))
  const at = (dx: number, dy: number) => stand(r.legs, fwd * (x + dx / scale), (y + dy) / scale, fwd * roll, fwd)
  const s = at(sx, sy)
  r.hips.position.set(r.rest.x + s.x, r.rest.y + s.y, r.rest.z)
  r.hips.rotation.set(0, 0, fwd * roll)
  r.legs.forEach((l, i) => {
    l.upper.quaternion.copy(s.legs[i].upper)
    l.lower.quaternion.copy(s.legs[i].lower)
    l.foot.quaternion.copy(s.legs[i].foot)
  })
  if (!sx && !sy) return [0, 0]
  const still = at(0, 0)
  return [(s.x - still.x) * fwd * scale, (s.y - still.y) * scale]
}

/** One mesh of the glTF file (one three.js mesh per material) and its bounds at rest. */
export interface MeshPart extends Part {
  meshes: THREE.Mesh[]
  box: THREE.Box3
  reach: Reach
}

/**
 * The meshes of a loaded model in file order. The key is the node's name when it is unique (look3d.hidden); `off` is
 * the mark of the Blender export on meshes that were hidden there (blend_export.py).
 */
export function meshParts(gltf: Pick<GLTF, 'scene' | 'parser'>): MeshPart[] {
  const nodes = (gltf.parser.json as { nodes?: { name?: unknown; mesh?: unknown; extras?: { tb_hidden?: unknown } | null }[] }).nodes ?? []
  const nodeOf = (o: THREE.Object3D) => gltf.parser.associations.get(o)?.nodes
  // The loader makes one mesh per material, grouped under the node; child nodes are parts of their own.
  const own = (o: THREE.Object3D): THREE.Mesh[] => [...((o as THREE.Mesh).isMesh ? [o as THREE.Mesh] : []), ...o.children.filter((c) => nodeOf(c) === undefined).flatMap(own)]
  const found: { name: string; off: boolean; meshes: THREE.Mesh[] }[] = []
  gltf.scene.traverse((o) => {
    const n = nodes[nodeOf(o) ?? -1]
    const meshes = n?.mesh === undefined ? [] : own(o)
    if (meshes.length) found.push({ name: validName(n.name, MAX_PART_CHARS) ? n.name : '', off: !!n.extras?.tb_hidden, meshes })
  })
  const keys = jointKeys(found.map((p) => p.name))
  return found.map((p, i) => ({ key: keys[i], label: p.name || `Mesh ${i + 1}`, off: p.off, meshes: p.meshes, box: new THREE.Box3(), reach: { up: -Infinity, down: -Infinity } }))
}

/**
 * Shows only the parts look3d `hidden` leaves on (undefined: the model's default) and fits `box` and `reach`, which
 * the camera and the shadow follow, to them; with everything hidden they stay those of the whole model. Hidden meshes
 * are taken out of the layer the camera, the shadow map and the ray picking use, so they cost no drawing and their
 * textures are not uploaded; child nodes are not affected (as they would be by `visible`).
 */
export function showParts(v: Pick<Vrm3d, 'parts' | 'box' | 'reach'> & Partial<Pick<Vrm3d, 'faceExtras'>>, hidden?: readonly string[]) {
  const shown = shownParts(v.parts, hidden)
  v.parts.forEach((p, i) => p.meshes.forEach((m) => (m.layers.mask = shown[i] ? 1 : 0)))
  for (const m of v.faceExtras ?? []) m.layers.mask = (m.userData.skin as THREE.Mesh[]).some((s) => s.layers.mask) ? 1 : 0
  const fit = shown.includes(true) ? v.parts.filter((_, i) => shown[i]) : v.parts
  v.box.makeEmpty()
  Object.assign(v.reach, { up: -Infinity, down: -Infinity })
  for (const p of fit) {
    v.box.union(p.box)
    v.reach.up = Math.max(v.reach.up, p.reach.up)
    v.reach.down = Math.max(v.reach.down, p.reach.down)
  }
}

/** Measures each part in the current pose: the skinned vertices, not the bounds of the bind pose. Points that are not finite (a broken exporter) are left out. */
export function measureParts(parts: MeshPart[]) {
  const at = new THREE.Vector3()
  for (const p of parts) {
    p.box.makeEmpty()
    p.reach = { up: -Infinity, down: -Infinity }
    for (const m of p.meshes)
      for (let i = 0; i < m.geometry.attributes.position.count; i++) {
        m.getVertexPosition(i, at).applyMatrix4(m.matrixWorld)
        if (!Number.isFinite(at.x + at.y + at.z)) continue
        p.box.expandByPoint(at)
        addReach(p.reach, at.y, at.z)
      }
  }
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

/** Runs `fn` with every morph target under `root` at 0 (the face at rest) and puts the weights back. */
export function withoutMorphs<T>(root: THREE.Object3D, fn: () => T): T {
  const saved: [number[], number[]][] = []
  root.traverse((o) => {
    const w = (o as THREE.Mesh).morphTargetInfluences
    if (w) saved.push([w, w.slice()])
  })
  for (const [w] of saved) w.fill(0)
  try {
    return fn()
  } finally {
    for (const [w, old] of saved) old.forEach((v, i) => (w[i] = v))
  }
}

/** The textures of a model's materials and of the `kept` ones the anime look replaced; MToon keeps its own in uniforms. */
function modelTextures(root: THREE.Object3D, kept: Iterable<THREE.Material> = []): Set<THREE.Texture> {
  const out = new Set<THREE.Texture>()
  const materials = new Set(kept)
  root.traverse((o) => [(o as THREE.Mesh).material ?? []].flat().forEach((m) => materials.add(m)))
  for (const m of materials)
    for (const v of [...Object.values(m), ...Object.values((m as THREE.ShaderMaterial).uniforms ?? {}).map((u) => u?.value)]) if ((v as THREE.Texture | null)?.isTexture) out.add(v)
  return out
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
export function glbVrm(gltf: GLTF, bones: Partial<Record<HumanBone, string>> = {}): { vrm: VRM; missing: HumanBone[]; skeleton: Skeleton; joints: [THREE.Object3D, string][] } {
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
  // A rig whose names lead to helper bones without skin (deformRig.ts).
  const deform = joinDeformRig(joints)
  if (deform) {
    for (const b of Object.keys(pick) as HumanBone[]) delete pick[b]
    Object.assign(pick, deform)
  }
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
  for (const s of SIDES) followLegs(joints.map(([o]) => o), [human[`${s}UpperLeg`]?.node, human[`${s}LowerLeg`]?.node, human[`${s}Foot`]?.node])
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
  return { vrm, missing: ESSENTIAL_BONES.filter((b) => pick[b] === undefined), skeleton, joints }
}

/** A swinging chain: each bone with the object it points to; `name` is its first bone's in the file. */
export interface SwingChain {
  kind: ChainKind
  name: string
  links: [bone: THREE.Object3D, child: THREE.Object3D][]
  /** A bust zone, moved by softZones.ts and not by spring joints: model units per metre of soft.ts. */
  soft?: number
}
/** The bone the zones of each kind hang on and the way from the model's space into the bone's, at rest; null without the bone. */
export type Anchors = Record<SwingKind, { bone: THREE.Object3D; inv: THREE.Matrix4 } | null>
/** The skin of a figure at rest, in the space of its scene (`look3d.zones`). */
export interface RestSkin {
  meshes: { mesh: THREE.SkinnedMesh; start: number; count: number }[]
  surface: Surface
  height: number
  /** Vertex numbers of the triangles. */
  tris: Uint32Array
}
/** Gap between separate shells of a model that counts as connected, in figure heights (6 mm on 1.6 m). */
const SHELL_GAP = 0.004

const skinnedMeshes = (root: THREE.Object3D) => {
  const out: THREE.SkinnedMesh[] = []
  root.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh && (o as THREE.SkinnedMesh).geometry.attributes.skinWeight && out.push(o as THREE.SkinnedMesh)))
  return out
}

/** Keeps the present pose of `root` as its rest pose; the skin is only worked out when it is first asked for. */
export function restSkin(root: THREE.Object3D): () => RestSkin {
  root.updateMatrixWorld(true)
  const toModel = root.matrixWorld.clone().invert()
  const posed = skinnedMeshes(root).map((mesh) => ({ mesh, bones: mesh.skeleton.bones.map((b, i) => toModel.clone().multiply(b.matrixWorld).multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix)) }))
  let done: RestSkin | null = null
  return () => {
    if (done) return done
    let start = 0
    const meshes = posed.map(({ mesh }) => ({ mesh, start: (start += mesh.geometry.attributes.position.count) - mesh.geometry.attributes.position.count, count: mesh.geometry.attributes.position.count }))
    const points = new Float32Array(start * 3)
    const tris: number[] = []
    let [lo, hi] = [Infinity, -Infinity]
    const [v, w, p] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()]
    meshes.forEach(({ mesh, start, count }, m) => {
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes
      for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(position, i)
        p.set(0, 0, 0)
        for (let c = 0; c < 4; c++) {
          const k = skinWeight.getComponent(i, c)
          const bone = k > 0 && posed[m].bones[skinIndex.getComponent(i, c)]
          if (bone) p.addScaledVector(w.copy(v).applyMatrix4(bone), k)
        }
        p.toArray(points, (start + i) * 3)
        if (p.y < lo) lo = p.y
        if (p.y > hi) hi = p.y
      }
      const index = mesh.geometry.index
      for (let i = 0; i + 2 < (index ? index.count : count); i += 3) for (let c = 0; c < 3; c++) tris.push(start + (index ? index.getX(i + c) : i + c))
    })
    const height = hi > lo ? hi - lo : 1
    const all = Uint32Array.from(tris)
    return (done = { meshes, tris: all, height, surface: surfaceGraph(points, all, SHELL_GAP * height) })
  }
}

/** The triangles of the meshes that are switched on (showParts): what is off is no layer. */
const shownTris = ({ meshes, tris }: RestSkin) => {
  const off = meshes.filter((m) => !m.mesh.layers.mask)
  return off.length ? tris.filter((_, i) => !off.some((m) => tris[i - (i % 3)] >= m.start && tris[i - (i % 3)] < m.start + m.count)) : tris
}

/** The bones the zones of each kind hang on, in the present (rest) pose. */
export function swingAnchors(vrm: Pick<VRM, 'humanoid' | 'scene'>): Anchors {
  const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)
  const at = (bone: THREE.Object3D | null) => bone && { bone, inv: bone.matrixWorld.clone().invert().multiply(vrm.scene.matrixWorld) }
  const head = at(raw('head'))
  return { hair: head, ear: head, tail: at(raw('hips')), bust: at(raw('upperChest') ?? raw('chest') ?? raw('spine')) }
}

/**
 * Bones and skin weights for the user's swing zones, in the rest pose: a chain of new bones below the head, hips or
 * chest per zone (swing3d.zoneShape), added to every skeleton of the model. The new bones stand exactly as their parent
 * does, so nothing moves by itself. A bust zone gets a mass and a tip bone (softZones.ts) along the figure's axes, so
 * the figure must face +z in the scene. A zone whose bone is missing or whose points are one place does nothing.
 */
export function addZones(root: THREE.Object3D, zones: readonly SwingZone[], anchors: Anchors, rest: () => RestSkin): SwingChain[] {
  const out: SwingChain[] = []
  const bones: THREE.Object3D[] = []
  const parents: THREE.Object3D[] = []
  const added = new Map<number, [number, number][]>()
  /** The bones of the bust zones (numbers as in `added`). */
  const softBones = new Set<number>()
  const shown = zones.some((z) => z.kind === 'bust') && anchors.bust ? shownTris(rest()) : []
  const skin = new THREE.Vector3()
  for (const z of zones) {
    const anchor = anchors[z.kind]
    const shape = anchor && zoneShape(rest().surface, z, rest().height)
    if (!shape) continue
    const soft = z.kind === 'bust' ? softScale(z, rest().height) : 0
    const forward = new THREE.Vector3(0, 0, 1).transformDirection(root.matrixWorld.clone().invert())
    const joints = soft ? softJoints(z, forward, soft) : shape.joints
    const chain = joints.map((p, i) => {
      const b = new THREE.Bone()
      b.name = `tb_${z.kind}_${out.length}_${i}`
      b.position.set(...p)
      return b
    })
    const first = bones.length
    if (soft) anchor.bone.getWorldQuaternion(chain[0].quaternion).invert()
    let above = anchor.bone
    for (const b of chain) {
      above.worldToLocal(root.localToWorld(b.position))
      above.add(b)
      b.updateMatrixWorld()
      above = b
    }
    bones.push(...chain.slice(0, -1))
    parents.push(...chain.slice(1).map(() => anchor.bone))
    out.push({ kind: z.kind, name: chain[0].name, links: chain.slice(1).map((b, i) => [chain[i], b]), ...(soft && { soft }) })
    const { points } = rest().surface
    if (soft) softBones.add(first).add(first + 1)
    const shares = new Map(
      shape.vertices.map((v, i) => {
        const share = soft ? softWeights(skin.fromArray(points, v * 3).distanceTo(new THREE.Vector3(...joints[1])), soft) : chainWeights(shape.along[i], chain.length - 1)
        return [v, share.map(([j, w]): [number, number] => [first + j, w * shape.weight[i]])]
      }),
    )
    const layer = soft ? layerOf(rest().surface, shown, shape.vertices, joints[0], forward, soft) : null
    for (const [v, own] of shares) {
      const across = layer?.get(v)?.flatMap(([c, k]) => (shares.get(c) ?? []).map(([b, w]): [number, number] => [b, k * w]))
      added.set(v, [...(added.get(v) ?? []), ...(across ?? own)])
    }
  }
  if (!out.length) return out
  const base = new Map<THREE.Skeleton, number>()
  const seen = new Set<THREE.BufferGeometry>()
  for (const { mesh } of rest().meshes) {
    const { skeleton } = mesh
    if (seen.has(mesh.geometry)) mesh.geometry = mesh.geometry.clone()
    seen.add(mesh.geometry)
    if (base.has(skeleton)) continue
    const own = skeleton.bones.length
    base.set(skeleton, own)
    bones.forEach((b, i) => {
      // The skin stands as it does on the parent bone, or on the nearest one above it that this skeleton has.
      let at = -1
      for (let p: THREE.Object3D | null = parents[i]; p && at < 0; p = p.parent) at = skeleton.bones.indexOf(p as THREE.Bone)
      const ref = Math.max(0, at)
      skeleton.bones.push(b as THREE.Bone)
      skeleton.boneInverses.push(b.matrixWorld.clone().invert().multiply(skeleton.bones[ref].matrixWorld).multiply(skeleton.boneInverses[ref]))
    })
    skeleton.init()
  }
  for (const { mesh, start, count } of rest().meshes) {
    const { skinIndex, skinWeight } = mesh.geometry.attributes
    const index = new THREE.BufferAttribute(new Uint16Array(count * 4), 4)
    const weight = new THREE.BufferAttribute(new Float32Array(count * 4), 4)
    const from = base.get(mesh.skeleton)!
    for (let i = 0; i < count; i++) {
      let own = [0, 1, 2, 3].map((c): [number, number] => [skinIndex.getComponent(i, c), skinWeight.getComponent(i, c)])
      const more = added.get(start + i)
      if (more) own = mixWeights(own, more.map(([b, w]) => [from + b, w]), more.some(([b]) => softBones.has(b)))
      own.forEach(([b, w], c) => {
        index.setComponent(i, c, b)
        weight.setComponent(i, c, w)
      })
    }
    mesh.geometry.setAttribute('skinIndex', index)
    mesh.geometry.setAttribute('skinWeight', weight)
  }
  return out
}

/** The model's own bone chains that swing by their names (swing3d.findChains), in the rest pose. A chain's last bone points to the middle of its skin when nothing hangs below it. */
export function nameChains(vrm: Pick<VRM, 'humanoid' | 'scene'>, joints: readonly [THREE.Object3D, string][]): SwingChain[] {
  if (!joints.some(([, name]) => chainKind(name))) return []
  const skin = new Map<THREE.Object3D, { weight: number; centre: THREE.Vector3 }>()
  const p = new THREE.Vector3()
  const box = new THREE.Box3()
  for (const m of skinnedMeshes(vrm.scene)) {
    const { position, skinIndex, skinWeight } = m.geometry.attributes
    for (let i = 0; i < position.count; i++) {
      m.getVertexPosition(i, p).applyMatrix4(m.matrixWorld)
      if (!Number.isFinite(p.x + p.y + p.z)) continue
      box.expandByPoint(p)
      for (let c = 0; c < 4; c++) {
        const [w, b] = [skinWeight.getComponent(i, c), m.skeleton.bones[skinIndex.getComponent(i, c)]]
        if (!(w > 0) || !b) continue
        let s = skin.get(b)
        if (!s) skin.set(b, (s = { weight: 0, centre: new THREE.Vector3() }))
        s.weight += w
        s.centre.addScaledVector(p, w)
      }
    }
  }
  const height = box.isEmpty() ? 1 : box.max.y - box.min.y
  const human = new Set(Object.values(vrm.humanoid.humanBones).map((b) => b?.node))
  const nodes = joints.map(([o]) => o)
  const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3())
  return findChains(joints.map(([o, name]) => ({ name, parent: nodes.indexOf(o.parent!), human: human.has(o), weight: skin.get(o)?.weight ?? 0 }))).flatMap(({ kind, links }) => {
    const out = links.map(([j, c]): [THREE.Object3D, THREE.Object3D] => {
      if (c >= 0) return [nodes[j], nodes[c]]
      const bone = nodes[j]
      const { weight, centre } = skin.get(bone)!
      const [root, end] = [at(bone), centre.divideScalar(weight)]
      // Skin right around the bone says nothing: it points on away from its parent.
      if (end.distanceTo(root) < 0.01 * height) end.copy(root).sub(at(bone.parent!)).setLength(0.04 * height).add(root)
      const tip = new THREE.Object3D()
      tip.position.copy(bone.worldToLocal(end))
      bone.add(tip)
      tip.updateMatrixWorld()
      return [bone, tip]
    })
    // Two bones at one place cannot point anywhere.
    const use = out.filter(([b, c]) => at(b).distanceTo(at(c)) > 0.001 * height)
    return use.length ? [{ kind, name: joints[links[0][0]][1], links: use }] : []
  })
}

/** The model's own chains without the bust bones on a side that has a bust zone, which moves that skin instead: on both, skin and clothes on different bones would come apart. */
export function withoutZoned(found: readonly SwingChain[], placed: readonly SwingChain[]): SwingChain[] {
  const x = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3()).x
  const zones = placed.filter((c) => c.soft).map(({ links: [[mass]] }) => ({ chest: x(mass.parent!), side: x(mass) - x(mass.parent!) }))
  return found.filter((c) => c.kind !== 'bust' || !zones.some((z) => (x(c.links[0][1]) - z.chest) * z.side > 0))
}

/**
 * Spring joints for the chains, with the figure at its final place and size (three-vrm's stiffness goes by world
 * metres). Hair and what hangs lower is kept out of the head, the trunk and the thighs by capsules, none larger than
 * leaves the chain where it is at rest; `box` are the figure's bounds.
 */
export function addSprings(vrm: VRM, chains: readonly SwingChain[], box: THREE.Box3) {
  if (!chains.length) return
  const manager = vrm.springBoneManager ?? new VRMSpringBoneManager()
  ;(vrm as { springBoneManager?: VRMSpringBoneManager }).springBoneManager = manager
  const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)
  const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3())
  const height = box.max.y - box.min.y
  const body: { bone: THREE.Object3D; line: THREE.Line3; radius: number; only?: ChainKind }[] = []
  const add = (bone: THREE.Object3D | null, a: THREE.Vector3 | null, b: THREE.Vector3 | null, radius: number, only?: ChainKind) => void (bone && a && b && body.push({ bone, line: new THREE.Line3(a, b), radius, only }))
  const [head, hips, trunk] = [raw('head'), raw('hips'), raw('upperChest') ?? raw('chest') ?? raw('spine')]
  if (head) {
    const top = Math.max(0, box.max.y - at(head).y)
    const middle = at(head).setY(at(head).y + top / 2)
    add(head, middle, middle, 0.45 * top, 'hair')
  }
  const neck = raw('neck') ?? head
  add(trunk, hips && at(hips), neck && at(neck), 0.065 * height)
  for (const s of SIDES) {
    const [upper, lower] = [raw(`${s}UpperLeg`), raw(`${s}LowerLeg`)]
    add(upper, upper && at(upper), lower && at(lower), 0.045 * height)
  }
  const near = new THREE.Vector3()
  for (const { kind, links } of chains) {
    const tails = links.map(([, child]) => at(child))
    const colliders =
      kind === 'ear' || kind === 'bust'
        ? []
        : body.flatMap((c) => {
            const free = 0.95 * Math.min(...tails.map((t) => c.line.closestPointToPoint(t, true, near).distanceTo(t)))
            if ((c.only && c.only !== kind) || free < 0.01 * height) return []
            const [offset, tail] = [c.line.start, c.line.end].map((p) => c.bone.worldToLocal(p.clone()))
            const collider = new VRMSpringBoneCollider(new VRMSpringBoneColliderShapeCapsule({ offset, tail, radius: Math.min(free, c.radius) }))
            c.bone.add(collider)
            collider.updateWorldMatrix(false, false)
            return [collider]
          })
    links.forEach(([bone, child], i) => {
      const joint = new VRMSpringBoneJoint(bone, child, springOf(kind, at(bone).distanceTo(tails[i]), links.length), colliders.length ? [{ colliders }] : [])
      joint.limit = new VRMSpringBoneLimitCone({ angle: THREE.MathUtils.degToRad(SWING[kind].limit) })
      bone.updateMatrix()
      joint.setInitState()
      manager.addJoint(joint)
    })
  }
}

/**
 * Starts WebGL and parses the model from `bytes` (only fetched once WebGL works), built after `look` (look3d.buildKey). Throws a View3dError when WebGL is
 * unavailable, runs in software (several CPU cores for one figure) or the model cannot be read; nothing is left
 * allocated then. `antialias`: of the canvas itself; not needed while the post-processing draws the scene into its own
 * multisampled buffer (post3d.ts; VrmPuppet.fits).
 */
export async function loadVrm(bytes: () => Promise<ArrayBuffer>, look: Pick<Look3d, 'bones' | 'face' | 'hidden' | 'zones' | 'autoChains'>, antialias = true): Promise<Vrm3d> {
  const { bones, face, hidden } = look
  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias, premultipliedAlpha: true, failIfMajorPerformanceCaveat: true })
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
    if (gltf.asset.extras?.talkerboxPmx) mmdDrawOrder(gltf.scene)
    // No VRM data: a plain glTF model (the import has checked it has a skeleton).
    const glb = gltf.userData.vrm ? null : glbVrm(gltf, bones)
    const vrm = glb?.vrm ?? (gltf.userData.vrm as VRM)
    scene = new THREE.Scene()
    scene.add(vrm.scene)
    const parts = meshParts(gltf)
    const fit = { parts, faceExtras: [] as THREE.Mesh[], box: new THREE.Box3(), reach: { up: -Infinity, down: -Infinity } }
    // First of all: the generated face below takes the depth of the shown meshes only.
    showParts(fit, hidden)
    VRMUtils.removeUnnecessaryVertices(vrm.scene)
    VRMUtils.combineSkeletons(vrm.scene)
    // VRM 0.x models face -z; this turns them like 1.0 models (not yet tried with a real 0.x model).
    VRMUtils.rotateVRM0(vrm)
    const rest = restSkin(vrm.scene)
    const anchors = swingAnchors(vrm)
    // By name before the zones, whose bones are not the model's. VRM models have their own spring data.
    const found = glb ? nameChains(vrm, glb.joints) : []
    const placed = addZones(vrm.scene, look.zones, anchors, rest)
    const chains = [...(look.autoChains ? withoutZoned(found, placed) : []), ...placed]
    // The model's own meshes that may get smooth shading (look3d `smooth`): plain glTF models only, before the generated ones.
    const smoothable = new Set<THREE.BufferGeometry>()
    if (glb)
      vrm.scene.traverse((o) => {
        const { isMesh, geometry, material } = o as THREE.Mesh
        if (!isMesh) return
        smoothable.add(geometry)
        for (const m of [material].flat() as THREE.MeshStandardMaterial[]) if (m.isMeshStandardMaterial && isBareMetal(m)) Object.assign(m, { metalness: 0, roughness: PLAIN_ROUGHNESS })
      })
    const head = vrm.humanoid.getRawBoneNode('head')
    if (head && faceReady(face)) faceExpressions(vrm, addFaceMorphs(vrm.scene, head, face))
    vrm.scene.traverse((o) => void ((o as THREE.Mesh).isMesh && o.userData.skin && fit.faceExtras.push(o as THREE.Mesh)))
    // The model's own meshes cast and receive the key light's shadow (not the generated mouth and lid meshes).
    vrm.scene.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.name.startsWith(FACE_PREFIX)) o.castShadow = o.receiveShadow = true
    })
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
    vrm.update(0)
    vrm.scene.updateMatrixWorld(true)
    // With the arms down, not in the T-pose of the geometry. The scale goes by the model's default parts, so that it
    // stays the same whatever the user switches off.
    measureParts(parts)
    showParts(fit)
    const height = fit.box.max.y - fit.box.min.y
    // Made in centimetres or at another scale: brought to human size (a plain glTF model's springs are made afterwards).
    const k = glb && height > 0 && (height < GLB_HEIGHTS[0] || height > GLB_HEIGHTS[1]) ? GLB_HEIGHT / height : 1
    vrm.scene.scale.setScalar(k)
    vrm.scene.updateMatrixWorld(true)
    const anchor = (vrm.humanoid.getRawBoneNode('hips') ?? head)?.getWorldPosition(new THREE.Vector3())
    const offset = centreOffset(fit.box.min.multiplyScalar(k), fit.box.max.multiplyScalar(k), anchor)
    if (offset.x || offset.z) {
      vrm.scene.position.set(offset.x, 0, offset.z)
      vrm.scene.updateMatrixWorld(true)
      // The chains keep world positions: they start at the new place at rest.
      vrm.springBoneManager?.reset()
    }
    if (k !== 1 || offset.x || offset.z) measureParts(parts)
    // The figure's bounds with its default parts, as for the scale.
    showParts(fit)
    addSprings(vrm, chains.filter((c) => !c.soft), fit.box)
    const soft = new SoftZones(
      chains.flatMap(({ soft, links: [[mass, tip]] }) => (soft ? [{ mass, tip, scale: soft * vrm.scene.scale.x }] : [])),
      fit.box.max.y - fit.box.min.y,
    )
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
    showParts(fit, hidden)
    const { box, reach } = fit
    const legs = legRig(vrm)
    const body = measureBody(vrm)
    // After the list of the model's own colliders above: the editor's collider size does not apply to these.
    addHairColliders(vrm)
    const headY = bone('head')?.getWorldPosition(new THREE.Vector3()).y ?? box.max.y - 0.1
    const env = glb && envLight(renderer, GRAPHICS_OFF.environment)
    if (env) {
      scene.environment = env.texture
      scene.environmentIntensity = ENV_INTENSITY
    }

    // Three-point light (key from the front right, fill from the left, rim from behind), set by setLook (look3d.lighting).
    const lights = { ambient: new THREE.AmbientLight(), key: new THREE.DirectionalLight(), fill: new THREE.DirectionalLight(), rim: new THREE.DirectionalLight() }
    scene.add(...Object.values(lights), lights.key.target)
    // Self-shadowing from the key light (setLook fits its camera to the figure and sets its intensity): soft PCF.
    renderer.shadowMap.type = THREE.PCFShadowMap
    lights.key.shadow.mapSize.set(SHADOW_MAP, SHADOW_MAP)
    Object.assign(lights.key.shadow, SHADOW_SOFTNESS)
    const shadow = blobShadow()
    const floor = floorShadow()
    scene.add(shadow, floor.mesh)
    const camera = new THREE.PerspectiveCamera(FOV, 1, 0.05, 50)
    renderer.setClearColor(0x000000, 0)
    return { renderer, antialias, scene, camera, vrm, parts, faceExtras: fit.faceExtras, offset, box, headY, reach, smoothable: [...smoothable], xz, armDown, legs, body, missingBones: glb?.missing ?? [], skeleton: glb?.skeleton ?? null, names, swing: { found, anchors, rest }, springs, soft, colliders, lights, shadow, floor, env, outlines: [...outlines] }
  } catch (e) {
    release(renderer, scene)
    throw new View3dError('load', e instanceof Error ? e.message : String(e))
  }
}

/** Most face vertices (all meshes) that get generated morph targets; a face needs a few thousand. */
export const MAX_FACE_VERTICES = 100_000

/**
 * Adds a morph target `tb_<target>` per FACE_TARGETS entry to every mesh with vertices on the face given by the
 * head-local landmarks `face` (face3d.ts), in the current pose of `root` (the rest pose at load). Morph targets apply
 * before skinning, so each head-local delta is taken back through the vertex's own skinning: linear blend skinning is
 * affine per vertex, so three probes give its linear part exactly (in this pose; as the head turns, the face turns
 * with it since its vertices follow the head bone). The mesh is cut along the lip line from corner to corner
 * (splitLips), so the lips part instead of stretching the skin between them. Two generated meshes, children of `head`
 * in head space, are driven by the same expressions: the mouth interior (face3d.mouthInterior) behind the opening and
 * the closed lid lines (face3d.lidLines). Hidden meshes (showParts) come last and do not count for the depth of the
 * face, but get the targets as well, so they move when they are switched on. Existing morph targets stay; geometries with absolute ones are skipped.
 * Returns the meshes per generated name.
 */
export function addFaceMorphs(root: THREE.Object3D, head: THREE.Object3D, face: Face): Map<string, THREE.Mesh[]> {
  const out = new Map<string, THREE.Mesh[]>()
  root.updateMatrixWorld(true)
  const toHead = head.matrixWorld.clone().invert()
  // Where the model faces (+z in the scene, as three-vrm turns VRM 0.x models), in head space.
  const f = faceFrame(face, new THREE.Vector3(0, 0, 1).transformDirection(toHead).toArray() as Vec3)
  if (!f) return out
  const byGeo = new Map<THREE.BufferGeometry, THREE.Mesh[]>()
  root.traverse((o) => {
    const m = o as THREE.Mesh
    if (m.isMesh && m.geometry) byGeo.set(m.geometry, [...(byGeo.get(m.geometry) ?? []), m])
  })
  // The meshes with skin on both sides of the lip line (not teeth or hair): the generated meshes are hidden with them.
  const skin: THREE.Mesh[] = []
  let budget = MAX_FACE_VERTICES
  const v = new THREE.Vector3()
  const w = new THREE.Vector3()
  const j = new Float64Array(9)
  // Plane points of every face vertex: the surface depth the generated meshes are placed by.
  const face3: number[] = []
  const morph = (meshes: THREE.Mesh[], base: number) => {
    for (const m of meshes) {
      m.morphTargetInfluences = [...(m.morphTargetInfluences ?? new Array(base).fill(0)), ...FACE_TARGETS.map(() => 0)]
      m.morphTargetDictionary ??= {}
      FACE_TARGETS.forEach((t, k) => (m.morphTargetDictionary![FACE_PREFIX + t] = base + k))
      for (const t of FACE_TARGETS) out.set(FACE_PREFIX + t, [...(out.get(FACE_PREFIX + t) ?? []), m])
    }
  }
  const hidden = (meshes: THREE.Mesh[]) => meshes.every((m) => !m.layers.mask)
  for (const [geo, meshes] of [...byGeo].sort(([, a], [, b]) => +hidden(a) - +hidden(b))) {
    if (!geo.attributes.position || geo.attributes.position.itemSize !== 3) continue
    const morphs = geo.morphAttributes
    if (morphs.position?.length && !geo.morphTargetsRelative) continue
    const mesh = meshes[0]
    const sk = (mesh as THREE.SkinnedMesh).isSkinnedMesh && geo.attributes.skinIndex && geo.attributes.skinWeight ? (mesh as THREE.SkinnedMesh) : null
    const toLocal = toHead.clone().multiply(mesh.matrixWorld)
    const at = (i: number, p: THREE.Vector3) => (sk ? sk.applyBoneTransform(i, p) : p).applyMatrix4(toLocal)
    const side = splitLips(geo, f, (i) => at(i, v.fromBufferAttribute(geo.attributes.position, i)).toArray() as Vec3)
    const pos = geo.attributes.position
    let hit: Float32Array[] | null = null
    for (let i = 0; i < pos.count && budget > 0; i++) {
      const p = at(i, v.fromBufferAttribute(pos, i))
      const d = faceDeltas(f, [p.x, p.y, p.z], side[i] < 0 ? undefined : (side[i] as 0 | 1))
      if (!d) continue
      budget--
      if (!hidden(meshes)) face3.push(...toPlane(f, [p.x, p.y, p.z]))
      for (let k = 0; k < 3; k++) {
        w.fromBufferAttribute(pos, i)
        w.setComponent(k, w.getComponent(k) + 1)
        at(i, w).sub(p).toArray(j, k * 3)
      }
      hit ??= FACE_TARGETS.map(() => new Float32Array(pos.count * 3))
      for (let t = 0; t < FACE_TARGETS.length; t++) {
        const g = solve3(j, [d[t * 3], d[t * 3 + 1], d[t * 3 + 2]])
        if (g) hit[t].set(g, i * 3)
      }
    }
    if (!hit) continue
    if (side.includes(0) && side.includes(1)) skin.push(...meshes)
    const base = morphs.position?.length ?? 0
    // Normal or colour morphs of the model need an entry per target as well: zero.
    for (const [key, list] of Object.entries(morphs))
      if (key !== 'position' && list.length) for (const _ of FACE_TARGETS) list.push(new THREE.Float32BufferAttribute(new Float32Array(pos.count * list[0].itemSize), list[0].itemSize))
    morphs.position = [...(morphs.position ?? []), ...hit.map((a, t) => Object.assign(new THREE.Float32BufferAttribute(a, 3), { name: FACE_PREFIX + FACE_TARGETS[t] }))]
    geo.morphTargetsRelative = true
    morph(meshes, base)
  }
  if (!out.size) return out
  if (!skin.length) skin.push(...out.values().next().value!)
  const zAt = surface(face3)
  const extra = (name: string, e: Extra) => {
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(e.position, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(e.color, 3))
    geo.setIndex(e.index)
    geo.morphAttributes.position = e.deltas.map((d, t) => Object.assign(new THREE.Float32BufferAttribute(d, 3), { name: FACE_PREFIX + FACE_TARGETS[t] }))
    geo.morphTargetsRelative = true
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }))
    m.name = FACE_PREFIX + name
    m.userData.skin = skin
    // In head space: a child of the head with no transform of its own.
    head.add(m)
    morph([m], 0)
  }
  extra('mouth', mouthInterior(f, zAt))
  extra('lids', lidLines(f, zAt))
  return out
}

/**
 * Cuts `geo` along the lip line from corner to corner, so the lips can part. Every triangle near the mouth
 * (face3d.lipPos) is upper or lower lip by the side of the line its centre lies on; every vertex between the corners
 * that triangles of both kinds share gets a copy for the lower ones (appended to every attribute and morph attribute,
 * the index widened to 32 bit when needed). The cut is therefore closed along the whole mouth whatever the mesh looks
 * like: it follows the mesh edges nearest to the line (a staircase on a coarse mesh) and ends at the corners, where
 * the motion tapers to nothing. `pos(i)` gives a vertex's head-local position. Returns per vertex (after the cut) the
 * lip it moves with, 0 upper, 1 lower, or -1 (not at the mouth: faceDeltas decides by position).
 */
export function splitLips(geo: THREE.BufferGeometry, f: NonNullable<ReturnType<typeof faceFrame>>, pos: (i: number) => Vec3): Int8Array {
  const n = geo.attributes.position.count
  const p = new Float64Array(n * 3)
  for (let i = 0; i < n; i++) p.set(pos(i), i * 3)
  const idx = geo.index
  const tri = (k: number, c: number) => (idx ? idx.getX(k * 3 + c) : k * 3 + c)
  const tris = Math.floor((idx ? idx.count : n) / 3)
  const mask = new Uint8Array(n)
  const lower = new Uint8Array(tris)
  for (let k = 0; k < tris; k++) {
    const [a, b, c] = [tri(k, 0), tri(k, 1), tri(k, 2)]
    const l = lipPos(f, [0, 1, 2].map((d) => (p[a * 3 + d] + p[b * 3 + d] + p[c * 3 + d]) / 3) as Vec3)
    if (!l) continue
    lower[k] = l.off > 0 ? 1 : 0
    for (const i of [a, b, c]) mask[i] |= 1 << lower[k]
  }
  const dup: number[] = []
  const copy = new Int32Array(n).fill(-1)
  const side = new Int8Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    if (mask[i] !== 3) {
      if (mask[i]) side[i] = mask[i] - 1
      continue
    }
    const l = lipPos(f, [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]])
    // Between the corners: cut; beyond them the lips stay joined (the corner).
    if (!idx || !l || Math.abs(l.along) >= l.half) continue
    side[i] = 0
    copy[i] = n + dup.length
    dup.push(i)
  }
  if (!dup.length) return side
  const grow = (a: THREE.BufferAttribute | THREE.InterleavedBufferAttribute) => {
    const k = a.itemSize
    const out = new THREE.BufferAttribute(new (a.array.constructor as Float32ArrayConstructor)((n + dup.length) * k), k, a.normalized)
    // setComponent, not the array: getComponent turns normalized integers (weights, colours) into 0..1.
    for (let i = 0; i < n + dup.length; i++) for (let c = 0; c < k; c++) out.setComponent(i, c, a.getComponent(i < n ? i : dup[i - n], c))
    return Object.assign(out, { name: a.name })
  }
  for (const [name, a] of Object.entries(geo.attributes)) geo.setAttribute(name, grow(a))
  for (const list of Object.values(geo.morphAttributes)) list.forEach((a, i) => (list[i] = grow(a)))
  const index = n + dup.length > 65535 ? new Uint32Array(idx!.count) : new Uint16Array(idx!.count)
  for (let k = 0; k < idx!.count; k++) {
    const i = idx!.getX(k)
    index[k] = lower[Math.floor(k / 3)] && copy[i] >= 0 ? copy[i] : i
  }
  geo.setIndex(new THREE.BufferAttribute(index, 1))
  const out = new Int8Array(n + dup.length)
  out.set(side)
  out.fill(1, n)
  return out
}

/** Registers one expression per generated morph target name (addFaceMorphs), unless the model has that name already. */
function faceExpressions(vrm: VRM, added: Map<string, THREE.Mesh[]>) {
  if (!added.size) return
  let em = vrm.expressionManager
  if (!em) (vrm as { expressionManager?: VRMExpressionManager }).expressionManager = em = new VRMExpressionManager()
  for (const [name, meshes] of added) {
    if (em.getExpression(name)) continue
    const e = new VRMExpression(name)
    for (const m of meshes) e.addBind(new VRMExpressionMorphTargetBind({ primitives: [m], index: m.morphTargetDictionary![name], weight: 1 }))
    em.registerExpression(e)
  }
}

/** The morph targets under `root` that show the recorded faces (faceRigs.ts). */
function faceMorphs(root: THREE.Object3D) {
  const meshes: THREE.Mesh[] = []
  root.traverse((o) => void ((o as THREE.Mesh).morphTargetDictionary && (o as THREE.Mesh).morphTargetInfluences && meshes.push(o as THREE.Mesh)))
  const binding = faceBinding([...new Set(meshes.flatMap((m) => Object.keys(m.morphTargetDictionary!)))]) ?? []
  const mixes = new Map(binding.map((b) => [b.name, b]))
  return meshes.flatMap((m) =>
    Object.entries(m.morphTargetDictionary!).flatMap(([name, at]) => {
      const mix = mixes.get(name)
      return mix ? [{ weights: m.morphTargetInfluences!, at, mix }] : []
    }),
  )
}

/** Turn of the eyes (radians: to the figure's left, up) from the recorded gaze; drawn irises vanish beyond about this. */
function gaze(face: FaceFrame) {
  const mean = (name: string) => (face[CHANNELS.indexOf(`${name}_l`)] + face[CHANNELS.indexOf(`${name}_r`)]) / 2
  return [(mean('eyes_look_left') - mean('eyes_look_right')) * THREE.MathUtils.degToRad(10), (mean('eyes_look_up') - mean('eyes_look_down')) * THREE.MathUtils.degToRad(8)]
}

/** Contact shadow: a radial gradient on a plane under the feet, one unit wide (not the key light's shadow map, so it fades out on a transparent window). */
function blobShadow() {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')!
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grad.addColorStop(0, 'rgba(0,0,0,0.45)')
  grad.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grad
  g.fillRect(0, 0, 128, 128)
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 0.65),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false }),
  )
  m.rotation.x = -Math.PI / 2
  return m
}

/** Blur (texels) and depth offset of the key light's shadow. */
const SHADOW_SOFTNESS = { radius: 3, bias: -0.0005 }

/** Darkest the figure's shadow on the floor gets (as the round one). */
const FLOOR_SHADOW = 0.45
/** How far it reaches from the feet before it has faded out, as a share of the figure's height. */
const FLOOR_REACH = 0.9
/** The key light must stand at least this high (degrees) to throw a shadow on the floor; below, the round one stays. */
const FLOOR_MIN_ELEVATION = 10

/**
 * The figure's shadow on the floor: a plane that shows the key light's shadow map (the one of the self-shadow, so there
 * is no further pass), softer and fainter with the distance from the feet
 * and towards the edge of the view. `spread` is the plane's half side as a share
 * of the shadow map's width and height.
 */
function floorShadow() {
  const spread = new THREE.Vector2(1, 1)
  const material = new THREE.ShadowMaterial({ opacity: FLOOR_SHADOW, depthWrite: false })
  material.onBeforeCompile = (s) => {
    s.uniforms.spread = { value: spread }
    s.vertexShader = patch(s.vertexShader, /void main\(\) \{/, 'varying vec2 vFloor;\nvarying vec4 vView;\nvoid main() {\n  vFloor = position.xy;\n  vView = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );')
    s.fragmentShader = patch(
      patch(s.fragmentShader, /\( 1\.0 - getShadowMask\(\) \)/, 'floorShadow()'),
      /void main\(\) \{/,
      /* glsl */ `
      varying vec2 vFloor;
      varying vec4 vView;
      uniform vec2 spread;
      float floorShadow() {
        float dark = 0.0;
        #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
          DirectionalLightShadow s = directionalLightShadows[ 0 ];
          float d = length( vFloor );
          // Gone before the edge of the view, where it would be cut off as a visible line.
          vec2 e = 1.0 - abs( vView.xy / vView.w );
          float fade = ( 1.0 - smoothstep( 0.1, 1.0, d ) ) * smoothstep( 0.0, 0.35, e.x ) * smoothstep( 0.0, 0.04, e.y );
          if ( fade <= 0.0 ) return 0.0;
          float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
          vec4 c = vDirectionalShadowCoord[ 0 ];
          #ifdef SHADOWMAP_TYPE_BASIC
            // pcss3d.ts softens the shadow itself.
            dark = 12.0 - 12.0 * getShadow( directionalShadowMap[ 0 ], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, c );
          #else
          // The map ends behind the figure; the floor further away is still in its shadow.
          c.z = min( c.z, 0.9999 );
          for ( int i = 0; i < 12; i ++ )
            dark += 1.0 - getShadow( directionalShadowMap[ 0 ], s.shadowMapSize, s.shadowIntensity, s.shadowBias, s.shadowRadius, c + vec4( vogelDiskSample( i, 12, phi ) * spread * mix( 0.01, 0.12, d ), 0.0, 0.0 ) );
          #endif
          dark *= fade / 12.0;
        #endif
        return dark;
      }
      void main() {`,
    )
  }
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  mesh.rotation.x = -Math.PI / 2
  mesh.receiveShadow = true
  return { mesh, spread }
}

export class VrmPuppet implements Puppet {
  private v: Vrm3d
  private host: HTMLElement
  private docked: boolean
  private ro: ResizeObserver
  private budget = new FrameBudget(MAX_FPS)
  private lastMs = -1
  private shift = new BodyShift()
  /** How far the body followed the shift in the last frame (planted feet), world metres. */
  private moved: [number, number] = [0, 0]
  /** The global spring sliders (percent); look3d `springs` replaces them. */
  private globalSprings: Springs = { stiffness: 100, damping: 100 }
  private clothOn = true
  private p3 = blankPose3d()
  private speech = { level: 0, hold: 0 }
  private gestures = new GesturePlayer(clips)
  /** Recorded faces per mood (faceClips.ts) and the morph targets of this model that show them. */
  private face = new FacePlayer()
  private faceMorphs: { weights: number[]; at: number; mix: MorphMix }[] = []
  private emotions = new EmotionGestures()
  /** What the eyes follow: the camera, raised while thinking. */
  private look = new THREE.Object3D()
  private settings = defaultLook3d()
  /** The expression that drives each target, the mood splits made for it, and every expression that is driven. */
  private map = {} as Record<Target, string | null>
  private splits: Split[] = []
  private driven = new Set<string>()
  private weights = new Map<string, number>()
  /** Editor only: the marker dots and their shared geometry and materials (freed with the scene), and the coloured skin of a swing zone. */
  private dots: THREE.Mesh[] = []
  private tinted: THREE.SkinnedMesh[] = []
  private dotLook: { geo: THREE.SphereGeometry; idle: THREE.Material; active: THREE.Material } | null = null
  /** The model editor's preview: zoom and position always apply there (elsewhere only to head and chest). */
  private editor: boolean
  /** Editor only: how far the view is turned around the figure, radians. */
  private yaw = 0
  /** The graphics settings (graphics3d.ts), and the post-processing passes while they need any. */
  private gfx = GRAPHICS_OFF
  private post: Post | null = null
  /** The toon materials while the anime look is on (not for VRM models). */
  private toon: Toon | null = null
  /** Skin glow and Hair highlight, and what they were made for. */
  private skinHair: SkinHair | null = null
  private skinHairKey = ''
  /** Colour of the green screen or the background image behind the figure; '' = the app theme (for the light wrap, which also follows the theme switch). */
  private behind = ''
  private themed = new MutationObserver(() => this.post?.set(this.gfx, this.backdrop()))
  /** Longest side of a buffer the GPU can draw into, px. */
  private maxSide: number
  /** Shadow bias for the map size of the graphics settings (see fitShadowMap). */
  private normalBias = 0
  /** Size of the view, CSS px. */
  private size: [number, number] = [1, 1]
  /** The model's objects and their matrices in the rest pose, which clothes are fitted in (skinned meshes follow their bones). */
  private rest = new Map<THREE.Object3D, THREE.Matrix4>()
  /** The simulated clothes; what they were asked for with ('' = none, or not yet) and since when that holds. */
  private cloth: ClothView | null = null
  private clothFor = ''
  private clothSince = 0
  /** The shown parts the skin was last moved in for (skinUnder.ts). */
  private sunkFor = ''
  /** Called with why the chosen clothes are not simulated, '' when they are. */
  onCloth: (problem: string) => void = (problem) => problem && console.warn(`Cloth is off: ${problem}`)

  /** Shows a model from `loadVrm` in `host` (replacing what is there) with the character's `look`; `destroy` frees it. */
  constructor(host: HTMLElement, v: Vrm3d, docked: boolean, name: string, look: Look3d = defaultLook3d(), editor = false, gfx = GRAPHICS_OFF) {
    this.host = host
    this.editor = editor
    this.v = v
    this.docked = docked
    // Only the editor places zones: the skin at rest takes some megabytes.
    if (!editor) v.swing.rest = null
    v.vrm.scene.traverse((o) => void ((o as THREE.SkinnedMesh).isSkinnedMesh || this.rest.set(o, o.matrixWorld.clone())))
    const gl = v.renderer.getContext()
    this.maxSide = Math.min(v.renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number)
    this.faceMorphs = faceMorphs(v.vrm.scene)
    this.graphics(gfx)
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
    this.themed.observe(document.documentElement, { attributeFilter: ['data-theme'] })
    if (v.env) c.addEventListener('webglcontextrestored', this.relight)
  }

  /** The surroundings of the graphics settings; also after a lost WebGL context (driver reset), when three.js uploads everything again except this map, which was rendered. */
  private relight = () => {
    const old = this.v.env
    this.v.env = envLight(this.v.renderer, this.gfx.environment)
    this.v.scene.environment = this.v.env.texture
    old?.dispose()
  }

  /** The colour of the avatar background as displayed. */
  private backdrop() {
    return new THREE.Color(this.behind || getComputedStyle(document.documentElement).getPropertyValue('--win-bg').trim() || '#fff').convertLinearToSRGB()
  }

  /** The graphics settings of the app (graphics3d.graphicsOf), applied live. `behind`: the colour behind the figure if it is not the app theme's. */
  graphics(g: Graphics, behind = '') {
    const old = this.gfx
    if (behind === this.behind && (Object.keys(g) as (keyof Graphics)[]).every((k) => g[k] === old[k])) return
    this.gfx = g
    this.behind = behind
    const { renderer, scene, camera, vrm, env, lights } = this.v
    if (g.anisotropy !== old.anisotropy) for (const t of modelTextures(vrm.scene, this.toon?.originals)) Object.assign(t, { anisotropy: g.anisotropy, needsUpdate: true })
    if (env && g.environment !== old.environment) this.relight()
    const key = needsPost(g) ? Post.key(g) : null
    if (this.post && this.post.key !== key) {
      this.post.dispose()
      this.post = null
    }
    if (key) {
      this.post ??= new Post(renderer, scene, camera, lights.key, g, this.backdrop())
      this.post.set(g, this.backdrop())
    }
    // The passes do the tone mapping themselves.
    renderer.toneMapping = key ? THREE.NoToneMapping : TONE_MAPPING[g.toneMapping]
    renderer.toneMappingExposure = g.exposure / 100
    // The shadow's bias goes by the size of its map; paints again.
    if (this.ro) this.setLook(this.settings)
  }

  /** Whether the canvas suits these settings: one made without antialiasing shows a smooth picture only through the passes. If not, the model has to be loaded again. */
  fits(g: Graphics) {
    return this.v.antialias || needsPost(g)
  }

  /** The size of the shadow map (docked no larger than the view can show) and what goes by it: setLook sets both for the size of the graphics settings. `dist`: from the camera to the nearest part of the figure. */
  private fitShadowMap(dist: number) {
    const { renderer, lights } = this.v
    const s = lights.key.shadow
    const { left, right, top, bottom } = s.camera
    const preset = this.gfx.shadowMap
    const map = this.docked ? dockedShadowMap(preset, Math.max(right - left, top - bottom), dist, renderer.domElement.height) : preset
    s.normalBias = (this.normalBias * preset) / map
    // PCSS has its softness in shares of the map.
    if (!this.gfx.hardeningShadows) s.radius = (SHADOW_SOFTNESS.radius * map) / preset
    if (s.mapSize.x === map) return
    s.mapSize.set(map, map)
    // three.js makes the map (and its depth texture) again in the new size.
    s.map?.depthTexture?.dispose()
    s.map?.dispose()
    s.map = null
  }

  private draw() {
    const { vrm, box, headY, camera } = this.v
    const head = this.gfx.hairHighlight > 0 && vrm.humanoid.getNormalizedBoneNode('head')
    if (head) this.skinHair?.follow(head, box.max.y - headY, camera)
    const back = this.cloth?.pose()
    if (this.post) this.post.render()
    else this.v.renderer.render(this.v.scene, this.v.camera)
    back?.()
  }

  private ratio() {
    return renderRatio(devicePixelRatio, this.docked, this.gfx.supersampling, this.size[0], this.size[1], this.maxSide)
  }

  private resize() {
    const { renderer, camera, box, headY } = this.v
    const w = Math.max(1, this.host.clientWidth)
    const h = Math.max(1, this.host.clientHeight)
    this.size = [w, h]
    renderer.setPixelRatio(this.ratio())
    renderer.setSize(w, h, false)
    this.post?.setSize(renderer.domElement.width, renderer.domElement.height)
    const { framing, zoom, pan, panX } = this.settings
    const full = framingFull(framing, w, h)
    const fit = frameCamera(full, box.min.y, box.max.y, box.max.x - box.min.x, headY, w / h, box.max.z, this.v.reach)
    // The whole figure always fills the view as far as it fits; zoom and position are for the head and chest.
    const c = full && !this.editor ? { x: 0, ...fit } : adjustCamera(fit, zoom, pan, panX)
    camera.aspect = w / h
    camera.position.set(c.x, c.y, c.dist).applyAxisAngle(UP, this.yaw)
    camera.lookAt(new THREE.Vector3(c.x, c.y, 0).applyAxisAngle(UP, this.yaw))
    camera.updateProjectionMatrix()
    this.fitShadowMap(c.dist - box.max.z)
    // Setting the size clears the canvas; paint again now, or the window flickers while it is resized (as in rigPuppet.ts).
    this.draw()
  }

  /** `hold`: no time passes (the model editor, while a face part is set); the springs stay where they are. */
  frame(pose: Pose, t: number, hold = false): void | false {
    const now = performance.now()
    if (!this.budget.due(now)) return false
    // Paused (hidden, minimised) frames are not called at all; a long gap must not throw the spring bones.
    const dt = hold || this.lastMs < 0 ? 0 : Math.min(MAX_DT, (now - this.lastMs) / 1000)
    this.lastMs = now
    // Moving the window to a screen with another scale changes devicePixelRatio without a resize.
    if (this.v.renderer.getPixelRatio() !== this.ratio()) this.resize()
    const { vrm, camera, box, xz, offset } = this.v
    const bone = (n: Parameters<typeof vrm.humanoid.getNormalizedBoneNode>[0]) => vrm.humanoid.getNormalizedBoneNode(n)
    const moods = this.recordedMoods(pose)
    const face = this.editor ? null : this.face.step(dt, moods.recorded, t !== 0)
    const p = pose3d(moods.expressions, this.p3, speechEnvelope(this.speech, pose.mouth, dt))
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
    this.look.position.copy(camera.position).applyAxisAngle(UP, -this.yaw)
    this.look.position.y += this.look.position.z * Math.tan(THREE.MathUtils.degToRad(p.lookUp))
    add(this.map.lookUp, p.lookUp / THINK_LOOK_UP)
    if (face && vrm.lookAt) {
      // The recorded gaze moves what the eyes follow (+x is the figure's left).
      const [x, y] = gaze(face)
      this.look.position.x += this.look.position.z * Math.tan(x)
      this.look.position.y += this.look.position.z * Math.tan(y)
    }
    // Written again after vrm.update: an expression that shares a morph has reset it by then, the others stayed.
    for (const m of this.faceMorphs) m.weights[m.at] = 0
    if (em) for (const n of this.driven) em.setValue(n, Math.min(1, w.get(n) ?? 0))
    this.arm(-1, bone('leftUpperArm'), bone('leftLowerArm'), p.armInL, p.armFwdL, p.elbowL)
    this.arm(1, bone('rightUpperArm'), bone('rightLowerArm'), p.armInR, p.armFwdR, p.elbowR)
    // Recorded arm gestures replace the procedural ones; with reduced motion (`t` 0) the arms keep still.
    let g = t && !this.editor ? this.gestures.step(dt, pose.thinking) : null
    const felt = g && this.emotions.step(dt, pose, g)
    if (felt) g = felt.arms
    if (g && this.v.body) g = clearArms(this.v.body, g)
    this.gesture(g, 0, -1, bone('rightUpperArm'), bone('rightLowerArm'), bone('rightHand'), felt?.palm[0])
    this.gesture(g, 6, 1, bone('leftUpperArm'), bone('leftLowerArm'), bone('leftHand'), felt?.palm[1])
    const [yaw, pitch, roll] = felt ? felt.head.map(THREE.MathUtils.degToRad) : [0, 0, 0]
    const head = bone('head')
    // The recorded head movement comes on top; not with reduced motion.
    const [fy, fp, fr] = face && t ? face.slice(CHANNELS.length).map(THREE.MathUtils.degToRad) : [0, 0, 0]
    if (head) head.rotation.set(xz * (p.headPitch + pitch + fp), p.headYaw + yaw + fy, xz * (p.headRoll + roll + fr))
    // Breathing at 0.25 Hz; `t` is 0 with reduced motion, which holds the figure still.
    const breath = t ? Math.sin((t / 1000) * Math.PI * 0.5) : 0
    const { legs } = this.v
    const spine = bone('spine')
    if (spine) {
      spine.rotation.x = xz * 0.02 * breath
      // The hips roll below the spine: the chest stays level.
      spine.rotation.z = xz * (THREE.MathUtils.degToRad(pose.sway * 1.25) - (legs ? p.hipRoll : 0))
    }
    const chest = bone('upperChest') ?? bone('chest')
    if (chest) chest.rotation.x = xz * (0.015 * breath + THREE.MathUtils.degToRad(felt?.chest ?? 0))
    const [dx, dy] = this.shift.step(dt)
    // `lift` is a share of the figure's height, positive down (rigRender.ts).
    const up = -pose.lift * (box.max.y - box.min.y)
    if (legs) {
      const [mx, my] = standOn(legs, vrm.scene.scale.x, xz, up, p.lean, spine ? p.hipRoll : 0, this.shift.x, this.shift.y)
      // The planted feet stop part of a push (upwards nearly all): the chains swing as if the body had followed it.
      holdCenterChains(legs.carried, dx, dy)
      holdCenterChains(legs.others, dx - (mx - this.moved[0]), dy - (my - this.moved[1]), true)
      this.moved = [mx, my]
    } else {
      holdCenterChains(vrm.springBoneManager?.joints ?? [], dx, dy)
      vrm.scene.position.set(offset.x + this.shift.x, this.shift.y + up, offset.z)
    }
    vrm.update(dt)
    if (face) this.showFace(face, p.blink, pose.mouth)
    this.v.soft.update(dt, legs ? this.shift.x - this.moved[0] : 0, legs ? this.shift.y - this.moved[1] : 0)
    // With reduced motion (`t` 0) nothing would move the clothes: they stay skinned.
    this.dress(t && this.clothOn ? this.settings.cloth : undefined, now)
    this.cloth?.frame(dt)
    this.draw()
  }

  /**
   * Who shows each mood: the recorded face, or (`expressions`) the model's expression. A recording replaces the
   * expression where the model has shapes for it; an expression chosen in Edit model (or none) keeps the recording out.
   */
  private recordedMoods(pose: Pose) {
    const expressions = { ...pose }
    const recorded = { ...pose }
    if (!this.editor && this.faceMorphs.length)
      for (const [mood, preset] of Object.entries(MOOD_PRESETS) as [keyof typeof MOOD_PRESETS, Target][]) {
        if (this.settings.map[preset] !== undefined) recorded[mood] = 0
        else if (this.face.has(mood)) expressions[mood] = 0
      }
    return { expressions, recorded }
  }

  /** Adds the recorded face to the morph targets. The mouth corners give way to the open mouth, the lids to a blink. */
  private showFace(face: FaceFrame, blink: number, mouth: number) {
    const bySpeech = 1 - MOOD_MOUTH_DUCK * Math.min(1, Math.max(0, mouth))
    const frame = face.map((v, i) => {
      const name = CHANNELS[i] ?? ''
      if (/^(lip_|dimpler)/.test(name)) return v * bySpeech
      if (name.startsWith('eyes_closed')) return v * (1 - blink)
      // With lookAt the recorded gaze has moved the eyes already.
      return name.startsWith('eyes_look') && this.v.vrm.lookAt ? 0 : v
    })
    for (const m of this.faceMorphs) m.weights[m.at] = Math.min(1, m.weights[m.at] + morphValue(m.mix, frame))
  }

  /** Starts, checks and ends the simulated clothes. */
  private dress(look: ClothLook | undefined, now: number) {
    if (!look) return this.undress()
    const problem = this.cloth?.problem
    if (problem) {
      this.undress()
      this.clothFor = 'off'
      this.onCloth(problem)
    }
    if (this.clothFor || now - this.clothSince < CLOTH_REST) return
    const job = (this.clothFor = `${now}`)
    const alive = () => this.clothFor === job
    import('./cloth3d.ts')
      .then((m) => m.ClothView.create(this.v, this.rest, look, alive))
      .then(
        (cloth) => {
          if (!cloth) return
          this.cloth = cloth
          this.onCloth('')
        },
        (e) => alive() && this.onCloth(e instanceof Error ? e.message : String(e)),
      )
  }

  /** Plain skinning again; the next frame may start over. */
  private undress() {
    this.cloth?.destroy()
    this.cloth = null
    this.clothFor = ''
  }

  /** One arm (`s` -1 left, 1 right); Euler XYZ turns about z first: down (further: towards the body), then forward about x. */
  private arm(s: -1 | 1, upper: THREE.Object3D | null, lower: THREE.Object3D | null, inward: number, fwd: number, elbow: number) {
    const { xz, armDown } = this.v
    upper?.rotation.set(-xz * fwd, 0, xz * s * (armDown[s < 0 ? 0 : 1] + inward))
    lower?.rotation.set(0, s * elbow, xz * s * ELBOW)
  }

  /** One arm along the directions at `g[at]` (armPose.ts); without a frame only the hand is put back to rest. */
  private gesture(g: number[] | null, at: number, s: -1 | 1, upper: THREE.Object3D | null, lower: THREE.Object3D | null, hand: THREE.Object3D | null, show = 0) {
    hand?.quaternion.identity()
    if (!g || !upper || !lower || !hand) return
    const q = armPose(g, at, s, lower.position, hand.position, this.v.xz, show)
    upper.quaternion.copy(q.upper)
    lower.quaternion.copy(q.lower)
    hand.quaternion.copy(q.hand)
  }

  nudge(sx: number, sy: number) {
    this.shift.push(sx, sy)
  }

  /**
   * The character's look3d: expression choices (mood splits are redone for the chosen expressions), light, outline,
   * shadow, camera, spring values and collider size. Applied live; colliders always from the model's own radii.
   */
  setLook(look: Look3d) {
    const v = this.v
    // The clothes are fitted to what is shown and shaded now: everything below works on the model's own meshes.
    const fit = (l: Look3d) => JSON.stringify([l.cloth, l.hidden, l.smooth])
    if (look.cloth ? fit(look) !== fit(this.settings) : this.settings.cloth) {
      this.undress()
      this.clothSince = performance.now()
    }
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
    showParts(v, look.hidden)
    // Under the feet, wherever the model stands (not every plain glTF model has its feet at 0).
    v.shadow.scale.setScalar(Math.max(0.5, v.box.max.x - v.box.min.x))
    v.shadow.position.y = v.box.min.y + 0.002
    // The key light shines from its direction onto the figure: its shadow camera fits the figure's box.
    const level = shadowLevel(look)
    const shadowType = v.renderer.shadowMap.type
    const sf = shadowFrustum(v.box.min.toArray(), v.box.max.toArray(), l.key.position, undefined, this.gfx.shadowMap)
    const key = v.lights.key
    key.castShadow = level > 0 && !!sf
    v.renderer.shadowMap.enabled = key.castShadow
    if (sf) {
      key.position.set(...(sf.position as Vec3))
      key.target.position.set(...(sf.target as Vec3))
      key.target.updateMatrixWorld()
      Object.assign(key.shadow.camera, { left: sf.left, right: sf.right, bottom: sf.bottom, top: sf.top, near: sf.near, far: sf.far })
      key.shadow.camera.updateProjectionMatrix()
      this.normalBias = sf.normalBias
      if (this.gfx.hardeningShadows) setPcss(key)
      else Object.assign(key.shadow, SHADOW_SOFTNESS)
      v.renderer.shadowMap.type = this.gfx.hardeningShadows ? THREE.BasicShadowMap : THREE.PCFShadowMap
    }
    key.shadow.intensity = level
    v.lights.ambient.color.setHex(l.ambient.color)
    v.lights.ambient.intensity = l.ambient.intensity
    const floor = this.gfx.groundShadow && key.castShadow && look.lightElevation >= FLOOR_MIN_ELEVATION
    v.shadow.visible = level > 0 && !floor
    v.shadow.material.opacity = level
    v.floor.mesh.visible = floor
    if (floor && sf) {
      const reach = FLOOR_REACH * (v.box.max.y - v.box.min.y)
      v.floor.mesh.scale.setScalar(reach)
      v.floor.mesh.position.y = v.shadow.position.y
      v.floor.spread.set(reach / (sf.right - sf.left), reach / (sf.top - sf.bottom))
    }
    for (const c of v.colliders) c.shape.radius = colliderRadius(c.radius, look.colliderRadius)
    this.applySprings()
    this.smooth(look.smooth)
    // After the smooth shading, which gives a model without normals the ones this goes by.
    const parts = v.parts.map((p) => +p.meshes.some((m) => m.layers.mask)).join('')
    if (parts !== this.sunkFor) {
      this.sunkFor = parts
      sinkSkin(v, this.rest)
    }
    const { skinGlow, hairHighlight, animeLook } = this.gfx
    const skinHairKey = skinGlow || hairHighlight ? [skinGlow > 0, hairHighlight > 0, animeLook].join() : ''
    if (skinHairKey !== this.skinHairKey) {
      this.skinHair?.restore()
      this.skinHair = null
    }
    // After the smooth shading, which gives a model without normals the ones its outlines need.
    if (!this.gfx.animeLook) {
      this.toon?.restore()
      this.toon = null
    } else if (v.skeleton) this.toon ??= new Toon(v.parts.flatMap((p) => p.meshes))
    // three.js compiles the materials in the scene again for another shadow type, not the ones the anime look has put aside.
    if (shadowType !== v.renderer.shadowMap.type) for (const m of this.toon?.originals ?? []) m.needsUpdate = true
    if (skinHairKey) (this.skinHair ??= new SkinHair(v.parts.flatMap((p) => p.meshes), { skin: skinGlow > 0, hair: hairHighlight > 0 })).set(skinGlow, hairHighlight)
    this.skinHairKey = skinHairKey
    for (const m of this.outlines) m.visible = look.outline
    if (this.ro) this.resize()
  }

  /**
   * Smooth shading at `crease` degrees (smoothNormals.creasedNormals; 0: the model's own normals, kept on the geometry
   * the first time). Plain glTF models only, MAX_SMOOTH_TRIANGLES in all shown parts; the normals are rewritten in
   * place, and only of geometries that do not have this angle yet (a part switched on gets it then).
   */
  private smooth(crease: number) {
    let budget = MAX_SMOOTH_TRIANGLES
    const shown = new Set(this.v.parts.flatMap((p) => p.meshes).filter((m) => m.layers.mask).map((m) => m.geometry))
    for (const g of this.v.smoothable) {
      if (!shown.has(g)) continue
      const pos = g.attributes.position
      const tris = Math.floor((g.index ? g.index.count : pos.count) / 3)
      if (tris > budget) continue
      budget -= tris
      if ((g.userData.crease ?? 0) === crease) continue
      g.userData.crease = crease
      if (!g.attributes.normal) g.computeVertexNormals()
      let nrm = g.attributes.normal as THREE.BufferAttribute
      if ((nrm as unknown as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute || !(nrm.array instanceof Float32Array) || nrm.itemSize !== 3) {
        const a = new Float32Array(pos.count * 3)
        for (let i = 0; i < a.length; i++) a[i] = nrm.getComponent(Math.floor(i / 3), i % 3)
        g.setAttribute('normal', (nrm = new THREE.BufferAttribute(a, 3)))
      }
      const own = (g.userData.ownNormal ??= new Float32Array(nrm.array as Float32Array)) as Float32Array
      if (crease > 0) {
        const p = new Float32Array(pos.count * 3)
        for (let i = 0; i < pos.count; i++) p.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3)
        ;(nrm.array as Float32Array).set(creasedNormals(p, g.index?.array ?? null, crease, own))
      } else (nrm.array as Float32Array).set(own)
      nrm.needsUpdate = true
    }
  }

  private get outlines() {
    return this.toon?.outlines ?? this.v.outlines
  }

  /** The model's expression names (for the editor's choices) and whether it turns its eyes with lookAt. */
  get expressions() {
    return { names: this.v.names, lookAt: !!this.v.vrm.lookAt }
  }

  /** For the editor: the parts that can be switched off; outlines exist (MToon, or the anime look is on) and spring bones; a plain glTF model's skeleton and missing essential bones; a head bone; the bone chains found by name; the zone kinds whose bone is missing. */
  get traits() {
    return {
      outline: this.outlines.length > 0,
      springs: this.v.springs.length > 0 || this.v.soft.size > 0,
      missingBones: this.v.missingBones,
      skeleton: this.v.skeleton,
      head: !!this.v.vrm.humanoid.getRawBoneNode('head'),
      parts: this.v.parts as Part[],
      chains: this.v.swing.found.map(({ kind, name }) => ({ kind, name })),
      noAnchor: (Object.keys(this.v.swing.anchors) as SwingKind[]).filter((k) => !this.v.swing.anchors[k]),
    }
  }

  /** For the editor: the names of the materials Skin glow and Hair highlight recognise, and how many there are in all. */
  get recognised() {
    const all = [...lookUp(this.v.parts.flatMap((p) => p.meshes))]
    const of = (kind: string) => all.filter(([, k]) => k === kind).map(([m]) => m.name || '(unnamed)')
    return { skin: of('skin'), hair: of('hair'), all: all.length }
  }

  /**
   * Editor: the model surface under the client point (x, y) with the face at rest, or null (nothing hit, no head):
   * head-local (look3d.face) or, for a swing zone, where that skin is at rest in the model's own space.
   */
  pick(x: number, y: number, zone = false): Vec3 | null {
    const head = this.v.vrm.humanoid.getRawBoneNode('head')
    const r = this.v.renderer.domElement.getBoundingClientRect()
    if (!(head || zone) || !r.width || !r.height) return null
    const ray = new THREE.Raycaster()
    ray.setFromCamera(new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, 1 - ((y - r.top) / r.height) * 2), this.v.camera)
    const hit = withoutMorphs(this.v.vrm.scene, () => ray.intersectObject(this.v.vrm.scene, true)[0])
    if (!hit || !zone) return hit && head ? (head.worldToLocal(hit.point.clone()).toArray() as Vec3) : null
    const rest = this.v.swing.rest!()
    const part = rest.meshes.find((m) => m.mesh === hit.object)
    if (!part || !hit.face) return null
    const corners = [hit.face.a, hit.face.b, hit.face.c]
    // A corner made by the lip cut has no place at rest of its own: not a spot for a zone.
    if (corners.some((i) => i >= part.count)) return null
    const [a, b, c] = corners.map((i) => part.mesh.getVertexPosition(i, new THREE.Vector3()).applyMatrix4(part.mesh.matrixWorld))
    const bary = THREE.Triangle.getBarycoord(hit.point, a, b, c, new THREE.Vector3())
    if (!bary) return null
    const p = new THREE.Vector3()
    corners.forEach((i, k) => p.addScaledVector(new THREE.Vector3().fromArray(rest.surface.points, (part.start + i) * 3), bary.getComponent(k)))
    return p.toArray() as Vec3
  }

  /** Editor: turns the view around the figure, degrees (0: from the front), to reach a tail or the hair at the back. */
  turn(deg: number) {
    this.yaw = THREE.MathUtils.degToRad(deg)
    this.resize()
  }

  /** Editor: the zone on the other side of the figure. */
  mirror(z: SwingZone): SwingZone {
    const anchor = this.v.swing.anchors[z.kind]
    const middle = anchor ? new THREE.Vector3().setFromMatrixPosition(anchor.inv.clone().invert()).x : 0
    const flip = ([x, y, d]: Vec3): Vec3 => [2 * middle - x, y, d]
    return { ...z, root: flip(z.root), tip: flip(z.tip) }
  }

  /** Editor: colours the skin that swings with the zone, the stronger the more it follows; null: none. Returns how many vertices that are. */
  tint(z: SwingZone | null): number {
    for (const m of this.tinted) {
      m.removeFromParent()
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
    this.tinted = []
    const rest = z && this.v.swing.anchors[z.kind] ? this.v.swing.rest!() : null
    const shape = rest && zoneShape(rest.surface, z!, rest.height)
    if (!shape) return 0
    const weight = new Map(shape.vertices.map((v, i) => [v, shape.weight[i]]))
    for (const { mesh, start, count } of rest.meshes) {
      // Its own small copy of the skin: geometries that share attributes cannot be freed one by one.
      const used = new Map<number, number>()
      const index: number[] = []
      for (let t = 0; t < rest.tris.length; t += 3) {
        const tri = [rest.tris[t], rest.tris[t + 1], rest.tris[t + 2]]
        if (tri[0] < start || tri[0] >= start + count || !tri.some((v) => weight.has(v))) continue
        for (const v of tri) {
          if (!used.has(v)) used.set(v, used.size)
          index.push(used.get(v)!)
        }
      }
      if (!index.length) continue
      const geo = new THREE.BufferGeometry()
      for (const name of ['position', 'skinIndex', 'skinWeight']) {
        const a = mesh.geometry.attributes[name]
        const out = new THREE.Float32BufferAttribute(new Float32Array(used.size * a.itemSize), a.itemSize)
        for (const [v, i] of used) for (let c = 0; c < a.itemSize; c++) out.setComponent(i, c, a.getComponent(v - start, c))
        geo.setAttribute(name, out)
      }
      geo.setAttribute('color', new THREE.Float32BufferAttribute([...used.keys()].flatMap((v) => [0, 0.8, 1, 0.75 * (weight.get(v) ?? 0)]), 4))
      geo.setIndex(index)
      const m = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }))
      m.renderOrder = 998
      mesh.add(m)
      m.updateMatrixWorld(true)
      m.bind(mesh.skeleton, mesh.bindMatrix)
      m.frustumCulled = false
      m.layers.mask = mesh.layers.mask
      m.raycast = () => {}
      this.tinted.push(m)
    }
    return shape.vertices.length
  }

  /** Editor: dots at the face landmarks (`on` null) and at the ends of the swing zones, on top of the model and moving with their bone; `active` is highlighted. */
  showMarkers(marks: readonly { id: string; p: Vec3; on: SwingKind | null }[], active: string | null, visible: boolean) {
    for (const d of this.dots) d.removeFromParent()
    this.dots = []
    if (!visible) return
    const head = this.v.vrm.humanoid.getRawBoneNode('head')
    const dot = (c: number) => new THREE.MeshBasicMaterial({ color: c, depthTest: false, transparent: true, opacity: 0.9 })
    this.dotLook ??= { geo: new THREE.SphereGeometry(1, 12, 8), idle: dot(0xff7a00), active: dot(0xffffff) }
    for (const { id, p, on } of marks) {
      const anchor = on && this.v.swing.anchors[on]
      const bone = on ? anchor?.bone : head
      if (!bone) continue
      const m = new THREE.Mesh(this.dotLook.geo, id === active ? this.dotLook.active : this.dotLook.idle)
      m.position.set(...p)
      if (anchor) m.position.applyMatrix4(anchor.inv)
      // About 6 mm in the scene, whatever the model's units.
      m.scale.setScalar(0.006 / Math.max(1e-9, bone.getWorldScale(new THREE.Vector3()).x))
      m.renderOrder = 999
      m.userData.id = id
      // Clicks go through to the model.
      m.raycast = () => {}
      bone.add(m)
      this.dots.push(m)
    }
  }

  /** Editor: the marker whose dot is within `px` of the client point, or null. */
  markerAt(x: number, y: number, px = 12): string | null {
    const r = this.v.renderer.domElement.getBoundingClientRect()
    let best: string | null = null
    let near = px
    for (const m of this.dots) {
      const s = m.getWorldPosition(new THREE.Vector3()).project(this.v.camera)
      const d = Math.hypot(r.left + ((s.x + 1) / 2) * r.width - x, r.top + ((1 - s.y) / 2) * r.height - y)
      if (d < near) [best, near] = [m.userData.id as string, d]
    }
    return best
  }

  /** The view as it is now as a PNG of at most `side` px per side (markers and the coloured zone left out), or null if it cannot be encoded. */
  snapshot(side = THUMB_SIZE): Promise<Blob | null> {
    const marks = [...this.dots, ...this.tinted]
    for (const m of marks) m.visible = false
    this.draw()
    for (const m of marks) m.visible = true
    // Copied right after rendering: the WebGL canvas keeps no drawing buffer once the frame is shown.
    const src = this.v.renderer.domElement
    const out = document.createElement('canvas')
    ;[out.width, out.height] = fitSide(src.width, src.height, side)
    out.getContext('2d')?.drawImage(src, 0, 0, out.width, out.height)
    return new Promise((done) => out.toBlob(done, 'image/png'))
  }

  /** The global spring sliders (percent, 100 = the model's own); a character's own values (look3d `springs`) win. */
  springs(stiffness: number, damping: number) {
    this.globalSprings = { stiffness, damping }
    this.applySprings()
  }

  /** The global "Cloth-Simulation" switch of the Graphics menu. */
  clothes(on: boolean) {
    this.clothOn = on
  }

  /** Applied live, always from the model's values. */
  private applySprings() {
    const { stiffness, damping } = this.settings.springs ?? this.globalSprings
    for (const s of this.v.springs) Object.assign(s.joint.settings, scaleSpring(s.stiffness, s.dragForce, stiffness, damping))
    this.v.soft.springs(stiffness, damping)
  }

  destroy() {
    this.undress()
    this.ro.disconnect()
    this.themed.disconnect()
    this.post?.dispose()
    this.skinHair?.restore()
    // The model's own materials are freed with the scene.
    this.toon?.restore()
    this.v.renderer.domElement.removeEventListener('webglcontextrestored', this.relight)
    release(this.v.renderer, this.v.scene)
  }
}

/**
 * A preview image of a 3D character that has none: the model with the character's `look` (thumbLook: head and shoulders)
 * rendered once in its rest pose with a neutral face, THUMB_SIZE px square on a transparent background, in a hidden
 * host that is removed again with all GL resources, and the essential bones the model lacks (`missingBones`, for the
 * import notice). Null when the model cannot be shown (no WebGL, software rendering, a load error), `png` null when
 * only the image failed: the caller keeps the placeholder.
 */
export async function modelThumbnail(bytes: () => Promise<ArrayBuffer>, look: Look3d): Promise<{ png: Blob | null; missingBones: HumanBone[] } | null> {
  const host = document.createElement('div')
  host.style.cssText = `position:fixed;left:-${4 * THUMB_SIZE}px;top:0;width:${THUMB_SIZE}px;height:${THUMB_SIZE}px;pointer-events:none`
  host.setAttribute('aria-hidden', 'true')
  document.body.append(host)
  let p: VrmPuppet | null = null
  try {
    const v = await loadVrm(bytes, look)
    p = new VrmPuppet(host, v, false, '', thumbLook(look, v.box.min.y, v.box.max.y, v.headY))
    p.frame(REST, 0)
    return { png: await p.snapshot(THUMB_SIZE), missingBones: v.missingBones }
  } catch {
    return null
  } finally {
    p?.destroy()
    host.remove()
  }
}
