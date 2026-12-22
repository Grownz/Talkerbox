// Post-processing of the 3D view (graphics3d.ts): the scene goes into a multisampled half-float buffer, then bloom,
// tone mapping with the colour look, edge smoothing and sharpening, using the passes of three.js. The canvas is
// transparent with premultiplied alpha, so every pass works on premultiplied colours and keeps rgb <= alpha.
import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { CopyShader } from 'three/addons/shaders/CopyShader.js'
import { LOOKS, type Graphics, type ToneMapping } from './graphics3d.ts'

/** Tone mapping of the renderer itself, used when there are no passes. */
export const TONE_MAPPING: Record<ToneMapping, THREE.ToneMapping> = { none: THREE.NoToneMapping, neutral: THREE.NeutralToneMapping, agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping }
/** The same functions in three's shader chunk. */
const TONE_FUNCTION: Record<ToneMapping, string> = { none: '', neutral: 'NeutralToneMapping', agx: 'AgXToneMapping', aces: 'ACESFilmicToneMapping' }

/** Bloom at 100 %. */
const BLOOM_STRENGTH = 0.25
/** Weight of the five blur sizes: without the two widest, whose haze would fill the whole transparent window. */
const BLOOM_SIZES = [1, 0.7, 0.4, 0, 0]
/** Linear brightness above which an area glows: below plain white, as toon colours do not get brighter than that. */
const BLOOM_THRESHOLD = 0.8

/** `src` with every match of `from` replaced; a match is required, so an update of three.js cannot drop a change silently. */
function patch(src: string, from: RegExp, to: string) {
  const out = src.replace(from, to)
  if (out === src) throw new Error(`Shader source has changed: ${from}`)
  return out
}
/** FXAA sees edges in alpha too: black hair on the transparent background has no difference in colour. */
export const fxaaAlpha = (fs: string) => patch(fs, /\.rgb, vec3\( 0\.3, 0\.59, 0\.11 \)/, ', vec4( 0.3, 0.59, 0.11, 1.0 )')
/** The same for SMAA's edge search ... */
export const smaaEdgesAlpha = (fs: string) =>
  patch(patch(patch(fs, /\)\.rgb/g, ')'), /\bvec3\b/g, 'vec4'), /max\( max\( t\.r, t\.g \), t\.b \)/g, 'max( max( t.r, t.g ), max( t.b, t.a ) )')
/** ... and its blending without the gamma step, which would make rgb larger than alpha (a bright fringe) at the outline. */
export const smaaBlendAlpha = (fs: string) => patch(fs, /^.*\bpow\(.*$/gm, '')

/** Adds the glow (premultiplied, alpha is its brightest channel). It ends before the edge of the view, where it would be cut off as a visible line, and its faint rest is dropped. */
const glowFragment = /* glsl */ `
  uniform sampler2D tDiffuse;
  varying vec2 vUv;
  void main() {
    vec2 e = min( vUv, 1.0 - vUv );
    gl_FragColor = max( texture2D( tDiffuse, vUv ) * smoothstep( 0.0, 0.04, min( e.x, e.y ) ) - 0.003, 0.0 );
  }`

/** Tone mapping, sRGB and the colour look, on the straight colour. The buffer's alpha can exceed 1 where bloom was added. */
const outputShader = {
  name: 'TalkerboxOutput',
  uniforms: {
    tDiffuse: { value: null },
    toneMappingExposure: { value: 1 },
    saturation: { value: 1 },
    contrast: { value: 1 },
    gain: { value: new THREE.Vector3(1, 1, 1) },
    lift: { value: new THREE.Vector3() },
  },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float saturation;
    uniform float contrast;
    uniform vec3 gain;
    uniform vec3 lift;
    varying vec2 vUv;
    #include <tonemapping_pars_fragment>
    void main() {
      vec4 t = texture2D( tDiffuse, vUv );
      float a = min( t.a, 1.0 );
      if ( a <= 0.0 ) { gl_FragColor = vec4( 0.0 ); return; }
      vec3 c = max( t.rgb, 0.0 ) / a;
      #ifdef TONE_FUNCTION
        c = TONE_FUNCTION( c );
      #endif
      c = sRGBTransferOETF( vec4( clamp( c, 0.0, 1.0 ), 1.0 ) ).rgb;
      c = mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, saturation );
      c = ( c - 0.5 ) * contrast + 0.5;
      c = clamp( c * gain + lift, 0.0, 1.0 );
      gl_FragColor = vec4( c * a, a );
    }`,
}

/** Unsharp mask over the four neighbours, weighted by their alpha, so that the outline gets no bright rim. Alpha stays. */
const sharpenShader = {
  name: 'TalkerboxSharpen',
  uniforms: { tDiffuse: { value: null }, amount: { value: 0 }, resolution: { value: new THREE.Vector2(1, 1) } },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float amount;
    uniform vec2 resolution;
    varying vec2 vUv;
    void main() {
      vec4 t = texture2D( tDiffuse, vUv );
      vec4 s = texture2D( tDiffuse, vUv + vec2( resolution.x, 0.0 ) ) + texture2D( tDiffuse, vUv - vec2( resolution.x, 0.0 ) )
        + texture2D( tDiffuse, vUv + vec2( 0.0, resolution.y ) ) + texture2D( tDiffuse, vUv - vec2( 0.0, resolution.y ) );
      if ( t.a <= 0.0 || s.a <= 0.0 ) { gl_FragColor = t; return; }
      vec3 c = t.rgb / t.a;
      gl_FragColor = vec4( clamp( c + amount * ( c - s.rgb / s.a ), 0.0, 1.0 ) * t.a, t.a );
    }`,
}

