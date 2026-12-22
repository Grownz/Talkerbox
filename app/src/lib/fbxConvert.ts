// FBX import, second step (the first and last are Rust's, src-tauri/src/fbx.rs): the checked FBX file is read by
// three.js's FBXLoader, which resolves FBX's scene graph (pre/post rotations, pivots, skin clusters, blend shapes), and
// written back as a binary glTF that Rust completes with the textures and checks like any glTF model. Runs in the main
// window only and is loaded on demand (api.ts). No textures are loaded here: Rust reads and converts them and fbx.rs
// `finish` puts them into the model by the FBX texture ids each material names (`TEXTURE_KEY`).
import * as THREE from 'three'
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js'
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { resolveHumanoid, type HumanBone } from './humanoidMap.ts'
import { shapeHumanoid } from './humanoidShape.ts'

/** `fbx::TEXTURE_KEY` in src-tauri/src/fbx.rs: a material's base colour and normal texture as FBX object ids. */
export const TEXTURE_KEY = 'talkerboxTextures'

/**
 * Morph target names without a blend shape node's prefix (Maya writes `blendShape1.jawOpen`), so the expression
 * choices can match them; a name stays as it is where the short form would clash with another one of the mesh.
 */
export function shortMorphNames(names: readonly string[]): string[] {
  const short = names.map((n) => n.slice(n.lastIndexOf('.') + 1) || n)
  return short.map((s, i) => (short.indexOf(s) === short.lastIndexOf(s) && (s === names[i] || !names.includes(s)) ? s : names[i]))
}

/** The axis (±x, ±y or ±z) closest to `v`. */
function nearestAxis(v: THREE.Vector3): THREE.Vector3 {
  const a = [v.x, v.y, v.z].map(Math.abs)
  const i = a.indexOf(Math.max(...a))
  return new THREE.Vector3().setComponent(i, Math.sign(v.getComponent(i)) || 1)
}

/**
 * Turn and scale for the figure under `root` (world positions as FBXLoader placed them): FBX units (centimetres
 * unless the file says otherwise) become metres, the axis nearest to hips-to-head turns to +y and the one nearest to
 * its right-to-left shoulder line to +x, so it stands up and faces +z like the other formats. Only quarter turns:
 * a figure that leans a little keeps its lean. The bones come from their names, else from the skeleton's shape (which
 * takes +x as the figure's left, so it only stands such a figure up); without them nothing is turned.
 */
export function placement(root: THREE.Object3D, unitScaleFactor: number): { scale: number; turn: THREE.Quaternion } {
  root.updateMatrixWorld(true)
  const bones: THREE.Object3D[] = []
  root.traverse((o) => void ((o as THREE.Bone).isBone && bones.push(o)))
  const names = resolveHumanoid(bones.map((o) => o.name))
  const map: Partial<Record<HumanBone, THREE.Object3D>> = {}
  for (const [b, n] of Object.entries(names)) map[b as HumanBone] = bones.find((o) => o.name === n)
  const key: HumanBone[] = ['hips', 'head', 'leftUpperArm', 'rightUpperArm']
  if (key.some((b) => !map[b])) {
    // Names that say nothing (auto-riggers): the bones from the skeleton's shape (humanoidShape.ts).
    const g = shapeHumanoid(bones.map((o) => ({ parent: bones.indexOf(o.parent!), pos: o.getWorldPosition(new THREE.Vector3()).toArray() })))
    if (g) for (const b of key) map[b] = g.bones[b] === undefined ? undefined : bones[g.bones[b]!]
  }
  const at = (b: HumanBone) => map[b]?.getWorldPosition(new THREE.Vector3()) ?? null
  const turn = new THREE.Quaternion()
  const [hips, head, left, right] = [at('hips'), at('head'), at('leftUpperArm'), at('rightUpperArm')]
  if (hips && head && head.distanceTo(hips) > 0) turn.setFromUnitVectors(nearestAxis(head.sub(hips)), new THREE.Vector3(0, 1, 0))
  if (left && right) {
    const side = left.sub(right).applyQuaternion(turn).setY(0)
    if (side.lengthSq() > 0) turn.premultiply(new THREE.Quaternion().setFromUnitVectors(nearestAxis(side), new THREE.Vector3(1, 0, 0)))
  }
  return { scale: (unitScaleFactor > 0 && Number.isFinite(unitScaleFactor) ? unitScaleFactor : 1) / 100, turn }
}

