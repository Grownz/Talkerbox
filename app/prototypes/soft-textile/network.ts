// NeDO's learned optimiser (github.com/zhojyu/nedo, Apache-2.0, nedo/nn/network.py), inference only: the CPU reference.

export const WIDTH = 96
export const INITIAL_LOG_SCALE = Math.log(1e-4)
export const MIN_LOG_SCALE = -20
/** Half of NeDO's contact query radius (2 cm) times its safety factor: no update is longer than this on one axis. */
export const MAX_LOG_SCALE = Math.log(0.5 * 0.85 * 0.02)

/** Name, outputs, inputs, in file order. Each is a row-major weight, then a bias; a layer norm is stored as one input wide. */
export const LAYERS = [
  ['enc0', 96, 9], ['enc1', 96, 96],
  ['norm1', 96, 1], ['proj', 96, 96],
  ['norm2', 96, 1], ['mlp0', 384, 96], ['mlp1', 96, 384],
  ['normOut', 96, 1],
  ['dir0', 96, 96], ['dir1', 3, 96],
  ['scale0', 96, 96], ['scale1', 3, 96],
] as const
export type LayerName = (typeof LAYERS)[number][0]

export interface Layer { out: number; in: number; weight: Float32Array; bias: Float32Array }
export type Network = Record<LayerName, Layer>

export const PARAMETERS = LAYERS.reduce((n, [, out, inn]) => n + out * inn + out, 0)

export function network(flat: Float32Array): Network {
  if (flat.length !== PARAMETERS) throw new Error(`${flat.length} weights, expected ${PARAMETERS}`)
  let at = 0
  const take = (n: number) => flat.subarray(at, (at += n))
  return Object.fromEntries(LAYERS.map(([name, out, inn]) => [name, { out, in: inn, weight: take(out * inn), bias: take(out) }])) as Network
}

/** Small deterministic generator, 0 to 1. */
export function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Untrained weights of the right shapes, for tests and timing only. */
export function randomWeights(seed = 1): Float32Array {
  const r = random(seed)
  return Float32Array.from(LAYERS.flatMap(([, out, inn]) =>
    Array.from({ length: out * inn + out }, (_, i) => (inn === 1 ? (i < out ? 1 : 0) : (2 * r() - 1) / Math.sqrt(inn)))))
}

const linear = (l: Layer, x: Float64Array) => {
  const y = new Float64Array(l.out)
  for (let o = 0; o < l.out; o++) {
    let s = l.bias[o]
    for (let i = 0; i < l.in; i++) s += l.weight[o * l.in + i] * x[i]
    y[o] = s
  }
  return y
}
const norm = (l: Layer, x: Float64Array) => {
  const mean = x.reduce((s, v) => s + v, 0) / x.length
  const scale = 1 / Math.sqrt(x.reduce((s, v) => s + (v - mean) ** 2, 0) / x.length + 1e-5)
  return x.map((v, i) => (v - mean) * scale * l.weight[i] + l.bias[i])
}
const silu = (v: number) => v / (1 + Math.exp(-v))
/** Exact (erf) GELU; erf by Abramowitz and Stegun 7.1.26, error below 1.5e-7, the same formula as in the shader. */
export function gelu(v: number): number {
  const x = Math.abs(v) * Math.SQRT1_2, t = 1 / (1 + 0.3275911 * x)
  const tail = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x)
  return v * (v < 0 ? tail / 2 : 1 - tail / 2)
}
export const softClip = (v: number) => 10 * Math.tanh(v / 10)

/** Directions (3 per vertex, -1 to 1) and the change of the log scale, from 9 features per vertex. */
export function forward(net: Network, features: Float64Array, rowPtr: Uint32Array, neighbours: Uint32Array) {
  const n = rowPtr.length - 1, direction = new Float64Array(3 * n), pooled = new Float64Array(WIDTH)
  const hidden: Float64Array[] = [], normed: Float64Array[] = []
  for (let i = 0; i < n; i++) {
    hidden[i] = linear(net.enc1, linear(net.enc0, features.subarray(9 * i, 9 * i + 9)).map(silu))
    normed[i] = norm(net.norm1, hidden[i])
  }
  for (let i = 0; i < n; i++) {
    const mean = new Float64Array(WIDTH), count = rowPtr[i + 1] - rowPtr[i]
    for (let e = rowPtr[i]; e < rowPtr[i + 1]; e++) for (let k = 0; k < WIDTH; k++) mean[k] += normed[neighbours[e]][k] / count
    const moved = linear(net.proj, mean), x = hidden[i].map((v, k) => v + moved[k])
    const more = linear(net.mlp1, linear(net.mlp0, norm(net.norm2, x)).map(gelu))
    const out = norm(net.normOut, x.map((v, k) => v + more[k]))
    direction.set(linear(net.dir1, linear(net.dir0, out).map(silu)).map(Math.tanh), 3 * i)
    for (let k = 0; k < WIDTH; k++) pooled[k] += out[k] / n
  }
  const scale = linear(net.scale1, linear(net.scale0, pooled).map(silu)).map((v) => 2 * Math.tanh(v / 2) - 1)
  return { direction, scale }
}
