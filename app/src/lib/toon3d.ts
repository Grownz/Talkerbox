// The "Anime look" of the graphics menu (graphics3d.ts): the materials of a plain glTF, FBX, Blender or MMD model are
// replaced by the MToon material of VRM models (three-vrm), with outlines, and put back when it is switched off.
import * as THREE from 'three'
import { MToonMaterial, MToonMaterialOutlineWidthMode, type MToonMaterialParameters } from '@pixiv/three-vrm'
import { patch } from './post3d.ts'

/** The colour is raised by this in place of the light of the surroundings, which MToon does not use. */
const GAIN = 1.15
/** The shaded side: the lit colour times this (linear), a little warmer than grey so that skin does not look dirty. */
const SHADE = new THREE.Color(0.72, 0.6, 0.64)
/** Width of the line between light and shade (1: a hard step) and how far it is moved into the light. */
const TOONY = 0.88
const SHIFT = -0.05
/** Outlines: half their width as a share of half the view's height, and their colour as a share of the surface's. */
const OUTLINE = { width: 0.0035, colour: new THREE.Color(0.18, 0.14, 0.17) }

type Surface = THREE.MeshPhysicalMaterial | THREE.MeshBasicMaterial

/** The MToon material that looks like `m`. */
function toonOf(m: Surface): MToonMaterial {
  const { map, normalMap = null, emissiveMap = null, normalScale, emissive, emissiveIntensity = 1 } = m as Partial<THREE.MeshStandardMaterial>
  // MToon reads all its textures with one set of texture coordinates: the colour's; others cannot be shown.
  const uv = (map ?? normalMap ?? emissiveMap)?.channel ?? 0
  const has = (t: THREE.Texture | null) => (t?.channel === uv ? t : null)
  const color = m.color.clone().multiplyScalar(GAIN)
  const out = new MToonMaterial({
    name: m.name,
    color,
    map,
    normalMap: has(normalMap),
    normalScale: normalScale?.clone() ?? new THREE.Vector2(1, 1),
    emissive: emissiveMap && !has(emissiveMap) ? new THREE.Color(0) : (emissive ?? new THREE.Color(0)),
    emissiveIntensity,
    emissiveMap: has(emissiveMap),
    shadeColorFactor: color.clone().multiply(SHADE),
    shadeMultiplyTexture: map,
    shadingToonyFactor: TOONY,
    shadingShiftFactor: SHIFT,
    vertexColors: m.vertexColors,
    ignoreVertexColor: !m.vertexColors,
    side: m.side,
    transparent: m.transparent,
    opacity: m.opacity,
    alphaTest: m.alphaTest,
    depthWrite: m.depthWrite,
    forceSinglePass: m.forceSinglePass,
    // The types do not allow null for "no texture".
  } as MToonMaterialParameters)
  // Not a property that ShaderMaterial's constructor knows.
  Object.assign(out, { flatShading: (m as Partial<THREE.MeshStandardMaterial>).flatShading ?? false })
  out.fragmentShader = vertexColours(out.fragmentShader)
  if (uv) out.vertexShader = patch(out.vertexShader, /vUv = uv;/, `vUv = uv${uv};`)
  return out
}
/** three.js has four-channel vertex colours, the shader of three-vrm 3.6.1 still expects three. */
export const vertexColours = (fs: string) =>
  patch(patch(fs, /diffuseColor\.rgb \*= vColor;/, 'diffuseColor *= vColor;'), /shadeColor\.rgb \*= vColor;/, 'shadeColor.rgb *= vColor.rgb;')

const outlineOf = (surface: MToonMaterial): MToonMaterial =>
  Object.assign(surface, {
    isOutline: true,
    side: THREE.BackSide,
    outlineWidthMode: MToonMaterialOutlineWidthMode.ScreenCoordinates,
    outlineWidthFactor: OUTLINE.width,
    outlineColorFactor: OUTLINE.colour,
  })

export class Toon {
  /** The outline materials. */
  readonly outlines: THREE.Material[] = []
  /** The model's own materials, kept for `restore`. */
  readonly originals = new Set<THREE.Material>()
  private made = new Set<THREE.Material>()
  private meshes: { mesh: THREE.Mesh; material: THREE.Material; groups: THREE.BufferGeometry['groups'] }[] = []

  /** Switches the materials of `meshes` (the model's own, not the generated face parts). */
  constructor(meshes: Iterable<THREE.Mesh>) {
    const pairs = new Map<THREE.Material, [THREE.Material, THREE.Material | null]>()
    for (const mesh of meshes) {
      const { geometry, material } = mesh
      if (Array.isArray(material)) continue
      const m = material as Surface
      let pair = pairs.get(m)
      if (!pair) {
        const pbr = m as THREE.MeshPhysicalMaterial
        // Glass (over eyes, spectacles) shows what is behind it, which MToon cannot: it stays as it is.
        if (pbr.transmission > 0 || !(pbr.isMeshStandardMaterial || (m as THREE.MeshBasicMaterial).isMeshBasicMaterial)) continue
        const toon = pbr.isMeshStandardMaterial ? toonOf(pbr) : null
        // A blended surface without depth would not hide its own outline.
        pair = [toon ?? m, m.depthWrite ? outlineOf(toonOf(m)) : null]
        pairs.set(m, pair)
        this.originals.add(m)
        if (pair[1]) this.outlines.push(pair[1])
        for (const x of [toon, pair[1]]) {
          if (!x) continue
          this.made.add(x)
          // Uploads the opacity, the alpha test and the texture transforms, which VRM models get every frame.
          ;(x as MToonMaterial).update(0)
        }
      }
      this.meshes.push({ mesh, material, groups: geometry.groups })
      const [surface, outline] = pair
      if (!outline || !geometry.attributes.normal) {
        mesh.material = surface
        continue
      }
      const count = geometry.index?.count ?? geometry.attributes.position.count
      geometry.groups = [0, 1].map((materialIndex) => ({ start: 0, count, materialIndex }))
      mesh.material = [surface, outline]
    }
  }

  /** The model's own materials again. */
  restore() {
    // Backwards: a geometry shared by two meshes gets its first groups back last.
    for (const { mesh, material, groups } of this.meshes.reverse()) {
      mesh.material = material
      mesh.geometry.groups = groups
    }
    for (const m of this.made) m.dispose()
  }
}