/** At most this many places per grid cell are averaged, so a very dense mesh does not take quadratic time. */
const MAX_CELL = 32
/** Grid cells per axis: their number fits a double exactly; what lies beyond shares the last one. */
const CELLS = 2 ** 17

/**
 * Gives vertices that lie at (nearly) the same spot the average of their skin weights. Models cut into texture shells
 * have one vertex per shell along every seam; with different weights the shells part when a bone turns (the relaxed
 * arms) and show dark gaps. Neighbours within `radius` of a vertex are averaged (the catgirl models of catcar-mods use
 * 0.006 m on a figure of about 1.7 m; MAX_CELL places per cell); the four strongest influences are kept and
 * renormalised. Vertices at exactly one place always get the same weights.
 */
export function weldSkinWeights(geometry: THREE.BufferGeometry, radius: number): void {
  const pos = geometry.getAttribute('position')
  const idx = geometry.getAttribute('skinIndex')
  const wgt = geometry.getAttribute('skinWeight')
  if (!pos || !idx || !wgt || !(radius > 0)) return
  // The places: vertices at exactly one position, with the sum of their weights per bone.
  const places: { p: number[]; vertices: number[]; sum: Map<number, number> }[] = []
  const byPos = new Map<string, number>()
  const min = [Infinity, Infinity, Infinity]
  for (let i = 0; i < pos.count; i++) {
    const p = [pos.getX(i), pos.getY(i), pos.getZ(i)]
    // A broken vertex (NaN) keeps its weights.
    if (!p.every(Number.isFinite)) continue
    const k = p.join()
    let at = byPos.get(k)
    if (at === undefined) {
      byPos.set(k, (at = places.length))
      places.push({ p, vertices: [], sum: new Map() })
      p.forEach((v, c) => (min[c] = Math.min(min[c], v)))
    }
    const { vertices, sum } = places[at]
    vertices.push(i)
    for (let c = 0; c < 4; c++) {
      const w = wgt.getComponent(i, c)
      if (w > 0) sum.set(idx.getComponent(i, c), (sum.get(idx.getComponent(i, c)) ?? 0) + w)
    }
  }
  const cell = (v: number, c: number) => Math.min(CELLS - 3, Math.floor((v - min[c]) / radius)) + 1
  const key = (x: number, y: number, z: number) => (x * CELLS + y) * CELLS + z
  const grid = new Map<number, number[]>()
  places.forEach(({ p }, i) => {
    const k = key(cell(p[0], 0), cell(p[1], 1), cell(p[2], 2))
    const l = grid.get(k)
    if (!l) grid.set(k, [i])
    else if (l.length < MAX_CELL) l.push(i)
  })
  const outIdx = new Float32Array(pos.count * 4)
  const outWgt = new Float32Array(pos.count * 4)
  for (let i = 0; i < pos.count * 4; i++) {
    outIdx[i] = idx.getComponent(Math.floor(i / 4), i % 4)
    outWgt[i] = wgt.getComponent(Math.floor(i / 4), i % 4)
  }
  const r2 = radius * radius
  places.forEach(({ p, vertices, sum: own }, i) => {
    const sum = new Map(own)
    const [cx, cy, cz] = p.map(cell)
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const j of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            const q = places[j].p
            if (j === i || (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 > r2) continue
            for (const [bone, w] of places[j].sum) sum.set(bone, (sum.get(bone) ?? 0) + w)
          }
    const top = [...sum].sort((a, b) => b[1] - a[1]).slice(0, 4)
    const total = top.reduce((a, [, w]) => a + w, 0)
    if (!(total > 0)) return
    for (const v of vertices)
      for (let c = 0; c < 4; c++) {
        outIdx[v * 4 + c] = top[c]?.[0] ?? 0
        outWgt[v * 4 + c] = (top[c]?.[1] ?? 0) / total
      }
  })
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(outIdx, 4))
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(outWgt, 4))
}

/** Size (diagonal) of the space the bones under `root` take up, 0 without two of them: unlike a mesh's bounds, a stray vertex does not stretch it. */
export function skeletonSize(root: THREE.Object3D): number {
  root.updateMatrixWorld(true)
  const box = new THREE.Box3()
  const at = new THREE.Vector3()
  root.traverse((o) => {
    if ((o as THREE.Bone).isBone && Number.isFinite(at.setFromMatrixPosition(o.matrixWorld).x + at.y + at.z)) box.expandByPoint(at)
  })
  return box.isEmpty() ? 0 : box.getSize(at).length()
}

