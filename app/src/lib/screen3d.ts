// "Ambient occlusion" and "Contact shadows" of the graphics menu (graphics3d.ts): a pass of post3d.ts that
// darkens the drawn scene by its own depth buffer. That depth comes from the normal rendering, so cut-out hair, morphs,
// skinning and the draw order of toon materials are right without drawing the figure again. Only the colour is
// multiplied: alpha stays, and the background has no depth, so nothing darkens there or because of it.
import * as THREE from 'three'
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js'
import { CopyShader } from 'three/addons/shaders/CopyShader.js'
import type { Graphics } from './graphics3d.ts'

/** Lengths in metres: a figure is 0.5 to 3 m tall. Darkest a contact shadow gets at 100 %. */
const AO_RADIUS = 0.12
const CONTACT_LENGTH = 0.05
const CONTACT_DARK = 0.6

const camera = {
  tDepth: { value: null as THREE.Texture | null },
  /** Near, far, and half the view's width and height at distance 1. */
  range: { value: new THREE.Vector2() },
  halfView: { value: new THREE.Vector2() },
}
const depthPars = /* glsl */ `
  #include <common>
  #include <packing>
  uniform sampler2D tDepth;
  uniform vec2 range;
  varying vec2 vUv;
  /** View-space z, 0 on the background. */
  float viewZ( vec2 uv ) {
    float d = textureLod( tDepth, uv, 0.0 ).r;
    return d >= 1.0 ? 0.0 : perspectiveDepthToViewZ( d, range.x, range.y );
  }`

