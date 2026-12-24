// The "textile" half on the GPU: the same time step as CpuCloth in cloth.ts, gradient and network in WGSL. A whole
// frame (several time steps, each with all its iterations) is one submission; positions are read back once at its end.
import { BULK, FALLBACK, GUARD_ROUNDS, HEADER, MAX_STEPS, PHYSICS, restFrame, SHAPE_FLOATS, SLOPE, type Cloth } from './cloth.ts'
import { INITIAL_LOG_SCALE, LAYERS, MAX_LOG_SCALE, MIN_LOG_SCALE, WIDTH, type LayerName, type Network } from './network.ts'
import type { Vec3 } from '../../src/lib/soft.ts'

// Missing from TypeScript's DOM library.
declare const GPUShaderStage: Record<'COMPUTE', number>
declare const GPUMapMode: Record<'READ', number>
declare const GPUBufferUsage: Record<'STORAGE' | 'COPY_DST' | 'COPY_SRC' | 'UNIFORM' | 'MAP_READ' | 'QUERY_RESOLVE', number>

/** Width in vec4. */
const W4 = WIDTH / 4
/** Vertices one network workgroup handles, as the columns of 4x4 matrices: every block of weights that is read serves all four. */
const BATCH = 4
/** Floats of `Vertex` in the shader, and where its fields start. */
const VERTEX = 44, FIELD = { x: 0, gradient: 20, lastUpdate: 28 }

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

/** Per vertex: where its triangles, hinges and neighbours start and end, its mass and stiffness; then those lists. */
function packTopology(c: Cloth) {
  const lists = Array.from({ length: c.count }, () => ({ faces: [] as number[], hinges: [] as number[] }))
  const float = new Float32Array(1), bits = new Uint32Array(float.buffer)
  const f32 = (v: number) => { float[0] = v; return bits[0] }
  const at = (i: number) => [...c.rest.subarray(3 * i, 3 * i + 3)] as Vec3
  for (let f = 0; f < c.area.length; f++) for (let k = 0; k < 3; k++) {
    // turned so that the vertex comes first: its own share is then all it needs to compute
    const [i, a, b] = [0, 1, 2].map((s) => c.faces[3 * f + ((k + s) % 3)]), { dm, area } = restFrame(at(i), at(a), at(b))
    lists[i].faces.push(a, b, ...dm.map(f32), f32(area), 0)
  }
  for (let h = 0; h < c.bend.length; h++) for (let k = 0; k < 4; k++) {
    const ids = c.hinges.subarray(4 * h, 4 * h + 4)
    lists[ids[k]].hinges.push(...ids, k, f32(c.bend[h]), 0, 0)
  }
  const head: number[] = [], body: number[] = []
  const put = (items: ArrayLike<number>) => {
    const from = 8 * c.count + body.length
    body.push(...Array.from(items))
    return [from, 8 * c.count + body.length]
  }
  lists.forEach((l, i) => head.push(...put(l.faces), ...put(l.hinges), ...put(c.neighbours.subarray(c.rowPtr[i], c.rowPtr[i + 1])), f32(c.mass[i]), f32(c.stiff[i])))
  return new Uint32Array([...head, ...body])
}

const f = (v: number) => { const s = String(Math.fround(v)); return /[.e]/.test(s) ? s : `${s}.0` }