/**
 * The FBX file as a binary glTF: skinned meshes with their skeleton and blend shapes (morph targets), materials as
 * PBR materials (colour, opacity, drawn on both sides so a shell that opens in motion shows cloth, not the inside; no emission, so no glow where an exporter wrote white emissive colour) that
 * name their textures for Rust, no lights, cameras or animation clips. Throws what FBXLoader throws for files it
 * cannot read.
 */
export async function fbxToGlb(fbx: ArrayBuffer): Promise<ArrayBuffer> {
  const manager = new THREE.LoadingManager()
  // Textures come from Rust: nothing is fetched or decoded; the blob URLs FBXLoader makes for embedded images are freed.
  const noTexture = {
    path: '',
    setPath() {
      return this
    },
    load(url: string) {
      if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      return new THREE.Texture()
    },
  }
  manager.addHandler(/./, noTexture as unknown as THREE.Loader)
  const group = new FBXLoader(manager).parse(fbx, '')
  const unit = Number(group.userData.unitScaleFactor ?? 1)
  const dropped: THREE.Object3D[] = []
  const materials = new Map<THREE.Material, THREE.MeshStandardMaterial>()
  const standard = (m: THREE.Material) => {
    let s = materials.get(m)
    if (!s) {
      const p = m as THREE.MeshPhongMaterial & { map?: { ID?: number } | null; normalMap?: { ID?: number } | null }
      s = new THREE.MeshStandardMaterial({ name: m.name, color: p.color, opacity: m.opacity, transparent: m.transparent, alphaTest: m.alphaTest, side: THREE.DoubleSide, vertexColors: m.vertexColors, roughness: 1, metalness: 0 })
      s.userData = { [TEXTURE_KEY]: { base: p.map?.ID, normal: p.normalMap?.ID } }
      materials.set(m, s)
      m.dispose()
    }
    return s
  }
  const figure = skeletonSize(group)
  group.traverse((o) => {
    if ((o as THREE.Light).isLight || (o as THREE.Camera).isCamera) dropped.push(o)
    // The names as written in the file: FBXLoader drops ':' and '.' (mixamorig:Hips, upper_arm.L), the bone resolver needs them.
    o.name = (o.userData.originalName as string | undefined) ?? o.name
    o.userData = {}
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(standard) : standard(mesh.material)
    // FBXLoader gives every corner of every polygon its own vertex: shared ones are merged (smaller file, smaller morphs).
    const geometry = mergeVertices(mesh.geometry)
    mesh.geometry.dispose()
    geometry.userData = {}
    // glTF's v runs down the image, FBX's (and three's) up. GLTFExporter would flip the images instead, but Rust puts
    // the original images in, so the texture coordinates are flipped here.
    for (const [name, uv] of Object.entries(geometry.attributes)) if (/^uv\d*$/.test(name)) for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i))
    geometry.computeBoundingBox()
    const size = geometry.boundingBox?.getSize(new THREE.Vector3()).length() ?? 0
    // 0.006 m on a figure about 2 m across the box: 0.3 % of the diagonal, of the skeleton's (in the mesh's units) if that is smaller.
    weldSkinWeights(geometry, 0.003 * Math.min(size, figure / mesh.matrixWorld.getMaxScaleOnAxis() || size))
    mesh.geometry = geometry
    const dict = mesh.morphTargetDictionary
    if (dict) {
      const names = Object.keys(dict).sort((a, b) => dict[a] - dict[b])
      const short = shortMorphNames(names)
      mesh.morphTargetDictionary = Object.fromEntries(short.map((n, i) => [n, i]))
      geometry.morphAttributes.position?.forEach((a, i) => (a.name = short[i] ?? a.name))
    }
  })
  for (const o of dropped) o.removeFromParent()
  const root = new THREE.Group()
  root.add(group)
  const { scale, turn } = placement(root, unit)
  root.scale.setScalar(scale)
  root.quaternion.copy(turn)
  const glb = await new GLTFExporter().parseAsync(root, { binary: true, trs: true, onlyVisible: false, animations: [] })
  return glb as ArrayBuffer
}
