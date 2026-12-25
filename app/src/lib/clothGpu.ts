// The time step of a garment on the GPU (WebGPU, WGSL): the same as the CPU reference on the branch feature/soft-textile, which
// reimplements NeDO's (see cloth.ts), with an optimiser of our own. A whole update (several time steps, each with all its
// iterations) is one submission; the positions after each step are read back once at its end.
import { BULK, DRAG, FALLBACK, GUARD_ROUNDS, HEADER, MAX_STEPS, PHYSICS, restFrame, SHAPE_FLOATS, SLOPE, type Cloth } from './cloth.ts'
import type { Vec3 } from './soft.ts'

// Missing from TypeScript's DOM library.
declare const GPUShaderStage: Record<'COMPUTE', number>
declare const GPUMapMode: Record<'READ', number>
declare const GPUBufferUsage: Record<'STORAGE' | 'COPY_DST' | 'COPY_SRC' | 'UNIFORM' | 'MAP_READ' | 'QUERY_RESOLVE', number>

/** Floats of `Vertex` in the shader, and where its fields start. */
const VERTEX = 44, FIELD = { gradient: 20, lastUpdate: 28 }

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
    lists[ids[k]].hinges.push(...ids, k, f32(c.bend[h]), f32(c.fold[h]), 0)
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

export const f = (v: number) => { const s = String(Math.fround(v)); return /[.e]/.test(s) ? s : `${s}.0` }

function shader(cloth: Cloth, shapeCount: number) {
  const n = cloth.count
  return /* wgsl */ `
struct Vertex { x: vec4f, positions: vec4f, inertial: vec4f, velocity: vec4f, previousVelocity: vec4f,
  gradient: vec4f, lastGradient: vec4f, lastUpdate: vec4f, direction: vec4f, rest: vec4f, pushed: vec4f }
struct Shape { inv: array<vec4f, 3>, centre: vec4f, turned: array<vec4f, 3>, moved: vec4f }
struct Step { offset: vec3f, nedo: f32, dt: f32, guard: f32, count: f32, index: f32, shapes: array<Shape, ${shapeCount}>${cloth.driven ? `, targets: array<vec4f, ${n}>` : ''} }
struct Plane { normal: vec3f, level: f32, moved: vec4f }
@group(0) @binding(0) var<uniform> step: Step;
@group(0) @binding(1) var<storage, read> topo: array<u32>;
@group(0) @binding(2) var<storage, read_write> verts: array<Vertex, ${n}>;
@group(0) @binding(3) var<storage, read_write> planes: array<Plane, ${n * shapeCount}>;
@group(0) @binding(4) var<storage, read_write> trail: array<vec4f, ${n * MAX_STEPS}>;

const N = ${n}u;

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
  let pin = ${cloth.driven ? 'step.targets[i].xyz' : 'verts[i].rest.xyz + step.offset'};
  if (pinned) { verts[i].positions = vec4f(pin, 0.0); }
  let p = verts[i].positions.xyz;
  for (var s = 0u; s < ${shapeCount}u; s++) {
    let t = touch(s, p);
    let inset = planes[i * ${shapeCount}u + s].moved.w;
    planes[i * ${shapeCount}u + s] = Plane(t.normal, dot(p, t.normal) - t.distance - inset, vec4f(t.moved, inset));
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
  var off = atan2(sine, cosine) - bitcast<f32>(topo[at + 6u]);
  off -= ${f(2 * Math.PI)} * round(off / ${f(2 * Math.PI)});
  let size = bitcast<f32>(topo[at + 5u]) * off / (cosine * cosine + sine * sine);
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
  ${cloth.driven ? 'let pull = mass * step.targets[i].w; g += pull * (x - step.targets[i].xyz); diagonal += pull;' : ''}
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
  var way = vec3f(); var reach = 0.0;
  for (var at = topo[8u * i]; at < topo[8u * i + 1u]; at += 8u) {
    reach = max(reach, max(distance(verts[i].x.xyz, verts[topo[at]].x.xyz), distance(verts[i].x.xyz, verts[topo[at + 1u]].x.xyz)));
  }
  for (var s = 0u; s < ${shapeCount}u; s++) {
    // farther away than the triangles reach, with 1 cm to spare
    let plane = planes[i * ${shapeCount}u + s];
    if (dot(verts[i].x.xyz, plane.normal) - plane.level - plane.moved.w > reach + 0.01) { continue; }
    let centre = step.shapes[s].centre.xyz;
    let a = step.shapes[s].inv[0].xyz; let b = step.shapes[s].inv[1].xyz; let c = step.shapes[s].inv[2].xyz;
    let into = transpose(mat3x3f(a, b, c));
    for (var at = topo[8u * i]; at < topo[8u * i + 1u]; at += 8u) {
      let u = closest(into * (verts[i].x.xyz - centre), into * (verts[topo[at]].x.xyz - centre), into * (verts[topo[at + 1u]].x.xyz - centre));
      let inside = 1.0 - dot(u, u);
      if (inside <= 0.0) { continue; }
      let g = a * u.x + b * u.y + c * u.z; let normal = g / max(length(g), 1e-6);
      let on = into * normal; let ww = dot(on, on); let uw = dot(u, on);
      let free = min(plane.moved.w, min(planes[topo[at] * ${shapeCount}u + s].moved.w, planes[topo[at + 1u] * ${shapeCount}u + s].moved.w));
      way += normal * max(max((sqrt(uw * uw + ww * inside) - uw) / ww - free, 0.0) - dot(way, normal), 0.0);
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
  var v = (verts[i].x.xyz - verts[i].pushed.xyz - verts[i].positions.xyz) / step.dt${cloth.driven ? ` * (1.0 - ${f(DRAG)} * step.dt)` : ''};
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
  trail[u32(step.index) * N + i] = verts[i].x;
}
`
}

