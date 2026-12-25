// NeDO's learned optimiser on the GPU (github.com/zhojyu/nedo, Apache-2.0, nedo/nn/network.py), an extra for the solver of
// the app (src/lib/clothGpu.ts) that only this prototype has.
import type { Cloth } from './cloth.ts'
import { f, type Extra } from '../../src/lib/clothGpu.ts'
import { INITIAL_LOG_SCALE, LAYERS, MAX_LOG_SCALE, MIN_LOG_SCALE, WIDTH, type LayerName, type Network } from './network.ts'

// Missing from TypeScript's DOM library.
declare const GPUBufferUsage: Record<'STORAGE' | 'COPY_DST' | 'COPY_SRC', number>

/** Width in vec4. */
const W4 = WIDTH / 4
/** Vertices one network workgroup handles, as the columns of 4x4 matrices: every block of weights that is read serves all four. */
const BATCH = 4

/** Of a layer in the packed weights: offsets of weight and bias, and its size, all in vec4. */
interface Place { w: number; b: number; inputs: number; rows: number }

/**
 * Packs matrices by column, four rows to a vec4. Neighbouring invocations compute neighbouring rows, so they read
 * neighbouring memory; stored by row, each of them would fetch a cache line of its own, at several times the cost.
 */
function packNetwork(net: Network) {
  const data: number[] = [], start = {} as Record<LayerName, Place>
  const vec = (v: Float32Array, i: number) => data.push(...[0, 1, 2, 3].map((k) => v[i + k] ?? 0))
  for (const [name, out, inn] of LAYERS) {
    const { weight, bias } = net[name], w = data.length / 4, inputs = Math.ceil(inn / 4)
    if (inn === 1) for (let o = 0; o < out; o += 4) vec(weight, o)
    else for (let i = 0; i < inputs * 4; i++) for (let o = 0; o < out; o += 4) {
      for (let k = 0; k < 4; k++) data.push(i < inn && o + k < out ? weight[(o + k) * inn + i] : 0)
    }
    start[name] = { w, b: data.length / 4, inputs, rows: Math.ceil(out / 4) }
    for (let o = 0; o < out; o += 4) vec(bias, o)
  }
  return { data: new Float32Array(data), start }
}