function shader(cloth: Cloth, shapeCount: number, start: Record<LayerName, Place>) {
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
struct Vertex { x: vec4f, positions: vec4f, inertial: vec4f, velocity: vec4f, previousVelocity: vec4f,
  gradient: vec4f, lastGradient: vec4f, lastUpdate: vec4f, direction: vec4f, rest: vec4f, pushed: vec4f }
struct Shape { inv: array<vec4f, 3>, centre: vec4f, turned: array<vec4f, 3>, moved: vec4f }
struct Step { offset: vec3f, nedo: f32, dt: f32, guard: f32, shapes: array<Shape, ${shapeCount}> }
struct Plane { normal: vec3f, level: f32, moved: vec4f }
struct Scale { log: vec4f, rms: f32 }
@group(0) @binding(0) var<uniform> step: Step;
@group(0) @binding(1) var<storage, read> topo: array<u32>;
@group(0) @binding(2) var<storage, read_write> verts: array<Vertex, ${n}>;
@group(0) @binding(3) var<storage, read_write> planes: array<Plane, ${n * shapeCount}>;
@group(0) @binding(4) var<storage, read_write> scale: Scale;
@group(0) @binding(5) var<storage, read> w: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> hidden: array<vec4f, ${n * W4}>;
@group(0) @binding(7) var<storage, read_write> normed: array<vec4f, ${n * W4}>;

const N = ${n}u;
const FREE = 3.0 * ${f(free)};

struct Touch { distance: f32, normal: vec3f, moved: vec3f }
fn touch(s: u32, p: vec3f) -> Touch {
  let q = p - step.shapes[s].centre.xyz;
  let a = step.shapes[s].inv[0].xyz; let b = step.shapes[s].inv[1].xyz; let c = step.shapes[s].inv[2].xyz;
  let u = vec3f(dot(a, q), dot(b, q), dot(c, q));
  let k0 = max(length(u), 1e-6);
  let g = a * u.x + b * u.y + c * u.z;
  let k1 = max(length(g), 1e-6); let on = u / k0;
  let moved = step.shapes[s].moved.xyz + vec3f(dot(step.shapes[s].turned[0].xyz, on), dot(step.shapes[s].turned[1].xyz, on), dot(step.shapes[s].turned[2].xyz, on));
  return Touch(k0 * (k0 - 1.0) / k1, g / k1, moved);
}

@compute @workgroup_size(64) fn prepare(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N) { return; }
  let pinned = verts[i].rest.w > 0.5;
  let pin = verts[i].rest.xyz + step.offset;
  if (pinned) { verts[i].positions = vec4f(pin, 0.0); }
  let p = verts[i].positions.xyz;
  for (var s = 0u; s < ${shapeCount}u; s++) {
    let t = touch(s, p);
    planes[i * ${shapeCount}u + s] = Plane(t.normal, dot(p, t.normal) - t.distance, vec4f(t.moved, 0.0));
  }
  let v = verts[i].velocity.xyz;
  var x = select(p + v * step.dt, pin, pinned);
  verts[i].inertial = vec4f(x, 0.0);
  if (!pinned) { x.y -= clamp((verts[i].previousVelocity.y - v.y) * step.dt, 0.0, ${f(PHYSICS.gravity)} * step.dt * step.dt); }
  verts[i].x = vec4f(x, 0.0);
  if (step.nedo < 0.5) { verts[i].lastUpdate = vec4f(); }
  verts[i].pushed = vec4f();
}

fn stretching(i: u32, at: u32) -> vec3f {
  let p = verts[i].x.xyz;
  let a = verts[topo[at]].x.xyz - p; let b = verts[topo[at + 1u]].x.xyz - p;
  let dm = bitcast<vec4f>(vec4u(topo[at + 2u], topo[at + 3u], topo[at + 4u], topo[at + 5u]));
  let area = bitcast<f32>(topo[at + 6u]);
  let f0 = a * dm.x + b * dm.y; let f1 = a * dm.z + b * dm.w;
  let c = cross(f0, f1); let det = dot(c, c); let ratio = sqrt(max(det, 1e-20));
  let slope = select((${f(BULK)} * (ratio - 1.0) - ${f(PHYSICS.triKe)}) / (2.0 * ratio), ${f(SLOPE)}, det < 1e-20);
  let p0 = area * (${f(PHYSICS.triKe)} * f0 + 2.0 * slope * cross(f1, c));
  let p1 = area * (${f(PHYSICS.triKe)} * f1 + 2.0 * slope * cross(c, f0));
  return -p0 * (dm.x + dm.y) - p1 * (dm.z + dm.w);
}

