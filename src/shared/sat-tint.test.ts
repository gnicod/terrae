import { describe, expect, it } from 'vitest'
import { applySatTint, satMeanAt, satReference } from './sat-tint'
import type { TintGrid } from './world-tint'

const rgb565 = (r: number, g: number, b: number) => (r << 11) | (g << 5) | b

/** A 6×3 grid, one full run per row: green on the left two thirds (the typical colour), brown on the right, one cell without imagery */
function grid(): TintGrid {
  const w = 6
  const h = 3
  const rgb = new Uint16Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb[y * w + x] = x >= 4 ? rgb565(14, 20, 6) : rgb565(6, 24, 6)
  rgb[0] = 0xffff
  const rows = {
    w, h,
    rowStart: Uint32Array.from([0, 1, 2, 3]),
    starts: Uint16Array.from([0, 0, 0]),
    lens: Uint16Array.from([w, w, w]),
    offs: Uint32Array.from([0, w, 2 * w]),
    rgb,
  }
  return { west: 0, north: 3, dLng: 1, dLat: 1, w, h, res: 40, rows }
}

describe('satellite tint', () => {
  it('averages 3×3 and says nothing outside', () => {
    const g = grid()
    expect(satMeanAt(g, 1.5, 1.5)).not.toBeNull()
    expect(satMeanAt(g, -5, 1.5)).toBeNull()
  })
  it('browns our green over a ploughed field, greens it over a meadow, keeps the typical colour', () => {
    const g = grid()
    const ref = satReference(g)!
    const field = { r: 0.2, g: 0.5, b: 0.1 }
    applySatTint(field, satMeanAt(g, 4.5, 1.5)!, ref, 0.5)
    const meadow = { r: 0.2, g: 0.5, b: 0.1 }
    applySatTint(meadow, satMeanAt(g, 0.5, 1.5)!, ref, 0.5)
    expect(field.r / field.g).toBeGreaterThan(0.4)
    expect(meadow.r / meadow.g).toBeLessThan(field.r / field.g - 0.05)
    const same = { r: 0.2, g: 0.5, b: 0.1 }
    applySatTint(same, [ref.chroma[0] * ref.lum, ref.chroma[1] * ref.lum, ref.chroma[2] * ref.lum], ref, 0.5)
    expect(same.r).toBeCloseTo(0.2)
    expect(same.g).toBeCloseTo(0.5)
  })
  it('does nothing at amount 0', () => {
    const g = grid()
    const c = { r: 0.2, g: 0.5, b: 0.1 }
    applySatTint(c, satMeanAt(g, 4.5, 1.5)!, satReference(g)!, 0)
    expect(c).toEqual({ r: 0.2, g: 0.5, b: 0.1 })
  })
})
