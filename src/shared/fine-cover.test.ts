import { describe, expect, it } from 'vitest'
import { FineCover, FINE_FADE_M, lngLatBox } from './fine-cover'
import { localProjection } from './projection'

/** Centre and corners of slippy tile (x, y) at z as lng/lat */
function tilePoint(z: number, x: number, y: number): [number, number] {
  const n = 2 ** z
  const lng = (x / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI
  return [lng, lat]
}

describe('FineCover', () => {
  // A 3 x 3 block of z15 tiles around (16900, 11700)
  const keys = new Set<string>()
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) keys.add(`15/${16900 + dx}/${11700 + dy}`)
  const cover = new FineCover(keys, 15)

  it('owns the inside of its tiles fully and nothing outside them', () => {
    expect(cover.weight(...tilePoint(15, 16900.5, 11700.5))).toBe(1)
    // The middle of an edge tile, far from the outer edge (a tile is ~640 m here)
    expect(cover.weight(...tilePoint(15, 16899.5, 11700.5))).toBe(1)
    expect(cover.weight(...tilePoint(15, 16897.5, 11700.5))).toBe(0)
  })

  it('eases out over FINE_FADE_M at the outer edge, never at an inner one', () => {
    const [lng0, lat] = tilePoint(15, 16899, 11700.5)
    const [lng1] = tilePoint(15, 16900, 11700.5)
    const mPerDeg = 111320 * Math.cos((lat * Math.PI) / 180)
    const at = (m: number) => cover.weight(lng0 + m / mPerDeg, lat)
    expect(at(1)).toBeLessThan(0.01)
    expect(at(FINE_FADE_M / 2)).toBeCloseTo(0.5, 1)
    expect(at(FINE_FADE_M + 5)).toBe(1)
    // Across the inner edge between two planned tiles: full on both sides
    expect(cover.weight(lng1 - 1 / mPerDeg, lat)).toBe(1)
    expect(cover.weight(lng1 + 1 / mPerDeg, lat)).toBe(1)
  })

  it('lists the planned tiles under a box', () => {
    const [lng, lat] = tilePoint(15, 16900.5, 11700.5)
    const proj = localProjection(lng, lat)
    const all = cover.tilesIn(...lngLatBox(proj, { minX: -3000, minZ: -3000, maxX: 3000, maxZ: 3000 }))
    expect(all).toHaveLength(9)
    const one = cover.tilesIn(...lngLatBox(proj, { minX: -10, minZ: -10, maxX: 10, maxZ: 10 }))
    expect(one).toEqual([{ z: 15, x: 16900, y: 11700 }])
  })
})
