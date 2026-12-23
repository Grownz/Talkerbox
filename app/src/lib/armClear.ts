// Keeps the gesture clips out of the figure's own body: the clips come from another body, so each model measures its
// torso (with clothes) and arms from its skin once, and every frame's arm directions are bent around it.
// Pure (three.js maths only), unit-tested in node (tests/armClear.test.ts). World metres, the figure facing +z.
import { Vector3, type Object3D, type SkinnedMesh } from 'three'
import type { VRM } from '@pixiv/three-vrm'
import type { HumanBone } from './humanoidMap.ts'

/** Height slices of the body and directions around its upright axis. */
const ROWS = 48
const SECTORS = 24
/** Share of a cell's skin its radius takes in: stray vertices do not count. */
const COVER = 0.95
/** Air left between arm and body, metres. */
const GAP = 0.008
const SKIN_SAMPLES = 40_000

export interface Arm {
  shoulder: Vector3
  /** Lengths of upper arm, forearm and hand (wrist to finger tips). */
  upper: number
  fore: number
  hand: number
  /** Thickness around the bones, sleeves included. */
  radius: number
}
export interface Body {
  x: number
  z: number
  bottom: number
  step: number
  /** ROWS x SECTORS distances from the axis to the skin; 0 = nothing there. */
  radius: Float32Array
  /** Right, left (the order of a gesture frame). */
  arms: [Arm, Arm]
}

const angle = (x: number, z: number) => ((Math.atan2(x, z) / (2 * Math.PI) + 1) % 1) * SECTORS

/** The body's outline from skin points: per slice and direction how far the skin reaches from the axis at (x, z). */
export function outline(points: readonly Vector3[], x: number, z: number): Pick<Body, 'x' | 'z' | 'bottom' | 'step' | 'radius'> {
  let [lo, hi] = [Infinity, -Infinity]
  for (const p of points) [lo, hi] = [Math.min(lo, p.y), Math.max(hi, p.y)]
  const step = (hi - lo) / ROWS || 1
  const cells: number[][] = Array.from({ length: ROWS * SECTORS }, () => [])
  for (const p of points) {
    const row = Math.min(ROWS - 1, Math.floor((p.y - lo) / step))
    cells[row * SECTORS + (Math.round(angle(p.x - x, p.z - z)) % SECTORS)].push(Math.hypot(p.x - x, p.z - z))
  }
  const radius = Float32Array.from(cells, (c) => (c.length ? c.sort((a, b) => a - b)[Math.floor(COVER * (c.length - 1))] : 0))
  // Coarse meshes leave cells empty: between two filled ones of a row or column they are bridged.
  const bridge = (at: (i: number) => number, n: number, wrap: boolean) => {
    const known = Array.from({ length: n }, (_, i) => i).filter((i) => radius[at(i)] > 0)
    if (known.length < 2) return
    for (let k = 0; k < known.length - (wrap ? 0 : 1); k++) {
      const a = known[k]
      const b = k + 1 < known.length ? known[k + 1] : known[0] + n
      for (let i = a + 1; i < b; i++) radius[at(i % n)] = radius[at(a)] + ((radius[at(b % n)] - radius[at(a)]) * (i - a)) / (b - a)
    }
  }
  for (let s = 0; s < SECTORS; s++) bridge((r) => r * SECTORS + s, ROWS, false)
  for (let r = 0; r < ROWS; r++) bridge((s) => r * SECTORS + s, SECTORS, true)
  return { x, z, bottom: lo, step, radius }
}

/** How far the body reaches from its axis at the height and in the direction of `p`, blended between cells. */
function reach(b: Body, p: Vector3): number {
  const row = (p.y - b.bottom) / b.step - 0.5
  if (row < -1 || row > ROWS) return 0
  const s = angle(p.x - b.x, p.z - b.z)
  const [r0, s0] = [Math.floor(row), Math.floor(s)]
  const at = (r: number, k: number) => (r < 0 || r >= ROWS ? 0 : b.radius[r * SECTORS + (k % SECTORS)])
  const mix = (u: number, v: number, t: number) => u + (v - u) * t
  return mix(mix(at(r0, s0), at(r0, s0 + 1), s - s0), mix(at(r0 + 1, s0), at(r0 + 1, s0 + 1), s - s0), row - r0)
}