const PASSES = ['prepare', 'gradient', 'descend', 'plan', 'push', 'finish'] as const
type Run = (pass: string, groups: number) => void

/** Another optimiser on the same energy, to compare the fallback with; only the prototype has one. */
export interface Extra {
  code: string
  passes: readonly string[]
  /** Bound from 5 on. */
  buffers: { buffer: GPUBuffer; readOnly?: boolean }[]
  iterate: (run: Run) => void
  reset: () => void
}

/** `x` after the last time step, `trail` after each of them. */
export interface Solved { x: Float32Array; trail: Float32Array[]; milliseconds: number }

export class GpuCloth {
  private constructor(
    private device: GPUDevice, private cloth: Cloth, private pipelines: Record<string, GPUComputePipeline>, private group: GPUBindGroup,
    private steps: GPUBuffer, private stride: number, private verts: GPUBuffer, private trail: GPUBuffer, private back: GPUBuffer,
    private buffers: GPUBuffer[], private extra?: Extra, private clock?: { set: GPUQuerySet; resolve: GPUBuffer },
  ) {}

  static async create(device: GPUDevice, cloth: Cloth, shapeCount: number, extra?: Extra): Promise<GpuCloth> {
    const topology = packTopology(cloth), n = cloth.count
    const module = device.createShaderModule({ code: shader(cloth, shapeCount) + (extra?.code ?? '') })
    const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === 'error')
    if (errors.length) throw new Error(errors.map((m) => `${m.lineNum}: ${m.message}`).join('\n'))
    const readOnly = [false, true, false, false, false, ...(extra?.buffers.map((b) => !!b.readOnly) ?? [])]
    const layout = device.createBindGroupLayout({
      entries: readOnly.map((only, binding) => ({
        binding, visibility: GPUShaderStage.COMPUTE,
        buffer: binding === 0 ? { type: 'uniform' as const, hasDynamicOffset: true } : { type: only ? 'read-only-storage' as const : 'storage' as const },
      })),
    })
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] })
    const pipelines = Object.fromEntries(await Promise.all([...PASSES, ...(extra?.passes ?? [])].map(async (entryPoint) =>
      [entryPoint, await device.createComputePipelineAsync({ layout: pipelineLayout, compute: { module, entryPoint } })])))
    const buffer = (size: number, usage: number) => device.createBuffer({ size, usage })
    const { STORAGE, COPY_DST, COPY_SRC, UNIFORM, MAP_READ, QUERY_RESOLVE } = GPUBufferUsage
    const stepBytes = 4 * (HEADER + SHAPE_FLOATS * shapeCount + (cloth.driven ? 4 * n : 0)), stride = Math.ceil(stepBytes / 256) * 256
    const steps = buffer(stride * MAX_STEPS, UNIFORM | COPY_DST)
    const verts = buffer(4 * VERTEX * n, STORAGE | COPY_DST | COPY_SRC), trail = buffer(16 * n * MAX_STEPS, STORAGE | COPY_SRC)
    const topo = buffer(topology.byteLength, STORAGE | COPY_DST)
    device.queue.writeBuffer(topo, 0, topology)
    const planes = buffer(32 * n * shapeCount, STORAGE | COPY_DST), start0 = new Float32Array(8 * n * shapeCount)
    cloth.inset?.forEach((v, k) => { start0[8 * k + 7] = v })
    device.queue.writeBuffer(planes, 0, start0)
    const buffers = [steps, topo, verts, planes, trail, ...(extra?.buffers.map((b) => b.buffer) ?? [])]
    const group = device.createBindGroup({ layout, entries: buffers.map((b, binding) => ({ binding, resource: { buffer: b, size: binding === 0 ? stepBytes : undefined } })) })
    const clock = device.features.has('timestamp-query')
      ? { set: device.createQuerySet({ type: 'timestamp', count: 2 }), resolve: buffer(16, QUERY_RESOLVE | COPY_SRC) } : undefined
    const back = buffer(trail.size + 16, MAP_READ | COPY_DST)
    const solver = new GpuCloth(device, cloth, pipelines, group, steps, stride, verts, trail, back, [...buffers, back, ...(clock ? [clock.resolve] : [])], extra, clock)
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
    this.extra?.reset()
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
    const run: Run = (name, groups) => {
      pass.setPipeline(this.pipelines[name])
      pass.dispatchWorkgroups(groups)
    }
    const all = Math.ceil(n / 64)
    steps.forEach((step, s) => {
      step[7] = s
      this.device.queue.writeBuffer(this.steps, s * this.stride, step)
      const timestampWrites = this.clock && {
        querySet: this.clock.set, ...(s === 0 && { beginningOfPassWriteIndex: 0 }), ...(s === steps.length - 1 && { endOfPassWriteIndex: 1 }),
      }
      pass = encoder.beginComputePass(s === 0 || s === steps.length - 1 ? { timestampWrites } : {})
      pass.setBindGroup(0, this.group, [s * this.stride])
      run('prepare', all)
      for (let i = 0; i < iterations; i++) {
        run('gradient', all)
        if (step[3] === 1) this.extra!.iterate(run)
        else run('descend', all)
      }
      for (let round = 0; step[5] === 1 && round < GUARD_ROUNDS; round++) {
        run('plan', all)
        run('push', all)
      }
      run('finish', all)
      pass.end()
    })
    const end = 16 * n * steps.length
    encoder.copyBufferToBuffer(this.trail, 0, this.back, 0, end)
    if (this.clock) {
      encoder.resolveQuerySet(this.clock.set, 0, 2, this.clock.resolve, 0)
      encoder.copyBufferToBuffer(this.clock.resolve, 0, this.back, end, 16)
    }
    this.device.queue.submit([encoder.finish()])
    await this.back.mapAsync(GPUMapMode.READ, 0, end + 16)
    const wall = performance.now() - began, bytes = this.back.getMappedRange(0, end + 16), data = new Float32Array(bytes, 0, end / 4)
    const trail = steps.map((_, s) => vectors(data, 4 * n * s, 4, n)), [from, to] = new BigUint64Array(bytes.slice(end))
    this.back.unmap()
    return { x: trail[steps.length - 1], trail, milliseconds: this.clock ? Number(to - from) / 1e6 : wall }
  }

  /** Reads a buffer of floats back; for the checks. */
  async read(buffer: GPUBuffer): Promise<Float32Array> {
    const back = this.device.createBuffer({ size: buffer.size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), encoder = this.device.createCommandEncoder()
    encoder.copyBufferToBuffer(buffer, 0, back, 0, buffer.size)
    this.device.queue.submit([encoder.finish()])
    await back.mapAsync(GPUMapMode.READ)
    const out = new Float32Array(back.getMappedRange().slice(0))
    back.destroy()
    return out
  }

  /** What the last iteration left per vertex; for the checks. */
  async field(name: keyof typeof FIELD): Promise<Float32Array> {
    return vectors(await this.read(this.verts), FIELD[name], VERTEX, this.cloth.count)
  }
}

/** `n` vectors, one every `stride` numbers from `start` on. */
function vectors(data: Float32Array, start: number, stride: number, n: number) {
  const out = new Float32Array(3 * n)
  for (let i = 0, o = start; i < out.length; i += 3, o += stride) {
    out[i] = data[o]
    out[i + 1] = data[o + 1]
    out[i + 2] = data[o + 2]
  }
  return out
}

export async function requestDevice(): Promise<GPUDevice> {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter) throw new Error('WebGPU is not available here')
  return adapter.requestDevice({ requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] })
}
