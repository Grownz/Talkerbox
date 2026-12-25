// The page for a real model: load a file, pick a garment, compare simulated cloth with plain skinning in the same motion.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { packStep, type Shape } from './cloth.ts'
import { clipping } from './clipping.ts'
import { pose, Script, type Stance } from './wearer.ts'
import { Garment } from '../../src/lib/cloth3d.ts'
import { Skin, skinnedOf } from '../../src/lib/clothBody.ts'
import { reduce, type Welded } from '../../src/lib/clothFit.ts'
import { GpuCloth, requestDevice } from '../../src/lib/clothGpu.ts'
import { Pacer } from '../../src/lib/clothPace.ts'
import { LEVELS, Quality, stepsOf, type Level } from '../../src/lib/clothQuality.ts'
import { defaultLook3d } from '../../src/lib/look3d.ts'
import { loadVrm, VrmPuppet, type MeshPart, type Vrm3d } from '../../src/lib/vrmPuppet.ts'

/** Most seconds a frame moves the spring bones by, as in the app. */
const MAX_DT = 0.1

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const report = (text: string) => { $('report').textContent = text }
const still: Stance = [0, 0, 0, 0]

/** The garment as the app wears it (cloth3d.ts), driven by the page's script instead of the app's animation. */
interface Worn {
  garment: Garment; solver: GpuCloth; pacer: Pacer<Moment>
  /** For the counter: the skin as it is and tucked in, and a rougher surface of the body. */
  bodySkin: Skin; tuckedSkin: Skin; solid: Uint32Array; about: string
}
interface Moment { time: number; x: Float32Array | null; stance: Stance }

let device: GPUDevice | null = null, puppet: VrmPuppet | null = null, view: Vrm3d | null = null, worn: Worn | null = null, note = ''
let controls: OrbitControls | null = null, busy = false
const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 50), script = new Script()
const ghosts = new THREE.Group()

/** The three numbers per vertex of the solver's four. */
const placed = (goal: Float32Array) => goal.filter((_, k) => k % 4 < 3)

/** The body in a few hundred triangles between its own vertices. */
function solidOf(body: Welded) {
  const { faces, from } = reduce({ ...body, from: Uint32Array.from({ length: body.points.length / 3 }, (_, i) => i) }, 600)
  return faces.map((v) => from[v])
}

/** The body moved to a stance, and the packed time step from where it was before. */
function stepper(v: Vrm3d, garment: Garment) {
  let before: Shape[] | null = null
  return (stance: Stance, l: Pick<Level, 'dt' | 'optimiser'>, guard: boolean) => {
    pose(v, stance)
    const after = garment.shapes(), step = packStep(before ?? after, after, [0, 0, 0], l.dt, l.optimiser, guard, garment.goal())
    before = after
    return step
  }
}

/** Fits the chosen garment to the solver. */
async function wear() {
  if (!view || !device || busy) return
  const v = view, part = $<HTMLSelectElement>('garment').value
  takeOff()
  $<HTMLButtonElement>('stress').disabled = true
  if (!part) {
    $('readout').textContent = 'Choose a garment.'
    return
  }
  busy = true
  $('readout').textContent = 'Fitting ...'
  try {
    pose(v, still)
    v.vrm.springBoneManager?.reset()
    pose(v, still)
    const garment = new Garment(v, { parts: [part], hold: +$<HTMLInputElement>('fixed').value, free: +$<HTMLInputElement>('free').value })
    const solver = await GpuCloth.create(device, garment.cloth, garment.shapeCount), next = stepper(v, garment)
    const pacer: Pacer<Moment> = new Pacer({ stance: still }, (l) => {
      const stance = script.advance(l.dt)
      return { step: next(stance, l, $<HTMLInputElement>('guard').checked), moment: { stance } }
    }, () => solver.reset([0, 0, 0], placed(garment.goal())))
    // at the lowest level, 7 iterations, a dense garment breaks
    pacer.quality.fallback = new Quality(LEVELS.fallback.slice(0, -1))
    const skin = () => new Skin(garment.skin, garment.body.from), bodySkin = skin()
    garment.hang(true)
    const tuckedSkin = skin()
    garment.hang(false)
    const { hanging, simulated, triangles, held, colliders } = garment.about
    worn = {
      garment, solver, pacer, bodySkin, tuckedSkin, solid: solidOf(garment.body),
      about: `${hanging} vertices hang\n${simulated} in the cloth\n${triangles} triangles\n${held} held\n${colliders} colliders`,
    }
    await pacer.warmUp(solver)
    note = ''
  } catch (e) {
    note = `Cloth is off: ${(e as Error).message}`
    $('readout').textContent = note
  } finally {
    busy = false
    showColliders()
    $<HTMLButtonElement>('stress').disabled = !worn
  }
}

