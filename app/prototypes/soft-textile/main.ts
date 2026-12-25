import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { clipping, type Clipping } from './clipping.ts'
import { CENTRES, deform, garment, SHAPE_COUNT, torso } from './figure.ts'
import { GpuCloth, requestDevice } from '../../src/lib/clothGpu.ts'
import { nedo } from './nedo.ts'
import { cost, evaluate, parity, reference, stress, type Recording } from './measure.ts'
import { between, Motion, type Moment } from './motion.ts'
import { network, PARAMETERS, randomWeights } from './network.ts'
import { Pacer } from '../../src/lib/clothPace.ts'
import { LEVELS, stepsOf, type Level, type Setting } from '../../src/lib/clothQuality.ts'
import type { Optimiser } from './cloth.ts'

const DRAG_GAIN = 6, GRAB_RADIUS = 0.085

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const report = (text: string) => { $('report').textContent = text }

// ---- scene

const renderer = new THREE.WebGLRenderer({ antialias: true })
document.body.prepend(renderer.domElement)
renderer.setPixelRatio(devicePixelRatio)
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, 1, 0.05, 10)
scene.background = new THREE.Color(0x23262d)
camera.position.set(0.25, 0.12, 1.35)
const controls = new OrbitControls(camera, renderer.domElement)
controls.target.set(0, -0.06, 0)
controls.update()
const key = new THREE.DirectionalLight(0xffffff, 2.6)
key.position.set(1, 1.6, 1.4)
scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x50483f, 1.5), key)

function resize() {
  renderer.setSize(innerWidth, innerHeight)
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
}
addEventListener('resize', resize)
resize()

/** A mesh whose vertices are written anew for every drawn frame. */
class Moving {
  mesh: THREE.Mesh
  /** Vertices whose normals can change, and every triangle around them. */
  private near: number[]
  private around: number[] = []

  constructor(start: Float32Array, index: ArrayLike<number>, moving: Iterable<number>, material: THREE.Material) {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(start.slice(), 3).setUsage(THREE.DynamicDrawUsage))
    geometry.setIndex([...Array.from(index)])
    geometry.computeVertexNormals()
    const touching = (set: Set<number>) => {
      const found: number[] = []
      for (let t = 0; t < index.length; t += 3) if (set.has(index[t]) || set.has(index[t + 1]) || set.has(index[t + 2])) found.push(index[t], index[t + 1], index[t + 2])
      return found
    }
    this.near = [...new Set(touching(new Set(moving)))]
    this.around = touching(new Set(this.near))
    this.mesh = new THREE.Mesh(geometry, material)
    this.mesh.frustumCulled = false
    scene.add(this.mesh)
  }

  get positions() { return this.mesh.geometry.attributes.position.array as Float32Array }

  /** After `positions` has changed. */
  changed() {
    const { position, normal } = this.mesh.geometry.attributes
    this.normals(this.positions, normal.array as Float32Array)
    position.needsUpdate = normal.needsUpdate = true
  }

  private normals(p: Float32Array, n: Float32Array) {
    const { near, around } = this
    for (const v of near) n[3 * v] = n[3 * v + 1] = n[3 * v + 2] = 0
    for (let t = 0; t < around.length; t += 3) {
      const a = 3 * around[t], b = 3 * around[t + 1], c = 3 * around[t + 2]
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
      const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
      for (const i of [a, b, c]) {
        n[i] += x
        n[i + 1] += y
        n[i + 2] += z
      }
    }
    for (const v of near) {
      const size = Math.hypot(n[3 * v], n[3 * v + 1], n[3 * v + 2]) || 1
      for (let k = 3 * v; k < 3 * v + 3; k++) n[k] /= size
    }
  }
}
const figure = torso(), cloth = garment()
const body = new Moving(figure.position, figure.index, figure.skin.map(([v]) => v), new THREE.MeshStandardMaterial({ color: 0xc9a48c, roughness: 0.75 }))
const top = new Moving(Float32Array.from(cloth.rest), cloth.faces, cloth.faces, new THREE.MeshStandardMaterial({ color: 0x3f7f8f, roughness: 0.9, side: THREE.DoubleSide }))

// ---- weights and solver

