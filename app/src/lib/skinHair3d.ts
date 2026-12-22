// "Skin glow" and "Hair highlight" of the graphics menu (graphics3d.ts): light added in the shaders of the
// skin and hair materials, which are recognised by their names. Works for MToon (VRM, Anime look) and PBR materials;
// `restore` puts back the materials as they were.
import * as THREE from 'three'
import { patch } from './post3d.ts'

const EYES = /\b(iris|pupils?|sclera|cornea|(eye|brow|lash)[a-z]*|highlights?|tears?|mouths?|lips?|teeth|tooth|tongue|gums?)\b|目|眼|瞳|虹彩|眉|睫|まつ|まゆ|ハイライト|口|歯|舌|涙/
const HAIR_THINGS = /\bhair ?(band|pin|clip|tie|bow|ribbon|orn[a-z]*|acc[a-z]*|access[a-z]*|deco[a-z]*)s?\b|髪(飾|留|止|ゴム)|ヘア(ピン|バンド|アクセ|ゴム)/
const HAIR = /\b(hairs?|hair ?(front|back|side|base|top|cards?|cap|strands?)|bangs?|fringe|ponytails?|pony ?tail|twin ?tails?|ahoge|kami)\b|髪|かみのけ|ヘア|前髪|アホ毛|もみあげ/
const CLOTHES = /\b(clothe?s?|clothing|tops?|bottoms?|onepiece|dress|skirt|shirts?|pants|trousers|jeans|jacket|coat|suits?|bodysuit|shoes?|boots?|socks?|stockings?|tights|gloves?|hats?|caps?|masks?|glasses|ribbons?|belts?|armou?r|under ?wear|bra|panties|swim ?(suit|wear)|accessor[a-z]*|metal|nails?|horns?|wings?|tails?)\b|服|衣|スカート|靴|帽|手袋|下着|水着|パンツ|シャツ|リボン|眼鏡|メガネ|爪|角|尻尾|しっぽ/
const SKIN = /\b(skins?|faces?|facial|body|bodies|heads?|necks?|ears?|torso|arms?|legs?|hands?|foot|feet|hada|kao)\b|肌|顔|体|身体|頭|首|耳|腕|手|足|脚/

type Kind = 'skin' | 'hair'
const kindOf = (name: string): Kind | 'other' | null => {
  // Words: "N00_000_00_FaceMouth_00_FACE" is "N 00 000 00 Face Mouth 00 FACE".
  const words = name
    .normalize('NFKC')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[^\p{L}]+/gu, ' ')
    .toLowerCase()
    .replace(/(material|mat|mtl)\b/g, ' ')
  if (HAIR_THINGS.test(words)) return 'other'
  if (HAIR.test(words)) return 'hair'
  if (EYES.test(words) || CLOTHES.test(words)) return 'other'
  return SKIN.test(words) ? 'skin' : null
}
/** What a material shows, by its name; a name that says nothing leaves it to the mesh's. Null: neither skin nor hair. */
export function materialKind(material: string, mesh: string): Kind | null {
  const kind = kindOf(material) ?? kindOf(mesh)
  return kind === 'other' ? null : kind
}

type Lit = THREE.Material & { isMToonMaterial?: boolean; isMeshStandardMaterial?: boolean; isOutline?: boolean }
/** The lit surface materials of `meshes` (no outlines) and what they show. */
export function lookUp(meshes: Iterable<THREE.Mesh>): Map<THREE.Material, Kind | null> {
  const out = new Map<THREE.Material, Kind | null>()
  for (const mesh of meshes)
    for (const m of [mesh.material].flat() as Lit[])
      if ((m.isMToonMaterial || m.isMeshStandardMaterial) && !m.isOutline && !out.get(m)) out.set(m, materialKind(m.name, mesh.name))
  return out
}

/** Skin: light scatters under the surface, so where the light ends it glows on, red furthest. `normal` and `material` are the shaders' own. */
const skinCode = /* glsl */ `
  #if NUM_DIR_LIGHTS > 0
  {
    vec3 x = ( dot( normal, directionalLights[ 0 ].direction ) - 0.05 ) / vec3( 0.45, 0.28, 0.24 );
    reflectedLight.directDiffuse += tbSkin * vec3( 0.6, 0.2, 0.1 ) * exp( - x * x ) * directionalLights[ 0 ].color * BRDF_Lambert( material.diffuseColor );
  }
  #endif`