function takeOff() {
  if (!worn) return
  worn.pacer.paused = true
  worn.garment.dispose()
  worn.solver.destroy()
  worn = null
  puppet?.setLook({ ...defaultLook3d(), hidden: hidden() })
  showColliders()
}

/** Unit spheres, one per collider. */
function showColliders() {
  ghosts.clear()
  if (!worn || !$<HTMLInputElement>('colliders').checked) return
  const material = new THREE.MeshBasicMaterial({ color: 0x00d0ff, wireframe: true, transparent: true, opacity: 0.35 }), sphere = new THREE.SphereGeometry(1, 24, 16)
  for (let i = 0; i < worn.garment.shapeCount; i++) ghosts.add(Object.assign(new THREE.Mesh(sphere, material), { matrixAutoUpdate: false, frustumCulled: false }))
}

// ---- model

async function load(name: string, bytes: Promise<ArrayBuffer>) {
  takeOff()
  puppet?.destroy()
  puppet = view = null
  controls?.dispose()
  report('')
  $('readout').textContent = `Loading ${name} ...`
  try {
    device ??= await requestDevice()
    device.onuncapturederror = (e) => { note = e.error.message }
    void device.lost.then((e) => { takeOff(); device = null; note = `GPU device lost: ${e.message}` })
    view = await loadVrm(() => bytes, defaultLook3d())
  } catch (e) {
    $('readout').textContent = `Cannot load it: ${(e as Error).message}`
    return
  }
  const v = view
  // sets the light and the size of the canvas; it is not asked for frames
  puppet = new VrmPuppet($('view'), v, false, name, defaultLook3d())
  controls = new OrbitControls(camera, v.renderer.domElement)
  look(v.box.getCenter(new THREE.Vector3()), 1.3 * (v.box.max.y - v.box.min.y))
  v.scene.add(ghosts)
  const shown = v.parts.filter((p) => p.meshes[0].layers.mask)
  const option = (p: MeshPart) => new Option(p.label, p.key), usable = v.parts.filter((p) => skinnedOf(p).length)
  $('garment').replaceChildren(new Option('Choose ...', ''), ...usable.map(option))
  $('parts').replaceChildren(...v.parts.map((p) => {
    const label = document.createElement('label'), box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: shown.includes(p) })
    box.onchange = () => show(p.key, box.checked)
    box.dataset.key = p.key
    label.append(box, p.label)
    return label
  }))
  $('readout').textContent = 'Choose a garment.'
}

const hidden = () => [...document.querySelectorAll<HTMLInputElement>('#parts input')].filter((b) => !b.checked).map((b) => b.dataset.key!)
function show(key: string, on: boolean) {
  for (const b of document.querySelectorAll<HTMLInputElement>('#parts input')) if (b.dataset.key === key) b.checked = on
  puppet?.setLook({ ...defaultLook3d(), hidden: hidden() })
}
function look(target: THREE.Vector3, distance: number, angle = 0.35) {
  camera.position.set(Math.sin(angle), 0.1, Math.cos(angle)).multiplyScalar(distance).add(target)
  controls!.target.copy(target)
  controls!.update()
}