fn across(normal: vec3f, size: f32, g: vec3f) -> vec3f { return (g - normal * dot(normal, g)) / size; }

fn bending(at: u32) -> vec3f {
  let x2 = verts[topo[at + 2u]].x.xyz; let x3 = verts[topo[at + 3u]].x.xyz;
  let x0 = verts[topo[at]].x.xyz; let x1 = verts[topo[at + 1u]].x.xyz;
  let a = x2 - x0; let b = x3 - x0; let c = x3 - x1; let d = x2 - x1; let e = x3 - x2;
  let first = cross(a, b); let second = cross(c, d);
  let al = length(first); let bl = length(second); let el = length(e);
  if (al < 1e-6 || bl < 1e-6 || el < 1e-6) { return vec3f(); }
  let n1 = first / al; let n2 = second / bl; let t = e / el;
  let turn = cross(n1, n2); let cosine = dot(n1, n2); let sine = dot(t, turn);
  let size = bitcast<f32>(topo[at + 5u]) * atan2(sine, cosine) / (cosine * cosine + sine * sine);
  let dc = -sine * size; let ds = cosine * size;
  let g1 = across(n1, al, dc * n2 + ds * cross(n2, t));
  let g2 = across(n2, bl, dc * n1 + ds * cross(t, n1));
  let ge = across(t, el, ds * turn);
  switch topo[at + 4u] {
    case 0u: { return -cross(b, g1) - cross(g1, a); }
    case 1u: { return -cross(d, g2) - cross(g2, c); }
    case 2u: { return cross(b, g1) + cross(g2, c) - ge; }
    default: { return cross(g1, a) + cross(d, g2) + ge; }
  }
}

@compute @workgroup_size(64) fn gradient(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N) { return; }
  if (verts[i].rest.w > 0.5) { verts[i].gradient = vec4f(0.0, 0.0, 0.0, 1.0); return; }
  let head = 8u * i; let x = verts[i].x.xyz;
  let mass = bitcast<f32>(topo[head + 6u]); let inertia = mass / (step.dt * step.dt);
  var g = inertia * (x - verts[i].inertial.xyz) + vec3f(0.0, ${f(PHYSICS.gravity)} * mass, 0.0);
  var diagonal = inertia + bitcast<f32>(topo[head + 7u]);
  for (var at = topo[head]; at < topo[head + 1u]; at += 8u) { g += stretching(i, at); }
  for (var at = topo[head + 2u]; at < topo[head + 3u]; at += 8u) { g += bending(at); }
  let travelled = x - verts[i].positions.xyz;
  for (var s = 0u; s < ${shapeCount}u; s++) {
    let plane = planes[i * ${shapeCount}u + s];
    let depth = ${f(PHYSICS.radius)} - (dot(x, plane.normal) - plane.level);
    if (depth <= 0.0) { continue; }
    let load = ${f(PHYSICS.stiffness / PHYSICS.radius)} * depth * depth;
    g -= load * plane.normal;
    var slip = travelled - plane.moved.xyz;
    slip -= dot(slip, plane.normal) * plane.normal;
    let distance = length(slip); let ratio = min(distance / ${f(PHYSICS.frictionEps)}, 1.0);
    if (distance > 0.0) { g += ${f(PHYSICS.friction)} * load * ratio * (2.0 - ratio) / distance * slip; }
    diagonal += ${f((2 * PHYSICS.stiffness) / PHYSICS.radius)} * depth + ${f((2 * PHYSICS.friction) / PHYSICS.frictionEps)} * load;
  }
  verts[i].gradient = vec4f(g, diagonal);
}