/**
 * Hair: the bright ring of anime hair, by the way hair reflects light across its strands (Kajiya and Kay 1989). Its shape comes from
 * a ball around the head, as hair cards point in all directions, with a little of the real surface.
 */
const hairCode = /* glsl */ `
  #if NUM_DIR_LIGHTS > 0
  {
    vec3 v = normalize( vViewPosition );
    vec3 s = normalize( normalize( - vViewPosition - tbHead ) + 0.2 * normal );
    vec3 strand = normalize( normalize( tbUp - s * dot( tbUp, s ) + 1e-5 ) + 0.4 * s );
    float along = dot( strand, normalize( 0.6 * directionalLights[ 0 ].direction + v ) );
    // Uneven from strand to strand, all around the head.
    float turn = atan( dot( s, tbSide ), dot( s, cross( tbSide, tbUp ) ) );
    float jag = sin( turn * 31.0 ) + sin( turn * 53.0 + 1.0 ) + sin( turn * 97.0 + 2.0 );
    float ring = 1.0 - smoothstep( 0.05, 0.11, abs( along + 0.012 * jag ) + 0.012 * jag );
    ring *= smoothstep( 0.1, 0.5, dot( s, v ) );
    reflectedLight.directDiffuse += tbHair * ring * directionalLights[ 0 ].color * BRDF_Lambert( 3.0 * material.diffuseColor + 0.04 );
  }
  #endif`
const CODE = { skin: skinCode, hair: hairCode }
const PARS = { skin: 'uniform float tbSkin;', hair: 'uniform float tbHair;\nuniform vec3 tbHead;\nuniform vec3 tbUp;\nuniform vec3 tbSide;' }

/** `fs` with the light of `kind` added after all others. */
export const addLight = (fs: string, kind: Kind) => `${PARS[kind]}\n${patch(fs, /#include <lights_fragment_end>/, `$&\n${CODE[kind]}`)}`

export class SkinHair {
  private uniforms = { tbSkin: { value: 0 }, tbHair: { value: 0 }, tbHead: { value: new THREE.Vector3() }, tbUp: { value: new THREE.Vector3(0, 1, 0) }, tbSide: { value: new THREE.Vector3(1, 0, 0) } }
  private undo: (() => void)[] = []

  constructor(meshes: Iterable<THREE.Mesh>, on: Record<Kind, boolean>) {
    for (const [m, kind] of lookUp(meshes)) {
      if (!kind || !on[kind]) continue
      // MToon sets both functions on the material itself, the materials of three.js inherit them.
      const own = (['onBeforeCompile', 'customProgramCacheKey'] as const).map((k) => [k, Object.getOwnPropertyDescriptor(m, k)] as const)
      const compile = m.onBeforeCompile
      const key = m.customProgramCacheKey
      m.onBeforeCompile = (shader, renderer) => {
        compile.call(m, shader, renderer)
        Object.assign(shader.uniforms, this.uniforms)
        shader.fragmentShader = addLight(shader.fragmentShader, kind)
      }
      m.customProgramCacheKey = () => `${key.call(m)} tb-${kind}`
      m.needsUpdate = true
      this.undo.push(() => {
        for (const [k, d] of own) {
          if (d) Object.defineProperty(m, k, d)
          else delete (m as Partial<THREE.Material>)[k]
        }
        m.needsUpdate = true
      })
    }
  }

  /** Percent. */
  set(skin: number, hair: number) {
    this.uniforms.tbSkin.value = skin / 100
    this.uniforms.tbHair.value = hair / 100
  }

  /** Where the middle of the head is and which way it points up, before each frame. `size`: from the head bone to the crown, metres. */
  follow(head: THREE.Object3D, size: number, camera: THREE.Camera) {
    camera.updateMatrixWorld()
    head.updateWorldMatrix(true, false)
    const up = this.uniforms.tbUp.value.set(0, 1, 0).transformDirection(head.matrixWorld)
    this.uniforms.tbHead.value.setFromMatrixPosition(head.matrixWorld).addScaledVector(up, 0.4 * size).applyMatrix4(camera.matrixWorldInverse)
    up.transformDirection(camera.matrixWorldInverse)
    this.uniforms.tbSide.value.set(1, 0, 0).transformDirection(head.matrixWorld).transformDirection(camera.matrixWorldInverse)
  }

  restore() {
    for (const f of this.undo) f()
  }
}