$<HTMLInputElement>('file').onchange = (e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) void load(f.name, f.arrayBuffer()) }
addEventListener('dragover', (e) => e.preventDefault())
addEventListener('drop', (e) => {
  e.preventDefault()
  const f = e.dataTransfer?.files[0]
  if (f) void load(f.name, f.arrayBuffer())
})
$('garment').onchange = async () => {
  const key = $<HTMLSelectElement>('garment').value
  if (key) show(key, true)
  await wear()
}
for (const id of ['fixed', 'free']) $(id).onchange = () => {
  const [fixed, free] = ['fixed', 'free'].map((k) => $<HTMLInputElement>(k))
  if (+free.value < +fixed.value + 5) free.value = String(+fixed.value + 5)
  void wear()
}
$('colliders').onchange = showColliders
$('motion').onchange = () => {
  const kind = $<HTMLSelectElement>('motion').value
  Object.assign(script, { sway: kind === 'sway' || kind === 'both', turn: kind === 'turn' || kind === 'both' })
}
$('strength').oninput = () => { script.strength = +$<HTMLInputElement>('strength').value }

// ---- check

/**
 * Ten seconds of sway and turning, `strength` times as strong as in the page: plain skinning, cloth without and with the
 * clipping guard. Counted at 60 updates/s on the garment's and the body's own vertices, at time steps and half way between.
 */
async function stress(strength = 3, seconds = 10, level: Level = LEVELS.fallback[0]) {
  if (!worn || !view || !device) throw new Error('no garment')
  const w = worn, v = view, { garment, bodySkin } = w, { cloth, surface } = garment, rows: Record<string, unknown>[] = [], body = new Float32Array(garment.body.points.length), drawn = new Float32Array(surface.points.length), p = new THREE.Vector3()
  const starts = garment.meshes.map((_, k) => garment.meshes.slice(0, k).reduce((n, m) => n + m.geometry.attributes.position.count, 0))
  for (const mode of ['skinning', 'cloth', 'cloth, no clipping'] as const) {
    const run = Object.assign(new Script(), { sway: true, turn: true, strength }), next = stepper(v, garment), guard = mode === 'cloth, no clipping', ms: number[] = []
    pose(v, still)
    v.vrm.springBoneManager?.reset()
    w.solver.reset([0, 0, 0])
    next(still, level, guard)
    const where: Record<string, number> = {}
    let states = 0, clipped = 0, most = 0, deepest = 0, sum = 0, broken = 0, stretch = 0, apart = 0
    const count = (x: Float32Array, stance: Stance) => {
      pose(v, stance)
      garment.hang(mode !== 'skinning')
      if (mode !== 'skinning') garment.set(x, garment.goal())
      ;(mode === 'skinning' ? bodySkin : w.tuckedSkin).place(body)
      surface.from.forEach((n, i) => {
        const k = starts.findLastIndex((s) => s <= n)
        garment.meshes[k].getVertexPosition(n - starts[k], p).applyMatrix4(garment.meshes[k].matrixWorld).toArray(drawn, 3 * i)
      })
      const found = clipping(body, garment.body.faces, drawn, surface.faces, w.solid)
      for (const i of found.vertices) where[bodySkin.boneOf(i)] = (where[bodySkin.boneOf(i)] ?? 0) + 1
      states++
      sum += found.count
      if (found.count) clipped++
      most = Math.max(most, found.count)
      deepest = Math.max(deepest, 1000 * found.depth)
    }
    for (let frame = 0; frame < seconds * level.rate; frame++) {
      if (frame === Math.round(0.8 * seconds * level.rate)) run.sway = run.turn = false
      const stances: Stance[] = []
      const steps = Array.from({ length: stepsOf(level) }, () => { stances.push(run.advance(level.dt)); return next(stances[stances.length - 1], level, guard) })
      v.vrm.springBoneManager?.update(1 / level.rate)
      const { trail, milliseconds } = mode === 'skinning' ? { trail: steps.map(() => drawn), milliseconds: 0 } : await w.solver.solve(steps, level.iterations)
      ms.push(milliseconds)
      const s = trail.length - 1, x = trail[s]
      if (!x.every(Number.isFinite)) { broken++; continue }
      if (mode !== 'skinning') {
        const { edges, rest } = cloth, length = (y: ArrayLike<number>, e: number) => Math.hypot(...[0, 1, 2].map((a) => y[3 * edges[e] + a] - y[3 * edges[e + 1] + a]))
        for (let e = 0; e < edges.length; e += 2) stretch = Math.max(stretch, length(x, e) / length(rest, e) - 1)
        const goal = steps[s].subarray(steps[s].length - 4 * cloth.count)
        for (let i = 0; i < cloth.count; i++) apart = Math.max(apart, Math.hypot(x[3 * i] - goal[4 * i], x[3 * i + 1] - goal[4 * i + 1], x[3 * i + 2] - goal[4 * i + 2]))
        count(trail[s - 1].map((p, i) => (p + x[i]) / 2), stances[s].map((p, i) => (p + stances[s - 1][i]) / 2) as Stance)
      }
      // where much shows through, counting is slow: a sample is enough
      if (mode !== 'skinning' || frame % 6 === 0) count(x, stances[s])
    }
    rows.push({ mode, 'drawn states': states, 'of them clipping': clipped, 'most body vertices': most, 'mean body vertices': +(sum / states).toFixed(2), 'deepest (mm)': +deepest.toFixed(1), 'farthest from skinning (mm)': Math.round(1000 * apart), 'worst edge stretch (%)': Math.round(100 * stretch), 'GPU ms per update': +ms.sort((a, b) => a - b)[ms.length >> 1].toFixed(2), 'broken updates': broken, 'by bone': Object.entries(where).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([b, n]) => `${b} ${n}`).join(', ') })
  }
  w.solver.reset([0, 0, 0], placed(garment.goal()))
  return rows
}
async function check(strength?: number, seconds?: number, level?: Level) {
  if (!worn || busy) return
  const { pacer } = worn
  busy = pacer.paused = true
  report('Stress test ...')
  try {
    // an update that is under way still uses the solver
    await new Promise((done) => setTimeout(done, 200))
    const rows = await stress(strength, seconds, level)
    report(`Stress test\n${JSON.stringify(rows, null, 1)}`)
    return rows
  } catch (e) {
    report(`Stress test failed: ${(e as Error).message}`)
  } finally { busy = pacer.paused = false }
}
$('stress').onclick = () => check()