/** The converted checkpoint, or null when there is none. The dev server answers a missing file with a web page. */
async function loadWeights() {
  const answer = await fetch('./weights/nedo.bin')
  if (!answer.ok || answer.headers.get('content-type')?.includes('text/html')) return null
  const bytes = await answer.arrayBuffer()
  if (bytes.byteLength !== 4 * PARAMETERS) throw new Error(`weights/nedo.bin has ${bytes.byteLength} bytes, expected ${4 * PARAMETERS}`)
  return network(new Float32Array(bytes))
}

const motion = new Motion()
const pacer: Pacer<Moment> = new Pacer({ poses: motion.poses, offset: motion.offset }, (l) => {
  const step = motion.advance(l.dt, l.optimiser)
  return { step, moment: { poses: motion.poses, offset: motion.offset } }
}, () => pacer.solver?.reset(motion.offset))

async function start() {
  const device = await requestDevice(), net = await loadWeights().catch((e: Error) => { pacer.note = e.message; return null })
  device.addEventListener('uncapturederror', (e) => { pacer.note = (e as GPUUncapturedErrorEvent).error.message })
  void device.lost.then((e) => { pacer.solver = null; pacer.note = `GPU device lost: ${e.message}` })
  // without a checkpoint the network never runs; its buffer still needs some numbers
  await pacer.warmUp(await GpuCloth.create(device, cloth, SHAPE_COUNT, nedo(device, cloth, net ?? network(randomWeights()))))
  const select = $<HTMLSelectElement>('optimiser')
  select.add(new Option('Fallback descent (not NeDO)', 'fallback'))
  const learned = new Option(net ? 'NeDO, pretrained (slower)' : 'NeDO: no weights', 'nedo')
  learned.disabled = !net
  select.add(learned)
  select.onchange = () => { pacer.active = select.value as Optimiser }

  /** Runs a check while the live cloth waits, so that they do not share the GPU. */
  const check = async (name: string, run: () => Promise<unknown>) => {
    pacer.paused = true
    report(`${name} ...`)
    try {
      const result = await run()
      report(`${name}\n${JSON.stringify(result, null, 1)}`)
      return result
    } catch (e) {
      report(`${name} failed: ${(e as Error).message}`)
    } finally { pacer.paused = false }
  }
  $('parity').onclick = () => check('GPU against CPU', () => parity(device, cloth, net))
  $('stress').onclick = () => check('Stress test, 3x motion, guard off and on', () => stress(device, cloth, net ?? network(randomWeights()), pacer.level))
  $('cost').onclick = () => check('Cost per iteration', () => cost(device, cloth))
  let against: Recording | undefined
  Object.assign(window, {
    softTextile: {
      motion,
      /** A fixed level instead of the automatic one, for example { optimiser: 'fallback', dt: 1 / 300, iterations: 10, rate: 30 }; null to undo. */
      use: (l: Level | null) => { if (l?.optimiser !== 'nedo' || net) pacer.fixed = l },
      levels: LEVELS,
      state: () => ({ fps, updates, solveMs: pacer.solveMs, solves: pacer.solves, stalls: pacer.stalls, shown: pacer.shown, level: pacer.level, note: pacer.note }),
      parity: () => check('GPU against CPU', () => parity(device, cloth, net)),
      cost: () => check('Cost per iteration', () => cost(device, cloth)),
      stress: (l: Level = pacer.level, strength = 3) => check('Stress test', () => stress(device, cloth, net ?? network(randomWeights()), l, strength)),
      evaluate: (s: Setting) => check('Scripted motion', async () => {
        if (s.optimiser === 'nedo' && !net) throw new Error('no weights')
        const any = net ?? network(randomWeights())
        return evaluate(device, cloth, any, s, (against ??= await reference(device, cloth, any)))
      }),
    },
  })
}

// ---- controls

$('shake').onclick = () => {
  motion.shaking = !motion.shaking
  $('shake').setAttribute('aria-pressed', String(motion.shaking))
  $('shake').textContent = motion.shaking ? 'Stop shaking' : 'Shake'
}
$<HTMLInputElement>('soft').onchange = (e) => { motion.softOn = (e.target as HTMLInputElement).checked }
$<HTMLInputElement>('guard').onchange = (e) => { motion.guard = (e.target as HTMLInputElement).checked }
$<HTMLInputElement>('cloth').onchange = (e) => {
  pacer.cloth = top.mesh.visible = (e.target as HTMLInputElement).checked
  if (pacer.cloth) pacer.solver?.reset(motion.offset)
}