function shader(cloth: Cloth, start: Record<LayerName, Place>) {
  const n = cloth.count, free = cloth.pinned.reduce((s, p) => s + 1 - p, 0)
  /** Adds `count` weight blocks of a layer, from `at` on, times the inputs in shared array `x` to the matrix `into`. */
  const blocks = (into: string, name: LayerName, at: string, count: number, x: string) => {
    const { w, rows } = start[name]
    return /* wgsl */ `
    { var p = ${w}u + ${at};
      for (var j = 0u; j < ${count}u; j++) { ${into} += mat4x4f(w[p], w[p + ${rows}u], w[p + ${2 * rows}u], w[p + ${3 * rows}u]) * ${x}[j]; p += ${4 * rows}u; } }`
  }
  /** Rows 4 * `o` to 4 * `o` + 3 of a dense layer's output, from shared array `x` into the private `s`. */
  const dense = (name: LayerName, o: string, x: string) => /* wgsl */ `
    { let row = ${o}; let bias = w[${start[name].b}u + row]; s = mat4x4f(bias, bias, bias, bias);
      ${blocks('s', name, 'row', start[name].inputs, x)} }`
  /** This invocation's rows of the normalised shared array `a`, into the private `s`. */
  const layerNorm = (name: LayerName) => /* wgsl */ `
    { var mean = vec4f(); for (var j = 0u; j < ${W4}u; j++) { mean += vec4f(1.0) * a[j]; } mean /= ${f(WIDTH)};
      var spread = vec4f();
      for (var j = 0u; j < ${W4}u; j++) { for (var c = 0u; c < 4u; c++) { let t = a[j][c] - mean[c]; spread[c] += dot(t, t); } }
      let size = inverseSqrt(spread / ${f(WIDTH)} + 1e-5);
      for (var c = 0u; c < 4u; c++) { s[c] = (a[k][c] - mean[c]) * size[c] * w[${start[name].w}u + k] + w[${start[name].b}u + k]; } }`
  const barrier = 'workgroupBarrier();'

  return /* wgsl */ `
struct Scale { log: vec4f, rms: f32 }
@group(0) @binding(5) var<storage, read_write> scale: Scale;
@group(0) @binding(6) var<storage, read> w: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> hidden: array<vec4f, ${n * W4}>;
@group(0) @binding(8) var<storage, read_write> normed: array<vec4f, ${n * W4}>;
const FREE = 3.0 * ${f(free)};

// Invocation k computes rows 4k to 4k + 3 of every layer, for BATCH vertices.

var<workgroup> sums: array<f32, 64>;
@compute @workgroup_size(64) fn measure(@builtin(local_invocation_index) lane: u32) {
  var s = 0.0;
  for (var i = lane; i < N; i += 64u) { s += dot(verts[i].gradient.xyz, verts[i].gradient.xyz); }
  sums[lane] = s;
  ${barrier}
  if (lane == 0u) {
    for (var j = 1u; j < 64u; j++) { s += sums[j]; }
    scale.rms = max(sqrt(s / FREE), 1e-19);
  }
}

fn softClip(v: vec3f) -> vec3f { return 10.0 * tanh(v / 10.0); }
fn silu(v: vec4f) -> vec4f { return v / (1.0 + exp(-v)); }
fn silu4(m: mat4x4f) -> mat4x4f { return mat4x4f(silu(m[0]), silu(m[1]), silu(m[2]), silu(m[3])); }
fn gelu(v: vec4f) -> vec4f {
  let x = abs(v) * ${f(Math.SQRT1_2)}; let t = 1.0 / (1.0 + 0.3275911 * x);
  let tail = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x);
  return v * select(1.0 - 0.5 * tail, 0.5 * tail, v < vec4f());
}
fn gelu4(m: mat4x4f) -> mat4x4f { return mat4x4f(gelu(m[0]), gelu(m[1]), gelu(m[2]), gelu(m[3])); }

var<workgroup> a: array<mat4x4f, ${W4}>;
var<workgroup> b: array<mat4x4f, ${W4}>;
var<private> s: mat4x4f;
var<private> h: mat4x4f;

@compute @workgroup_size(${W4}) fn encode(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) k: u32) {
  let first = group.x * ${BATCH}u;
  if (k < ${BATCH}u) {
    let i = min(first + k, N - 1u);
    let g = softClip(verts[i].gradient.xyz / scale.rms);
    let last = softClip(verts[i].lastGradient.xyz / scale.rms);
    let moved = softClip(verts[i].lastUpdate.xyz / exp(scale.log.xyz));
    a[0][k] = vec4f(g, last.x); a[1][k] = vec4f(last.yz, moved.xy); a[2][k] = vec4f(moved.z, 0.0, 0.0, 0.0);
  }
  ${barrier}
  ${dense('enc0', 'k', 'a')}
  b[k] = silu4(s);
  ${barrier}
  ${dense('enc1', 'k', 'b')}
  a[k] = s;
  ${barrier}
  h = s;
  ${layerNorm('norm1')}
  for (var v = 0u; v < ${BATCH}u && first + v < N; v++) {
    hidden[(first + v) * ${W4}u + k] = h[v];
    normed[(first + v) * ${W4}u + k] = s[v];
  }
}

@compute @workgroup_size(${W4}) fn block(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) k: u32) {
  let first = group.x * ${BATCH}u;
  for (var v = 0u; v < ${BATCH}u; v++) {
    let i = min(first + v, N - 1u); let start = topo[8u * i + 4u]; let end = topo[8u * i + 5u];
    var mean = vec4f();
    for (var e = start; e < end; e++) { mean += normed[topo[e] * ${W4}u + k]; }
    b[k][v] = mean / f32(end - start);
    h[v] = hidden[i * ${W4}u + k];
  }
  ${barrier}
  ${dense('proj', 'k', 'b')}
  h += s;
  a[k] = h;
  ${barrier}
  ${layerNorm('norm2')}
  ${barrier}
  a[k] = s;
  ${barrier}
  // the wide layer in four parts: one after the other they fit into shared memory
  for (var part = 0u; part < 4u; part++) {
    ${dense('mlp0', `part * ${W4}u + k`, 'a')}
    b[k] = gelu4(s);
    ${barrier}
    ${blocks('h', 'mlp1', `part * ${WIDTH * W4}u + k`, W4, 'b')}
    ${barrier}
  }
  let bias = w[${start.mlp1.b}u + k];
  a[k] = h + mat4x4f(bias, bias, bias, bias);
  ${barrier}
  ${layerNorm('normOut')}
  ${barrier}
  a[k] = s;
  // nobody reads the encoder's output any more: the block's takes its place
  for (var v = 0u; v < ${BATCH}u && first + v < N; v++) { hidden[(first + v) * ${W4}u + k] = s[v]; }
  ${barrier}
  ${dense('dir0', 'k', 'a')}
  b[k] = silu4(s);
  ${barrier}
  if (k == 0u) {
    ${dense('dir1', '0u', 'b')}
    for (var v = 0u; v < ${BATCH}u && first + v < N; v++) { verts[first + v].direction = tanh(s[v]); }
  }
}

var<workgroup> parts: array<vec4f, ${8 * W4}>;
// One value for the whole cloth: only the very first column counts.
@compute @workgroup_size(${8 * W4}) fn control(@builtin(local_invocation_index) lane: u32) {
  let k = lane % ${W4}u; let part = lane / ${W4}u;
  var sum = vec4f();
  for (var i = part; i < N; i += 8u) { sum += hidden[i * ${W4}u + k]; }
  parts[lane] = sum;
  ${barrier}
  if (part == 0u) {
    for (var j = 1u; j < 8u; j++) { sum += parts[j * ${W4}u + k]; }
    a[k][0] = sum / f32(N);
  }
  ${barrier}
  if (part == 0u) {
    ${dense('scale0', 'k', 'a')}
    b[k] = silu4(s);
  }
  ${barrier}
  if (lane == 0u) {
    ${dense('scale1', '0u', 'b')}
    scale.log = clamp(scale.log + 2.0 * tanh(s[0] / 2.0) - 1.0, vec4f(${f(MIN_LOG_SCALE)}), vec4f(${f(MAX_LOG_SCALE)}));
  }
}

@compute @workgroup_size(64) fn follow(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N || verts[i].rest.w > 0.5) { return; }
  let update = vec4f(exp(scale.log.xyz) * verts[i].direction.xyz, 0.0);
  verts[i].x += update;
  verts[i].lastUpdate = update;
  verts[i].lastGradient = verts[i].gradient;
}
`
}

/** `scale`: the buffer with the logarithm of the step's scale, for the checks. */
export function nedo(device: GPUDevice, cloth: Cloth, net: Network): Extra & { scale: GPUBuffer } {
  const { data, start } = packNetwork(net), n = cloth.count, { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage
  const buffer = (size: number) => device.createBuffer({ size, usage: STORAGE | COPY_DST | COPY_SRC })
  const scale = buffer(32), weights = buffer(data.byteLength)
  device.queue.writeBuffer(weights, 0, data)
  return {
    scale, code: shader(cloth, start), passes: ['measure', 'encode', 'block', 'control', 'follow'],
    buffers: [{ buffer: scale }, { buffer: weights, readOnly: true }, { buffer: buffer(16 * W4 * n) }, { buffer: buffer(16 * W4 * n) }],
    iterate(run) {
      run('measure', 1)
      run('encode', Math.ceil(n / BATCH))
      run('block', Math.ceil(n / BATCH))
      run('control', 1)
      run('follow', Math.ceil(n / 64))
    },
    reset: () => device.queue.writeBuffer(scale, 0, new Float32Array(8).fill(INITIAL_LOG_SCALE, 0, 4)),
  }
}
