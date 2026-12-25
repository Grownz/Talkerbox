// Skin under clothes that cut into it (skinUnder.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { depthsUnder, smoothWays } from '../src/lib/skinUnder.ts'

test('skin goes 3 mm under the cloth over it, whichever way the cloth faces; bare skin and loose cloth change nothing', () => {
  // skin in the plane z = 0 looking to +z; a sheet over x < 0.1 at height z
  const xs = [0.02, 0.05, 0.09, 0.11, 0.2], points = xs.flatMap((x) => [x, 0.05, 0]), normals = xs.flatMap(() => [0, 0, 1])
  const under = (z: number, tris = [0, 1, 2, 1, 3, 2]) => [...depthsUnder(points, normals, [0, 0, z, 0.1, 0, z, 0, 0.1, z, 0.1, 0.1, z], tris)].map((d) => +(1000 * d).toFixed(3))
  assert.deepEqual(under(-0.004), [7, 7, 7, 0, 0])
  assert.deepEqual(under(-0.004, [0, 2, 1, 1, 2, 3]), [7, 7, 7, 0, 0])
  assert.deepEqual(under(0.001), [2, 2, 2, 0, 0])
  assert.deepEqual(under(0.01), [0, 0, 0, 0, 0])
  assert.deepEqual(under(-0.02), [0, 0, 0, 0, 0])
})

test('the side of a small bump and a wrong normal go in with the skin around them, the other side of a finger does not count', () => {
  const flat = Array.from({ length: 20 }, (_, i) => [0.003 * Math.cos(i), 0.003 * Math.sin(i), 0])
  const ways = smoothWays([...flat.flat(), 0, 0, 0.002, 0, 0, 0, 0, 0, -0.008], [...flat.flatMap(() => [0, 0, 1]), 1, 0, 0, 0, 0, -1, 0, 0, -1])
  assert.ok(ways[62] > 0.99 && ways[65] > 0.99 && ways[68] < -0.85)
})
