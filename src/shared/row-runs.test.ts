import { describe, expect, it } from 'vitest'
import { classAt, classRowsFromRle, rowsBytes } from './row-runs'

/** (value, varint length) pairs */
function rle(runs: Array<[number, number]>): Uint8Array {
  const out: number[] = []
  for (const [v, n0] of runs) {
    out.push(v)
    let n = n0
    while (n >= 128) {
      out.push((n & 127) | 128)
      n >>>= 7
    }
    out.push(n)
  }
  return Uint8Array.from(out)
}

describe('class rows', () => {
  it('splits runs that cross rows and merges equal neighbours', () => {
    // A 4 × 3 grid: outside (255) over the first 6 cells, then 10 ×4, then 40 ×2
    const g = classRowsFromRle(rle([[255, 3], [255, 3], [10, 4], [40, 2]]), 4, 3, (v) => (v === 255 ? 0 : v))
    expect([0, 1, 2, 3].map((x) => classAt(g, x, 0))).toEqual([0, 0, 0, 0])
    expect([0, 1, 2, 3].map((x) => classAt(g, x, 1))).toEqual([0, 0, 10, 10])
    expect([0, 1, 2, 3].map((x) => classAt(g, x, 2))).toEqual([10, 10, 40, 40])
    expect(classAt(g, 5, 1)).toBe(0)
    // Row 0 is one merged run of 0
    expect(g.rowStart[1] - g.rowStart[0]).toBe(1)
  })

  it('keeps a long thin corridor small', () => {
    // 20 000 × 2 000 cells, a 100-cell corridor per row: 40 M cells as a raster, a few runs per row here
    const w = 20000
    const h = 2000
    const runs: Array<[number, number]> = []
    for (let y = 0; y < h; y++) {
      const x0 = Math.floor((y / h) * (w - 100))
      runs.push([255, x0], [30, 100], [255, w - x0 - 100])
    }
    const g = classRowsFromRle(rle(runs), w, h, (v) => (v === 255 ? 0 : v))
    expect(classAt(g, Math.floor((1000 / h) * (w - 100)) + 50, 1000)).toBe(30)
    expect(rowsBytes(g)).toBeLessThan(40_000)
  })
})