// ---- loop

let last = performance.now(), frames = 0, counted = last, solvesBefore = 0, still0 = still
function frame(now: number) {
  requestAnimationFrame(frame)
  const ms = now - last
  last = now
  if (!view || !controls || (worn?.pacer.paused ?? false)) return
  const v = view, dt = Math.min(MAX_DT, ms / 1000)
  let x: Float32Array | null = null
  if (worn && !busy) {
    const [a, b, t] = worn.pacer.tick(ms), mix = (p: number, q: number) => p + t * (q - p)
    still0 = a.stance.map((p, i) => mix(p, b.stance[i])) as Stance
    if (a.x && b.x) x = a.x.map((p, i) => mix(p, b.x![i]))
  } else still0 = script.advance(dt)
  pose(v, still0)
  v.vrm.update(dt)
  const cloth = !!x && $<HTMLInputElement>('cloth').checked
  if (worn) {
    worn.garment.hang(cloth)
    if (cloth) worn.garment.set(x!, worn.garment.goal())
    if (ghosts.children.length) worn.garment.shapes().forEach(({ c, m }, i) => ghosts.children[i].matrix.set(m[0], m[1], m[2], c[0], m[3], m[4], m[5], c[1], m[6], m[7], m[8], c[2], 0, 0, 0, 1))
  }
  const { clientWidth, clientHeight } = $('view')
  camera.aspect = clientWidth / clientHeight
  camera.updateProjectionMatrix()
  v.renderer.render(v.scene, camera)
  frames++
  if (now - counted < 500 || !worn || busy) return
  const p = worn.pacer, l = p.level
  $('readout').textContent = `${((1000 * frames) / (now - counted)).toFixed(0)} fps, ${((1000 * (p.solves - solvesBefore)) / (now - counted)).toFixed(0)} updates/s, GPU ${p.solveMs.toFixed(1)} ms\nLevel ${p.quality[l.optimiser].index + 1} of ${p.quality[l.optimiser].levels.length}: ${l.rate}/s, ${stepsOf(l)} steps x ${l.iterations}\n${worn.about}${p.note || note ? `\n${p.note || note}` : ''}`
  ;[counted, frames, solvesBefore] = [now, 0, p.solves]
}
requestAnimationFrame(frame)

Object.assign(window, { clothTest: { load, wear, show, look: (x: number, y: number, z: number, d: number, a: number) => look(new THREE.Vector3(x, y, z), d, a), stress: check, script, state: () => ({ worn, view, note }) } })
