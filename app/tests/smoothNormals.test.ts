import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as THREE from 'three'
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { creasedNormals } from '../src/lib/smoothNormals.ts'

const normalAt = (n: Float32Array, i: number) => new THREE.Vector3(n[i * 3], n[i * 3 + 1], n[i * 3 + 2])

test('a cube keeps its hard edges at a 60 degree crease and rounds them at 90', () => {
  // BoxGeometry: every face has its own four vertices (24), as an exported cube does.
  const g = new THREE.BoxGeometry(1, 1, 1)
  const own = g.attributes.normal.array as Float32Array
  const sharp = creasedNormals(g.attributes.position.array, g.index!.array, 60)
  for (let i = 0; i < own.length; i++) assert.ok(Math.abs(sharp[i] - own[i]) < 1e-6)
  // At 90 degrees the three faces at a corner meet: every corner normal leans out between all three (area-weighted,
  // so not exactly along the diagonal).
  const round = creasedNormals(g.attributes.position.array, g.index!.array, 90)
  for (let i = 0; i < g.attributes.position.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(g.attributes.position, i)
    const r = normalAt(round, i)
    for (const k of ['x', 'y', 'z'] as const) assert.ok(r[k] * p[k] > 0.1, `${i} ${k}: ${r.toArray()}`)
  }
})

test('a faceted sphere (its own vertices per triangle) becomes smooth; UV seam copies get the same normal', () => {
  // Flat shading as FBXLoader gives it: no index, every triangle its own three vertices with its face normal.
  const g = new THREE.SphereGeometry(1, 24, 16).toNonIndexed()
  g.computeVertexNormals()
  const pos = g.attributes.position
  const n = creasedNormals(pos.array, null, 60)
  for (let i = 0; i < pos.count; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(pos, i)
    // Away from the poles the smooth normal is the direction from the centre (to the faceting of the sphere).
    if (Math.abs(p.y) < 0.9) assert.ok(normalAt(n, i).angleTo(p) < 0.03, `${i}: ${normalAt(n, i).angleTo(p)}`)
  }
  // Indexed with the seam where u wraps: the two copies of a seam vertex (same place, other uv) match exactly.
  const s = new THREE.SphereGeometry(1, 24, 16)
  const sn = creasedNormals(s.attributes.position.array, s.index!.array, 60)
  const row = 25
  for (let r = 1; r < 16; r++) assert.ok(normalAt(sn, r * row).distanceTo(normalAt(sn, r * row + 24)) < 1e-6, `row ${r}`)
})

test('normals change nothing else: skin, uv and morph attributes stay, and a lone vertex keeps its own normal', () => {
  const g = mergeVertices(new THREE.SphereGeometry(1, 8, 6).toNonIndexed())
  const count = g.attributes.position.count
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(count * 4).fill(3), 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(count * 4).fill(0.25), 4))
  const before = Object.fromEntries(Object.entries(g.attributes).map(([k, a]) => [k, [...(a.array as Float32Array)]]))
  const n = creasedNormals(g.attributes.position.array, g.index!.array, 60)
  assert.equal(n.length, count * 3)
  for (const [k, a] of Object.entries(g.attributes)) assert.deepEqual([...(a.array as Float32Array)], before[k], k)
  // A vertex no triangle uses keeps the fallback normal.
  const lone = creasedNormals([0, 0, 0, 1, 0, 0, 0, 1, 0, 5, 5, 5], [0, 1, 2], 60, [0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 0])
  assert.deepEqual([...lone.subarray(9)], [1, 0, 0])
  assert.deepEqual([...lone.subarray(0, 3)], [0, 0, 1])
})

test('a fan of many triangles takes linear time and keeps a sensible normal at its tip', () => {
  const k = 60_000
  const pos = new Float32Array(k * 9)
  for (let i = 0; i < k; i++) {
    const [a, b] = [(i / k) * 2 * Math.PI, ((i + 1) / k) * 2 * Math.PI]
    pos.set([0, 0.5, 0, Math.cos(b), 0, Math.sin(b), Math.cos(a), 0, Math.sin(a)], i * 9)
  }
  const t = performance.now()
  const n = creasedNormals(pos, null, 90)
  // Quadratic it takes over a minute; the bound leaves room for a busy machine.
  assert.ok(performance.now() - t < 10_000, `${performance.now() - t} ms`)
  for (const i of [0, 3 * 1000, 3 * (k - 1)]) assert.ok(normalAt(n, i).y > 0.8, `${normalAt(n, i).toArray()}`)
  assert.ok(n.every(Number.isFinite))
})

test('a broken corner (NaN) does not spoil the normals of the other triangles', () => {
  const g = new THREE.SphereGeometry(1, 12, 8)
  const pos = Float32Array.from(g.attributes.position.array)
  const good = creasedNormals(pos, g.index!.array, 90)
  pos[pos.length - 3 * 20] = NaN
  const n = creasedNormals(pos, g.index!.array, 90)
  assert.ok(n.every(Number.isFinite))
  for (let i = 0; i < 3 * 26; i++) assert.ok(Math.abs(n[i] - good[i]) < 1e-5)
})