@compute @workgroup_size(64) fn descend(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N || verts[i].rest.w > 0.5) { return; }
  let g = verts[i].gradient;
  let update = ${f(-FALLBACK.rate)} * g.xyz / g.w + ${f(FALLBACK.momentum)} * verts[i].lastUpdate.xyz;
  verts[i].x += vec4f(update, 0.0);
  verts[i].lastUpdate = vec4f(update, 0.0);
}

// ---- the network. Invocation k computes rows 4k to 4k + 3 of every layer, for BATCH vertices.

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

// ---- the clipping guard, see CpuCloth.pushOut

fn closest(a: vec3f, b: vec3f, c: vec3f) -> vec3f {
  let ab = b - a; let ac = c - a; let n = cross(ab, ac); let size = dot(n, n);
  if (size > 0.0) {
    let v = -dot(cross(a, ac), n) / size; let w = -dot(cross(ab, a), n) / size;
    if (v >= 0.0 && w >= 0.0 && v + w <= 1.0) { return a + v * ab + w * ac; }
  }
  var best = a; let p = array(a, b, c);
  for (var k = 0u; k < 3u; k++) {
    let e = p[(k + 1u) % 3u] - p[k];
    let on = p[k] + clamp(-dot(p[k], e) / max(dot(e, e), 1e-20), 0.0, 1.0) * e;
    if (dot(on, on) < dot(best, best)) { best = on; }
  }
  return best;
}

// The push goes through the field direction, which nobody needs between the last iteration and the next.
@compute @workgroup_size(64) fn plan(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N) { return; }
  var way = vec3f();
  for (var at = topo[8u * i]; at < topo[8u * i + 1u]; at += 8u) {
    for (var s = 0u; s < ${shapeCount}u; s++) {
      let centre = step.shapes[s].centre.xyz;
      let a = step.shapes[s].inv[0].xyz; let b = step.shapes[s].inv[1].xyz; let c = step.shapes[s].inv[2].xyz;
      let into = transpose(mat3x3f(a, b, c));
      let u = closest(into * (verts[i].x.xyz - centre), into * (verts[topo[at]].x.xyz - centre), into * (verts[topo[at + 1u]].x.xyz - centre));
      let inside = 1.0 - dot(u, u);
      if (inside <= 0.0) { continue; }
      let g = a * u.x + b * u.y + c * u.z; let normal = g / max(length(g), 1e-6);
      let on = into * normal; let ww = dot(on, on); let uw = dot(u, on);
      way += normal * max((sqrt(uw * uw + ww * inside) - uw) / ww - dot(way, normal), 0.0);
    }
  }
  verts[i].direction = vec4f(way, 0.0);
}

@compute @workgroup_size(64) fn push(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N) { return; }
  verts[i].x += verts[i].direction;
  verts[i].pushed += verts[i].direction;
}

