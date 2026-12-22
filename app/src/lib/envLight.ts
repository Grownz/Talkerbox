// The generated surroundings (image-based light) of plain glTF models: PBR materials reflect them; without any, metals
// turn black. Small scenes of glowing panels, rendered once into a prefiltered map.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import type { Environment } from './graphics3d.ts'

/** Colour (sRGB hex) and brightness. */
type Glow = [color: number, power: number]
/** `sky`: from straight up over the horizon to straight down. `panels`: direction, width and height (at distance 4), glow. */
const SCENES: Record<Exclude<Environment, 'room'>, { sky: [Glow, Glow, Glow]; panels: [dir: [number, number, number], w: number, h: number, glow: Glow][] }> = {
  // Grey studio with softboxes: a large one on the left, a slim one on the right, one above.
  studio: {
    sky: [[0xffffff, 0.35], [0xffffff, 0.3], [0xffffff, 0.15]],
    panels: [
      [[-3, 1.5, 2.5], 3, 4, [0xffffff, 7]],
      [[3.5, 0.8, 1], 1, 4, [0xffffff, 6]],
      [[0, 4, 0], 4, 3, [0xffffff, 6]],
      [[0, 1, -4], 5, 0.8, [0xffffff, 4]],
    ],
  },
  // Low sun on the right in front, orange horizon, violet sky.
  sunset: {
    sky: [[0x5a5f9e, 0.7], [0xff9a5c, 1.5], [0x4a2a2a, 0.4]],
    panels: [
      [[3.5, 0.6, 2], 1.6, 1.6, [0xffb060, 45]],
      [[-3, 1, -2.5], 5, 0.8, [0xff6f7d, 3]],
    ],
  },
  // Dark room with coloured light tubes.
  neon: {
    sky: [[0x20204a, 0.4], [0x4a2a7a, 1.2], [0x101020, 0.3]],
    panels: [
      [[-3.5, 0.5, 1.5], 1.2, 5, [0xff2fa0, 14]],
      [[3.5, 0.5, 1.5], 1.2, 5, [0x20c8ff, 14]],
      [[0, 4, 1], 4, 0.6, [0x9a5cff, 12]],
    ],
  },
}

function lightScene(kind: Exclude<Environment, 'room'>): THREE.Scene {
  const { sky, panels } = SCENES[kind]
  const glow = ([color, power]: Glow) => new THREE.Color(color).multiplyScalar(power)
  const scene = new THREE.Scene()
  const dome = new THREE.SphereGeometry(10, 32, 32)
  const [up, horizon, down] = sky.map(glow)
  const p = dome.attributes.position
  const c = new THREE.Color()
  const colors = new Float32Array(p.count * 3)
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) / 10
    c.lerpColors(horizon, y > 0 ? up : down, Math.sqrt(Math.abs(y))).toArray(colors, i * 3)
  }
  dome.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  scene.add(new THREE.Mesh(dome, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })))
  for (const [dir, w, h, g] of panels) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: glow(g), side: THREE.DoubleSide }))
    m.position.set(...dir).setLength(4)
    m.lookAt(0, 0, 0)
    scene.add(m)
  }
  return scene
}

/** The surroundings as a prefiltered map; the caller disposes the target. */
export function envLight(renderer: THREE.WebGLRenderer, kind: Environment): THREE.WebGLRenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const scene = kind === 'room' ? new RoomEnvironment() : lightScene(kind)
  const target = pmrem.fromScene(scene, 0.04)
  scene.traverse((o) => {
    const { isMesh, geometry, material } = o as THREE.Mesh
    if (!isMesh) return
    geometry.dispose()
    ;(material as THREE.Material).dispose()
  })
  pmrem.dispose()
  return target
}