const held = new Map<number, { side: number; x: number; y: number }>()
const canvas = renderer.domElement
// before OrbitControls sees it: a drag on a mass must not turn the view
canvas.addEventListener('pointerdown', (e) => {
  const metres = metresPerPixel()
  let best = -1, reach = GRAB_RADIUS / metres
  CENTRES.forEach((c, side) => {
    const p = new THREE.Vector3(...c).add(new THREE.Vector3(...motion.offset)).project(camera)
    const d = Math.hypot((p.x * 0.5 + 0.5) * innerWidth - e.clientX, (0.5 - p.y * 0.5) * innerHeight - e.clientY)
    if (d < reach) [best, reach] = [side, d]
  })
  if (best < 0 || !motion.softOn) return
  e.stopImmediatePropagation()
  canvas.setPointerCapture(e.pointerId)
  held.set(e.pointerId, { side: best, x: e.clientX, y: e.clientY })
}, { capture: true })
canvas.addEventListener('pointermove', (e) => {
  const grip = held.get(e.pointerId)
  if (!grip) return
  const gain = metresPerPixel() * DRAG_GAIN, v = motion.soft.masses[grip.side].v
  const push = new THREE.Vector3((e.clientX - grip.x) * gain, (grip.y - e.clientY) * gain, 0).applyQuaternion(camera.quaternion)
  v[0] += push.x
  v[1] += push.y
  v[2] += push.z
  Object.assign(grip, { x: e.clientX, y: e.clientY })
})
for (const type of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(type, (e) => held.delete(e.pointerId))
const metresPerPixel = () => (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.position.distanceTo(controls.target)) / innerHeight

// ---- loop

function present(now: Moment) {
  deform(figure.position, figure.skin, now.poses, body.positions, motion.guard)
  body.mesh.position.set(...now.offset)
  body.changed()
  if (!now.x) return
  top.positions.set(now.x)
  top.changed()
}

/** Skin showing through the cloth as drawn right now, and the worst since the guard was last switched. */
let worst = { guard: true, count: 0, depth: 0 }
function pierced() {
  // the cloth is drawn in the world, the body in its own frame
  const now = clipping(body.positions, figure.index, top.positions.map((v, i) => v - body.mesh.position.getComponent(i % 3)), cloth.faces)
  if (worst.guard !== motion.guard) worst = { guard: motion.guard, count: 0, depth: 0 }
  worst.count = Math.max(worst.count, now.count)
  worst.depth = Math.max(worst.depth, now.depth)
  const text = (c: Pick<Clipping, 'count' | 'depth'>) => `${c.count} points, ${(1000 * c.depth).toFixed(1)} mm`
  return `\nClipping: ${text(now)}\nWorst seen: ${text(worst)}`
}

let last = performance.now(), frames = 0, counted = last, fps = 0, updates = 0, solvesBefore = 0
renderer.setAnimationLoop((now) => {
  present(between(...pacer.tick(now - last)))
  last = now
  renderer.render(scene, camera)
  frames++
  if (now - counted > 500) {
    fps = (1000 * frames) / (now - counted)
    updates = (1000 * (pacer.solves - solvesBefore)) / (now - counted)
    ;[counted, frames, solvesBefore] = [now, 0, pacer.solves]
    const l = pacer.level, on = pacer.solver && pacer.cloth, q = pacer.quality[l.optimiser]
    $('readout').textContent = `${fps.toFixed(0)} fps, cloth ${on ? `${updates.toFixed(0)} updates/s` : 'off'}`
      + (on ? `\n${l.optimiser === 'nedo' ? 'NeDO, pretrained weights' : 'Fallback descent, not NeDO'}\nLevel ${pacer.fixed ? 'fixed' : `${q.index + 1} of ${q.levels.length}`}: ${l.rate}/s, ${stepsOf(l)} steps x ${l.iterations}\nGPU ${pacer.solveMs.toFixed(1)} ms per update` : '')
      + (on && $<HTMLInputElement>('count').checked ? pierced() : '') + (pacer.note ? `\n${pacer.note}` : '')
  }
})

start().catch((e: Error) => {
  pacer.note = `Cloth is off: ${e.message}`
  pacer.cloth = top.mesh.visible = false
  pacer.ready = true
})