/**
 * How far `p` (something of `thick` radius on the side `side`) has to move to be outside the body: away from the axis
 * and forwards, never to the back, where a gesture does not belong. Forwards too, because an arm aimed straight at the
 * axis would only slide along itself.
 */
export function push(b: Body, p: Vector3, thick: number, side: -1 | 1): Vector3 {
  const q = new Vector3(p.x, p.y, Math.max(p.z, b.z))
  const r = reach(b, q)
  const [x, z] = [q.x - b.x, q.z - b.z]
  const d = Math.hypot(x, z)
  const room = r + thick + GAP
  if (r <= 0 || d >= room) return new Vector3()
  const away = new Vector3(d > 1e-6 ? x / d : side, 0, (d > 1e-6 ? z / d : 0) + 1).normalize()
  // Along `away` to the circle of radius `room`.
  const towards = x * away.x + z * away.z
  return q.addScaledVector(away, Math.sqrt(towards * towards - d * d + room * room) - towards).sub(p)
}

/** Points of the arm that must stay outside: how far along the forearm and hand, from the elbow (0) to the finger tips (2). */
const ALONG = [0.35, 0.65, 1, 1.5, 2]

/** The frame `g` (gesturePlayer.ts) with both arms bent out of the body and the right forearm in front of the left one. */
export function clearArms(b: Body, g: readonly number[]): number[] {
  const out = [...g]
  const arms = b.arms.map((arm, i) => {
    const side = i ? 1 : -1
    const u = new Vector3(g[i * 6], g[i * 6 + 1], g[i * 6 + 2]).normalize()
    const f = new Vector3(g[i * 6 + 3], g[i * 6 + 4], g[i * 6 + 5]).normalize()
    const elbow = () => arm.shoulder.clone().addScaledVector(u, arm.upper)
    for (let n = 0; n < 4; n++) {
      // The elbow first: it turns the upper arm, the rest only the forearm.
      const e = elbow()
      u.copy(e.add(push(b, e, arm.radius, side)).sub(arm.shoulder)).normalize()
      for (const t of ALONG) {
        const e = elbow()
        const length = t <= 1 ? t * arm.fore : arm.fore + (t - 1) * arm.hand
        const p = e.clone().addScaledVector(f, length)
        // The part nearer to the elbow moves less when the forearm turns, so it asks for a bigger turn.
        const move = push(b, p, arm.radius, side)
        if (move.lengthSq()) f.multiplyScalar(length).add(move).normalize()
      }
    }
    return { u, f, arm, elbow: elbow() }
  })
  // Crossed forearms: the right one goes in front of the left one.
  const [r, l] = arms
  let need = 0
  let along = 1
  for (const t of [0.3, 0.5, 0.7, 0.85, 1]) {
    const p = r.elbow.clone().addScaledVector(r.f, t * r.arm.fore)
    for (const s of [0.3, 0.5, 0.7, 0.85, 1]) {
      const q = l.elbow.clone().addScaledVector(l.f, s * l.arm.fore)
      const flat = Math.hypot(p.x - q.x, p.y - q.y)
      const room = r.arm.radius + l.arm.radius
      const gap = q.z + Math.sqrt(Math.max(0, room * room - flat * flat)) - p.z
      if (flat < room && gap > need) [need, along] = [gap, t]
    }
  }
  if (need > 0) r.f.multiplyScalar(along * r.arm.fore).add(new Vector3(0, 0, need)).normalize()
  arms.forEach(({ u, f }, i) => out.splice(i * 6, 6, u.x, u.y, u.z, f.x, f.y, f.z))
  return out
}

const TORSO = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg'] as const
/**
 * Non-humanoid joints below these count as body too (skirts, coats, breasts). Below the head they are hair: what does
 * not swing is in the way like the body, what swings gives way to the arms (hairColliders.ts).
 */
const CARRIERS: readonly string[] = ['hips', 'spine', 'chest', 'upperChest', 'leftUpperLeg', 'rightUpperLeg']

/**
 * The body of a figure standing in its rest pose (arms down, matrices current) from its visible skin; null without
 * the arm bones or without skin on the torso.
 */
