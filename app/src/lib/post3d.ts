// Post-processing of the 3D view (graphics3d.ts): the scene goes into a multisampled half-float buffer, then
// ambient occlusion and contact shadows (screen3d.ts), bloom,
// tone mapping with the colour look, light wrap, edge smoothing and sharpening, using the passes of three.js. The canvas is
// transparent with premultiplied alpha, so every pass works on premultiplied colours and keeps rgb <= alpha.
import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { FXAAPass } from 'three/addons/postprocessing/FXAAPass.js'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { CopyShader } from 'three/addons/shaders/CopyShader.js'
import { LOOKS, type Graphics, type ToneMapping } from './graphics3d.ts'
import { ShadePass } from './screen3d.ts'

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
export function patch(src: string, from: RegExp, to: string) {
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

/** Height (px) of the blurred picture of the figure's shape: the light wrap is equally wide at every resolution. */
const WRAP_HEIGHT = 256
/** Light wrap at 100 %: share of the background's colour at the very edge. */
const WRAP_STRENGTH = 0.75
const blurShader = {
  uniforms: { tDiffuse: { value: null }, stride: { value: new THREE.Vector2() } },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 stride;
    varying vec2 vUv;
    void main() {
      float sum = 0.0;
      float all = 0.0;
      for ( int i = - 6; i <= 6; i ++ ) {
        float w = exp( - 0.125 * float( i * i ) );
        sum += w * min( texture2D( tDiffuse, vUv + float( i ) * stride ).a, 1.0 );
        all += w;
      }
      gl_FragColor = vec4( sum / all );
    }`,
}
/** The nearer the edge, the more of the background's colour. Only where the figure covers more than half the pixel, so the shadow on the floor (alpha 0.45 at most) stays as it is. */
const wrapShader = {
  uniforms: { tDiffuse: { value: null }, tShape: { value: null }, amount: { value: 0 }, backdrop: { value: new THREE.Color() } },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform sampler2D tShape;
    uniform float amount;
    uniform vec3 backdrop;
    varying vec2 vUv;
    void main() {
      vec4 t = texture2D( tDiffuse, vUv );
      float w = clamp( 2.0 - 2.0 * texture2D( tShape, vUv ).a, 0.0, 1.0 );
      gl_FragColor = vec4( mix( t.rgb, backdrop * t.a, amount * w * smoothstep( 0.5, 1.0, t.a ) ), t.a );
    }`,
}
/** Light wrap: the background's colour on the figure's edges, on display colours. Alpha stays. */
class WrapPass extends Pass {
  readonly mix = new THREE.ShaderMaterial(wrapShader)
  private blur = new THREE.ShaderMaterial(blurShader)
  private quad = new FullScreenQuad()
  private shapes = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false }))

  setSize(w: number, h: number) {
    for (const s of this.shapes) s.setSize(Math.max(1, Math.round((w * WRAP_HEIGHT) / h)), WRAP_HEIGHT)
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const [a, b] = this.shapes
    const draw = (m: THREE.ShaderMaterial, from: THREE.Texture, to: THREE.WebGLRenderTarget | null) => {
      m.uniforms.tDiffuse.value = from
      this.quad.material = m
      renderer.setRenderTarget(to)
      this.quad.render(renderer)
    }
    const stride = this.blur.uniforms.stride.value as THREE.Vector2
    stride.set(1.3 / a.width, 0)
    draw(this.blur, read.texture, a)
    stride.set(0, 1.3 / a.height)
    draw(this.blur, a.texture, b)
    this.mix.uniforms.tShape.value = b.texture
    draw(this.mix, read.texture, this.renderToScreen ? null : write)
  }

  dispose() {
    for (const x of [this.mix, this.blur, this.quad, ...this.shapes]) x.dispose()
  }
}

export class Post {
  /** Settings with another key need other passes: a new Post. The rest is set by `set`. */
  static key = (g: Graphics) => [g.toneMapping, g.aa, g.bloom > 0, g.lightWrap > 0, g.sharpen > 0, g.ambientOcclusion > 0, g.contactShadows > 0].join()
  readonly key: string
  private composer: EffectComposer
  private shade: ShadePass | null = null
  private bloom: UnrealBloomPass | null = null
  private output: ShaderPass
  private wrap: WrapPass | null = null
  private sharpen: ShaderPass | null = null

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, key: THREE.DirectionalLight, g: Graphics, backdrop: THREE.Color) {
    this.key = Post.key(g)
    // The composer copies this target; the scene is drawn into the copy, only that one needs samples and depth.
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 })
    this.composer = new EffectComposer(renderer, target)
    Object.assign(target, { samples: 0, depthBuffer: false })
    this.composer.addPass(new RenderPass(scene, camera))
    if (g.ambientOcclusion || g.contactShadows) {
      // The scene's target (see render), freed with it.
      this.composer.renderTarget2.depthTexture = new THREE.DepthTexture(1, 1)
      this.composer.addPass((this.shade = new ShadePass(camera, key, g)))
    }
    if (g.bloom) {
      this.composer.addPass((this.bloom = new UnrealBloomPass(new THREE.Vector2(2, 2), 0, 0, BLOOM_THRESHOLD)))
      this.bloom.compositeMaterial.uniforms.bloomFactors.value = BLOOM_SIZES
      this.bloom.blendMaterial.fragmentShader = glowFragment
    }
    this.composer.addPass((this.output = new ShaderPass(outputShader)))
    if (g.toneMapping !== 'none') this.output.material.defines.TONE_FUNCTION = TONE_FUNCTION[g.toneMapping]
    if (g.lightWrap) this.composer.addPass((this.wrap = new WrapPass()))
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
    this.set(g, backdrop)
  }

  /** `backdrop`: colour of the avatar background as displayed (sRGB values), for the light wrap. */
  set(g: Graphics, backdrop: THREE.Color) {
    if (this.wrap) {
      this.wrap.mix.uniforms.amount.value = (WRAP_STRENGTH * g.lightWrap) / 100
      this.wrap.mix.uniforms.backdrop.value.copy(backdrop)
    }
    this.shade?.set(g)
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
