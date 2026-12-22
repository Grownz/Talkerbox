// "Contact-hardening shadows" (PCSS) of the graphics menu (graphics3d.ts): the key light's shadow is sharp
// where it touches what throws it and gets softer with the distance (Fernando 2005). It needs the depths of the shadow
// map, which three.js only gives with BasicShadowMap. Nothing else here uses that type, so its shadow function is
// replaced in the shader source of three.js for every material; the normal type (PCF) stays as it is.
import * as THREE from 'three'
import { patch } from './post3d.ts'

/** Width of the soft edge per distance to what throws the shadow. */
const LIGHT_SIZE = 0.16

/** In this version `shadowRadius` is the width of the edge as a share of the map's width per depth of the map, `shadowBias` the map's width by its height. */
const getShadow = /* glsl */ `
    float interleavedGradientNoise( vec2 position ) {
      return fract( 52.9829189 * fract( dot( position, vec2( 0.06711056, 0.00583715 ) ) ) );
    }
    vec2 vogelDiskSample( int sampleIndex, int samplesCount, float phi ) {
      float theta = float( sampleIndex ) * 2.399963229728653 + phi;
      return vec2( cos( theta ), sin( theta ) ) * sqrt( ( float( sampleIndex ) + 0.5 ) / float( samplesCount ) );
    }
    float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
      vec3 c = shadowCoord.xyz / shadowCoord.w;
      // The depth of the surface itself around this point, or a wide blur would shade slanted surfaces with themselves.
      vec3 dx = dFdx( c );
      vec3 dy = dFdy( c );
      float det = dx.x * dy.y - dx.y * dy.x;
      vec2 slope = abs( det ) > 1e-14 ? vec2( dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z ) / det : vec2( 0.0 );
      slope = clamp( slope, - 3.0, 3.0 );
      vec2 widest = vec2( 1.0, shadowBias );
      float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
      float z = c.z - 0.0015;
      float sum = 0.0;
      float found = 0.0;
      for ( int i = 0; i < 16; i ++ ) {
        vec2 o = vogelDiskSample( i, 16, phi ) * widest * 0.03;
        float d = textureLod( shadowMap, c.xy + o, 0.0 ).r;
        if ( d < z + dot( o, slope ) ) { sum += d; found += 1.0; }
      }
      if ( found == 0.0 ) return 1.0;
      vec2 blur = widest * clamp( shadowRadius * ( c.z - sum / found ), 1.5 / shadowMapSize.x, 0.08 );
      float dark = 0.0;
      for ( int i = 0; i < 32; i ++ ) {
        vec2 o = vogelDiskSample( i, 32, phi ) * blur;
        float d = textureLod( shadowMap, c.xy + o, 0.0 ).r;
        // Depth 1: nothing there. The map ends behind the figure, the floor further away is still in its shadow.
        if ( d < 1.0 ) dark += step( d, z + dot( o, slope ) );
      }
      return 1.0 - shadowIntensity * dark / 32.0;
    }
`
/** The shadow function of BasicShadowMap replaced. */
const pcssChunk = (src: string) => patch(src, /(#else)\s+float getShadow\( sampler2D shadowMap[\s\S]*?(\n\s*#endif\s+#if NUM_SUN_LIGHT_SHADOWS)/, `$1${getShadow}$2`)

// Once: the dev server runs a changed module again.
if (!THREE.ShaderChunk.shadowmap_pars_fragment.includes('vec2 widest')) THREE.ShaderChunk.shadowmap_pars_fragment = pcssChunk(THREE.ShaderChunk.shadowmap_pars_fragment)

/** Sets the shadow of `light` up for PCSS, after its camera is fitted. */
export function setPcss({ shadow }: THREE.DirectionalLight) {
  const { left, right, top, bottom, near, far } = shadow.camera
  shadow.radius = (LIGHT_SIZE * (far - near)) / (right - left)
  shadow.bias = (right - left) / (top - bottom)
}