/** Red: ambient occlusion by the visible horizon in three directions (GTAO, Jimenez et al. 2016), green: contact shadow; 1 = not darkened. */
const shadeShader = {
  uniforms: { ...camera, light: { value: new THREE.Vector3() }, texel: { value: new THREE.Vector2() } },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    ${depthPars}
    uniform vec2 halfView;
    uniform vec2 texel;
    uniform vec3 light;
    vec3 at( vec2 uv, float z ) { return vec3( ( uv * 2.0 - 1.0 ) * halfView * - z, z ); }
    /** The nearer of the two neighbours along one axis: the other may lie on something behind. */
    vec3 slope( vec3 p, vec2 d ) {
      float a = viewZ( vUv - d );
      float b = viewZ( vUv + d );
      if ( a == 0.0 && b == 0.0 ) return vec3( d / texel, 0.0 );
      return b == 0.0 || ( a != 0.0 && abs( a - p.z ) < abs( b - p.z ) ) ? p - at( vUv - d, a ) : at( vUv + d, b ) - p;
    }
    float occlusion( vec3 p, vec3 n, float noise ) {
      vec3 v = normalize( - p );
      vec2 reach = AO_RADIUS * 0.5 / ( halfView * - p.z );
      float sum = 0.0;
      for ( int s = 0; s < 3; s ++ ) {
        float phi = PI * ( float( s ) + noise ) / 3.0;
        vec2 dir = vec2( cos( phi ), sin( phi ) );
        vec3 along = vec3( dir, 0.0 ) - v * dot( vec3( dir, 0.0 ), v );
        vec3 axis = normalize( cross( vec3( dir, 0.0 ), v ) );
        vec3 flatN = n - axis * dot( n, axis );
        float len = max( length( flatN ), 1e-4 );
        float turn = sign( dot( along, flatN ) ) * acos( clamp( dot( flatN, v ) / len, - 1.0, 1.0 ) );
        for ( int side = - 1; side <= 1; side += 2 ) {
          float open = cos( turn + float( side ) * PI * 0.5 );
          float horizon = open;
          for ( int i = 0; i < 6; i ++ ) {
            float t = ( float( i ) + 0.2 + 0.8 * fract( noise * 7.0 + float( s ) * 0.37 ) ) / 6.0;
            vec2 uv = vUv + float( side ) * dir * reach * t * t;
            float z = viewZ( uv );
            if ( z == 0.0 || any( greaterThan( abs( uv - 0.5 ), vec2( 0.5 ) ) ) ) continue;
            vec3 d = at( uv, z ) - p;
            float far = length( d );
            horizon = max( horizon, mix( open, dot( d, v ) / max( far, 1e-5 ), saturate( 1.0 - far * far / ( AO_RADIUS * AO_RADIUS ) ) ) );
          }
          float h = float( side ) * acos( clamp( horizon, - 1.0, 1.0 ) );
          sum += len * ( cos( turn ) + 2.0 * h * sin( turn ) - cos( 2.0 * h - turn ) ) * 0.25;
        }
      }
      return saturate( sum / 3.0 );
    }
    /** Steps from the surface towards the key light until something stands just in front of the ray. */
    float contact( vec3 p, vec3 n, float noise ) {
      // The side turned away from the light is dark already.
      float lit = smoothstep( 0.05, 0.35, dot( n, light ) );
      if ( lit <= 0.0 ) return 1.0;
      for ( int i = 0; i < 16; i ++ ) {
        float t = ( float( i ) + noise ) / 16.0;
        vec3 q = p + n * 0.0015 + light * CONTACT_LENGTH * t;
        float z = viewZ( 0.5 + 0.5 * q.xy / ( halfView * - q.z ) );
        float before = z == 0.0 ? 0.0 : z - q.z;
        if ( before > 0.0015 + 0.003 * t && before < 0.04 ) return 1.0 - lit * ( 1.0 - t * t );
      }
      return 1.0;
    }
    void main() {
      gl_FragColor = vec4( 1.0 );
      float z = viewZ( vUv );
      if ( z == 0.0 ) return;
      vec3 p = at( vUv, z );
      vec3 n = normalize( cross( slope( p, vec2( texel.x, 0.0 ) ), slope( p, vec2( 0.0, texel.y ) ) ) );
      float noise = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
      #ifdef AO
        gl_FragColor.r = occlusion( p, n, noise );
      #endif
      #ifdef CONTACT
        gl_FragColor.g = contact( p, n, noise );
      #endif
    }`,
}

/** Blur over 9 pixels of the half-size picture in one direction, only over what lies at the same depth. The second one also darkens the scene. */
const blurShader = {
  uniforms: { ...camera, tShade: { value: null }, tDiffuse: { value: null }, stride: { value: new THREE.Vector2() }, size: { value: new THREE.Vector2() }, ao: { value: 0 }, contact: { value: 0 } },
  vertexShader: CopyShader.vertexShader,
  fragmentShader: /* glsl */ `
    ${depthPars}
    uniform sampler2D tShade;
    uniform sampler2D tDiffuse;
    uniform vec2 stride;
    uniform vec2 size;
    uniform float ao;
    uniform float contact;
    /** Light also bounces between the surfaces: bright and coloured ones darken less and keep their colour (the same paper). */
    vec3 bounced( float v, vec3 albedo ) {
      return max( vec3( v ), ( ( v * ( 2.0404 * albedo - 0.3324 ) + ( 0.6417 - 4.7951 * albedo ) ) * v + ( 2.7552 * albedo + 0.6903 ) ) * v );
    }
    void main() {
      #ifdef APPLY
        vec4 c = texture2D( tDiffuse, vUv );
        gl_FragColor = c;
      #else
        gl_FragColor = vec4( 1.0 );
      #endif
      float z = viewZ( vUv );
      if ( z == 0.0 ) return;
      vec2 base = ( floor( vUv * size ) + 0.5 ) / size;
      vec3 sum = vec3( 0.0 );
      for ( int i = - 4; i <= 4; i ++ ) {
        vec2 uv = base + float( i ) * stride;
        float w = exp( - 0.12 * float( i * i ) ) * exp( - 150.0 * abs( viewZ( uv ) - z ) );
        sum += w * vec3( textureLod( tShade, uv, 0.0 ).rg, 1.0 );
      }
      vec2 v = sum.z > 1e-4 ? sum.xy / sum.z : vec2( 1.0 );
      #ifdef APPLY
        if ( c.a <= 0.0 ) return;
        vec3 albedo = clamp( c.rgb / c.a, 0.0, 1.0 );
        gl_FragColor.rgb = c.rgb * bounced( mix( 1.0, v.x, ao ), albedo ) * bounced( mix( 1.0, v.y, contact ), albedo );
      #else
        gl_FragColor.rg = v;
      #endif
    }`,
}

export class ShadePass extends Pass {
  private shade: THREE.ShaderMaterial
  private blur = new THREE.ShaderMaterial({ ...blurShader, depthTest: false, depthWrite: false })
  private apply = new THREE.ShaderMaterial({ ...blurShader, defines: { APPLY: '' }, depthTest: false, depthWrite: false })
  private quad = new FullScreenQuad()
  /** Half the size of the picture. */
  private small = [0, 1].map(() => new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }))
  private view: THREE.PerspectiveCamera
  private light: THREE.DirectionalLight

  /** `light`: the key light, for the contact shadows. The picture passed to `render` must have a depth texture. */
  constructor(view: THREE.PerspectiveCamera, light: THREE.DirectionalLight, g: Graphics) {
    super()
    this.view = view
    this.light = light
    const defines = { AO_RADIUS, CONTACT_LENGTH, ...(g.ambientOcclusion && { AO: '' }), ...(g.contactShadows && { CONTACT: '' }) }
    this.shade = new THREE.ShaderMaterial({ ...shadeShader, defines, depthTest: false, depthWrite: false })
  }

  set(g: Graphics) {
    this.apply.uniforms.ao.value = g.ambientOcclusion / 100
    this.apply.uniforms.contact.value = (CONTACT_DARK * g.contactShadows) / 100
  }

  setSize(w: number, h: number) {
    const [x, y] = [Math.max(1, w >> 1), Math.max(1, h >> 1)]
    for (const s of this.small) s.setSize(x, y)
    this.shade.uniforms.texel.value.set(1 / x, 1 / y)
    for (const m of [this.blur, this.apply]) m.uniforms.size.value.set(x, y)
    this.blur.uniforms.stride.value.set(1 / x, 0)
    this.apply.uniforms.stride.value.set(0, 1 / y)
  }

  render(renderer: THREE.WebGLRenderer, write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget) {
    const { near, far, projectionMatrix, matrixWorldInverse } = this.view
    this.shade.uniforms.light.value.subVectors(this.light.position, this.light.target.position).transformDirection(matrixWorldInverse)
    const draw = (m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget | null) => {
      const u = m.uniforms
      u.tDepth.value = read.depthTexture
      u.range.value.set(near, far)
      if (u.halfView) u.halfView.value.set(1 / projectionMatrix.elements[0], 1 / projectionMatrix.elements[5])
      this.quad.material = m
      renderer.setRenderTarget(to)
      this.quad.render(renderer)
    }
    const [a, b] = this.small
    draw(this.shade, a)
    this.blur.uniforms.tShade.value = a.texture
    draw(this.blur, b)
    this.apply.uniforms.tShade.value = b.texture
    this.apply.uniforms.tDiffuse.value = read.texture
    draw(this.apply, this.renderToScreen ? null : write)
  }

  dispose() {
    for (const x of [this.shade, this.blur, this.apply, this.quad, ...this.small]) x.dispose()
  }
}