export class Post {
  /** Settings with another key need other passes: a new Post. The rest is set by `set`. */
  static key = (g: Graphics) => [g.toneMapping, g.aa, g.bloom > 0, g.sharpen > 0].join()
  readonly key: string
  private composer: EffectComposer
  private bloom: UnrealBloomPass | null = null
  private output: ShaderPass
  private sharpen: ShaderPass | null = null

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, g: Graphics) {
    this.key = Post.key(g)
    // The composer copies this target; the scene is drawn into the copy, only that one needs samples and depth.
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })
    this.composer = new EffectComposer(renderer, target)
    Object.assign(target, { samples: 0, depthBuffer: false })
    this.composer.addPass(new RenderPass(scene, camera))
    if (g.bloom) {
      this.composer.addPass((this.bloom = new UnrealBloomPass(new THREE.Vector2(2, 2), 0, 0, BLOOM_THRESHOLD)))
      this.bloom.compositeMaterial.uniforms.bloomFactors.value = BLOOM_SIZES
      this.bloom.blendMaterial.fragmentShader = glowFragment
    }
    this.composer.addPass((this.output = new ShaderPass(outputShader)))
    if (g.toneMapping !== 'none') this.output.material.defines.TONE_FUNCTION = TONE_FUNCTION[g.toneMapping]
    if (g.aa === 'fxaa') {
      const pass = new FXAAPass()
      pass.material.fragmentShader = fxaaAlpha(pass.material.fragmentShader)
      this.composer.addPass(pass)
    } else if (g.aa === 'smaa') {
      const pass = new SMAAPass()
      // Private fields of the pinned three.js.
      const { _materialEdges: edges, _materialBlend: blend } = pass as unknown as Record<string, THREE.ShaderMaterial>
      edges.fragmentShader = smaaEdgesAlpha(edges.fragmentShader)
      blend.fragmentShader = smaaBlendAlpha(blend.fragmentShader)
      this.composer.addPass(pass)
    }
    if (g.sharpen) this.composer.addPass((this.sharpen = new ShaderPass(sharpenShader)))
    this.set(g)
  }

  set(g: Graphics) {
    if (this.bloom) this.bloom.strength = (BLOOM_STRENGTH * g.bloom) / 100
    if (this.sharpen) this.sharpen.uniforms.amount.value = g.sharpen / 100
    const u = this.output.uniforms
    const look = LOOKS[g.look]
    u.toneMappingExposure.value = g.exposure / 100
    u.saturation.value = look.saturation
    u.contrast.value = look.contrast
    u.gain.value.set(...look.gain)
    u.lift.value.set(...look.lift)
  }

  /** Drawing buffer size, px. */
  setSize(w: number, h: number) {
    this.composer.setPixelRatio(1)
    this.composer.setSize(w, h)
    this.sharpen?.uniforms.resolution.value.set(1 / w, 1 / h)
  }

  render() {
    const c = this.composer
    // An odd number of passes leaves the buffers swapped: the scene always goes into the multisampled one.
    c.readBuffer = c.renderTarget2
    c.writeBuffer = c.renderTarget1
    c.render(0)
  }

  dispose() {
    for (const p of this.composer.passes) p.dispose()
    // UnrealBloomPass leaves this one out.
    this.bloom?.materialHighPassFilter.dispose()
    this.composer.dispose()
  }
}