export function measureBody(vrm: Pick<VRM, 'humanoid' | 'scene' | 'springBoneManager'>): Body | null {
  const swinging = new Set<Object3D>([...(vrm.springBoneManager?.joints ?? [])].map((j) => j.bone))
  const raw = (n: HumanBone) => vrm.humanoid.getRawBoneNode(n)
  const at = (o: Object3D) => o.getWorldPosition(new Vector3())
  const names = new Map<Object3D, HumanBone>()
  for (const n of Object.keys(vrm.humanoid.humanBones) as HumanBone[]) {
    const o = raw(n)
    if (o) names.set(o, n)
  }
  const sides = (['right', 'left'] as const).map((s) => ({ bones: [`${s}UpperArm`, `${s}LowerArm`, `${s}Hand`] as const, nodes: [raw(`${s}UpperArm`), raw(`${s}LowerArm`), raw(`${s}Hand`)], thick: [] as number[], tip: 0 }))
  if (sides.some((s) => s.nodes.some((n) => !n))) return null
  const joints = sides.map((s) => s.nodes.map((n) => at(n!)))

  /** The part a joint's skin belongs to: a torso bone, an arm segment (side, 0..2) or nothing that matters. */
  const partOf = (joint: Object3D): 'torso' | [number, number] | null => {
    for (let o: Object3D | null = joint; o; o = o.parent) {
      const name = names.get(o)
      if (!name) continue
      for (const [i, side] of sides.entries()) {
        const seg = (side.bones as readonly string[]).indexOf(name)
        if (seg >= 0) return [i, seg]
        // Fingers hang on the hand.
        if (name.startsWith(i ? 'left' : 'right') && /Thumb|Index|Middle|Ring|Little/.test(name)) return [i, 2]
      }
      if (o === joint) return (TORSO as readonly string[]).includes(name) ? 'torso' : null
      return CARRIERS.includes(name) || (name === 'head' && !swinging.has(joint)) ? 'torso' : null
    }
    return null
  }

  const torso: Vector3[] = []
  const p = new Vector3()
  vrm.scene.traverseVisible((o) => {
    const m = o as SkinnedMesh
    if (!m.isSkinnedMesh) return
    const { position, skinIndex, skinWeight } = m.geometry.attributes
    const parts = m.skeleton.bones.map(partOf)
    for (let i = 0, step = Math.max(1, Math.floor(position.count / SKIN_SAMPLES)); i < position.count; i += step) {
      let best = 0
      for (let c = 1; c < 4; c++) if (skinWeight.getComponent(i, c) > skinWeight.getComponent(i, best)) best = c
      const part = parts[skinIndex.getComponent(i, best)]
      if (!part) continue
      m.getVertexPosition(i, p).applyMatrix4(m.matrixWorld)
      if (part === 'torso') {
        torso.push(p.clone())
        continue
      }
      const [i2, seg] = part
      const [from, to] = [joints[i2][Math.min(seg, 1)], joints[i2][Math.min(seg, 1) + 1]]
      if (seg === 2) sides[i2].tip = Math.max(sides[i2].tip, p.distanceTo(joints[i2][2]))
      else {
        const line = to.clone().sub(from).normalize()
        const rel = p.clone().sub(from)
        sides[i2].thick.push(rel.addScaledVector(line, -rel.dot(line)).length())
      }
    }
  })
  if (!torso.length) return null
  const arms = sides.map((s, i) => {
    const [shoulder, elbow, wrist] = joints[i]
    const fore = elbow.distanceTo(wrist)
    s.thick.sort((a, b) => a - b)
    const thick = s.thick[Math.floor(0.75 * (s.thick.length - 1))] ?? 0.12 * fore
    return {
      shoulder,
      upper: shoulder.distanceTo(elbow),
      fore,
      hand: Math.min(0.8 * fore, s.tip || 0.6 * fore),
      // Wide sleeves must not push the whole arm away from the body.
      radius: Math.min(0.22 * fore, thick),
    }
  }) as [Arm, Arm]
  const hips = raw('hips')
  const axis = hips ? at(hips) : arms[0].shoulder.clone().add(arms[1].shoulder).multiplyScalar(0.5)
  return { ...outline(torso, axis.x, axis.z), arms }
}