@compute @workgroup_size(64) fn finish(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= N) { return; }
  verts[i].previousVelocity = verts[i].velocity;
  var v = (verts[i].x.xyz - verts[i].pushed.xyz - verts[i].positions.xyz) / step.dt;
  let size = length(verts[i].pushed.xyz);
  if (size > 0.0) {
    // a push only takes the vertex along with the skin, see CpuCloth.finish
    var near = touch(0u, verts[i].x.xyz);
    for (var s = 1u; s < ${shapeCount}u; s++) { let t = touch(s, verts[i].x.xyz); if (t.distance < near.distance) { near = t; } }
    let out = verts[i].pushed.xyz / size;
    v += out * min(size / step.dt, max(dot(near.moved, out) / step.dt - dot(v, out), 0.0));
  }
  verts[i].velocity = vec4f(v, 0.0);
  verts[i].positions = verts[i].x;
}
`
}

const PASSES = ['prepare', 'gradient', 'descend', 'measure', 'encode', 'block', 'control', 'follow', 'plan', 'push', 'finish'] as const

/** `x` after the last time step, `trail` after each of them; `field` reads what only the checks need. */
export interface Solved { x: Float32Array; trail: Float32Array[]; field: (name: 'gradient' | 'lastUpdate') => Float32Array; logScale: Float32Array; milliseconds: number }

export class GpuCloth {
  private constructor(
    private device: GPUDevice, private cloth: Cloth, private pipelines: Record<(typeof PASSES)[number], GPUComputePipeline>,
    private group: GPUBindGroup, private steps: GPUBuffer, private stride: number, private verts: GPUBuffer, private scale: GPUBuffer,
    private back: GPUBuffer, private buffers: GPUBuffer[], private clock?: { set: GPUQuerySet; resolve: GPUBuffer },
  ) {}

  static async create(device: GPUDevice, cloth: Cloth, shapeCount: number, net: Network): Promise<GpuCloth> {
    const { data, start } = packNetwork(net), topology = packTopology(cloth), n = cloth.count
    const module = device.createShaderModule({ code: shader(cloth, shapeCount, start) })
    const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
    if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}: ${m.message}`).join('\n'))
    const layout = device.createBindGroupLayout({
      entries: [0, 1, 2, 3, 4, 5, 6, 7].map((binding) => ({
        binding, visibility: GPUShaderStage.COMPUTE,
        buffer: binding === 0 ? { type: 'uniform' as const, hasDynamicOffset: true } : { type: binding === 1 || binding === 5 ? 'read-only-storage' as const : 'storage' as const },
      })),
    })
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
    const pipelines = Object.fromEntries(await Promise.all(PASSES.map(async (entryPoint) =>
      [entryPoint, await device.createComputePipelineAsync({ layout: pipelineLayout, compute: { module, entryPoint } })])))
    const buffer = (size: number, usage: number) => device.createBuffer({ size, usage })
    const { STORAGE, COPY_DST, COPY_SRC, UNIFORM, MAP_READ, QUERY_RESOLVE } = GPUBufferUsage
    const stepBytes = 4 * (HEADER + SHAPE_FLOATS * shapeCount), stride = Math.ceil(stepBytes / 256) * 256
    const steps = buffer(stride * MAX_STEPS, UNIFORM | COPY_DST)
    const verts = buffer(4 * VERTEX * n, STORAGE | COPY_DST | COPY_SRC), scale = buffer(32, STORAGE | COPY_DST | COPY_SRC)
    const topo = buffer(topology.byteLength, STORAGE | COPY_DST), weights = buffer(data.byteLength, STORAGE | COPY_DST)
    device.queue.writeBuffer(topo, 0, topology)
    device.queue.writeBuffer(weights, 0, data)
    const buffers = [steps, topo, verts, buffer(32 * n * shapeCount, STORAGE), scale, weights, buffer(16 * W4 * n, STORAGE), buffer(16 * W4 * n, STORAGE)]
    const group = device.createBindGroup({ layout, entries: buffers.map((b, binding) => ({ binding, resource: { buffer: b, size: binding === 0 ? stepBytes : undefined } })) })
    const clock = device.features.has('timestamp-query')
      ? { set: device.createQuerySet({ type: 'timestamp', count: 2 }), resolve: buffer(16, QUERY_RESOLVE | COPY_SRC) } : undefined
    const back = buffer(verts.size * MAX_STEPS + 32 + 16, MAP_READ | COPY_DST)
    const solver = new GpuCloth(device, cloth, pipelines as GpuCloth['pipelines'], group, steps, stride, verts, scale, back, [...buffers, back, ...(clock ? [clock.resolve] : [])], clock)
    solver.reset([0, 0, 0])
    return solver
  }

  /** Back to the rest shape (or the given one), at rest, with an empty history. */
  reset(offset: Vec3, start: ArrayLike<number> = this.cloth.rest) {
    const data = new Float32Array(VERTEX * this.cloth.count)
    for (let i = 0; i < this.cloth.count; i++) {
      for (let a = 0; a < 3; a++) {
        data[VERTEX * i + a] = data[VERTEX * i + 4 + a] = start[3 * i + a] + offset[a]
        data[VERTEX * i + 36 + a] = this.cloth.rest[3 * i + a]
      }
      data[VERTEX * i + 39] = this.cloth.pinned[i]
    }
    this.device.queue.writeBuffer(this.verts, 0, data)
    this.device.queue.writeBuffer(this.scale, 0, new Float32Array(8).fill(INITIAL_LOG_SCALE, 0, 4))
  }

  /** Frees the GPU memory. */
  destroy() {
    for (const b of this.buffers) b.destroy()
    this.clock?.set.destroy()
  }

  /** Runs the packed time steps (see packStep) and reads the result back. One call at a time. */
  async solve(steps: Float32Array[], iterations: number): Promise<Solved> {
    if (steps.length > MAX_STEPS) throw new Error(`${steps.length} time steps, at most ${MAX_STEPS}`)
    const n = this.cloth.count, encoder = this.device.createCommandEncoder(), began = performance.now()
    let pass: GPUComputePassEncoder
    const run = (name: (typeof PASSES)[number], groups: number) => {
      pass.setPipeline(this.pipelines[name])
      pass.dispatchWorkgroups(groups)
    }
    const all = Math.ceil(n / 64), batches = Math.ceil(n / BATCH)
    steps.forEach((step, s) => {
      this.device.queue.writeBuffer(this.steps, s * this.stride, step)
      const timestampWrites = this.clock && {
        querySet: this.clock.set, ...(s === 0 && { beginningOfPassWriteIndex: 0 }), ...(s === steps.length - 1 && { endOfPassWriteIndex: 1 }),
      }
      pass = encoder.beginComputePass(s === 0 || s === steps.length - 1 ? { timestampWrites } : {})
      pass.setBindGroup(0, this.group, [s * this.stride])
      run('prepare', all)
      for (let i = 0; i < iterations; i++) {
        run('gradient', all)
        if (step[3] === 1) {
          run('measure', 1)
          run('encode', batches)
          run('block', batches)
          run('control', 1)
          run('follow', all)
        } else run('descend', all)
      }
      for (let round = 0; step[5] === 1 && round < GUARD_ROUNDS; round++) {
        run('plan', all)
        run('push', all)
      }
      run('finish', all)
      pass.end()
      encoder.copyBufferToBuffer(this.verts, 0, this.back, s * this.verts.size, this.verts.size)
    })
    const end = steps.length * this.verts.size
    encoder.copyBufferToBuffer(this.scale, 0, this.back, end, 32)
    if (this.clock) {
      encoder.resolveQuerySet(this.clock.set, 0, 2, this.clock.resolve, 0)
      encoder.copyBufferToBuffer(this.clock.resolve, 0, this.back, end + 32, 16)
    }
    this.device.queue.submit([encoder.finish()])
    await this.back.mapAsync(GPUMapMode.READ, 0, end + 48)
    const wall = performance.now() - began, bytes = this.back.getMappedRange(0, end + 48).slice(0)
    this.back.unmap()
    const data = new Float32Array(bytes, 0, end / 4)
    const field = (name: keyof typeof FIELD, step = steps.length - 1) => {
      const out = new Float32Array(3 * n)
      for (let i = 0, o = step * VERTEX * n + FIELD[name]; i < out.length; i += 3, o += VERTEX) {
        out[i] = data[o]
        out[i + 1] = data[o + 1]
        out[i + 2] = data[o + 2]
      }
      return out
    }
    const [from, to] = new BigUint64Array(bytes.slice(end + 32))
    const trail = steps.map((_, s) => field('x', s))
    return {
      x: trail[steps.length - 1], trail, field, logScale: new Float32Array(bytes, end, 3),
      milliseconds: this.clock ? Number(to - from) / 1e6 : wall,
    }
  }
}

export async function requestDevice(): Promise<GPUDevice> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('WebGPU is not available here')
  return adapter.requestDevice({ requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] })
}
