import type { Vec3 } from '../../src/lib/soft.ts'

/** A skirt as models have it: outside, lining 2 mm further in and the rim between them, and a seam with double vertices. */
export function skirt(rows = 9, columns = 24) {
  const points: number[] = [], tris: number[] = [], wide = columns + 1
  for (const inner of [0, 0.002]) for (let r = 0; r < rows; r++) for (let c = 0; c < wide; c++) {
    const a = ((c % columns) / columns) * 2 * Math.PI, radius = 0.12 + 0.06 * (r / (rows - 1)) - inner
    points.push(radius * Math.sin(a), 0.3 - 0.3 * (r / (rows - 1)), radius * Math.cos(a))
  }
  const quad = (a: number, b: number, c: number, d: number, flip: boolean) => tris.push(...(flip ? [a, c, b, b, c, d] : [a, b, c, b, d, c]))
  for (let c = 0; c < columns; c++) {
    for (let r = 0; r + 1 < rows; r++) for (const side of [0, 1]) {
      const v = side * rows * wide + r * wide + c
      quad(v, v + wide, v + 1, v + wide + 1, side === 1)
    }
    const hem = (rows - 1) * wide + c
    quad(hem, rows * wide + hem, hem + 1, rows * wide + hem + 1, false)
  }
  return { points: new Float32Array(points), tris: new Uint32Array(tris), outside: rows * columns }
}
/** The skin of a body 2 cm under it. */
export const leg = Array.from({ length: 600 }, (_, i): Vec3 => [0.1 * Math.sin(i), 0.3 - 0.3 * (i / 599), 0.1 * Math.cos(i)])
