// S5b: the compact lunar ephemeris against two known moments (Meeus ex. 47.a, and a full moon opposite the sun).
import { describe, expect, it } from 'vitest'
import { moonEquatorial, moonPosition } from './moon'
import { sunPosition } from './sun'

const angDiff = (a: number, b: number): number => Math.abs((((a - b + 540) % 360) + 360) % 360 - 180)

describe('moonEquatorial / moonPosition', () => {
  it('Meeus example 47.a, 1992 April 12 0h: RA 134.69, Dec +13.77 (within 2 degrees)', () => {
    const m = moonEquatorial(new Date(Date.UTC(1992, 3, 12, 0, 0, 0)))
    expect(angDiff(m.ra, 134.688)).toBeLessThan(2)
    expect(Math.abs(m.dec - 13.768)).toBeLessThan(2)
  })
  it('the full moon of 2024-01-25 17:54 UTC stands opposite the sun over Nice', () => {
    const when = new Date(Date.UTC(2024, 0, 25, 17, 54, 0))
    const s = sunPosition(when, 43.7, 7.26)
    const m = moonPosition(when, 43.7, 7.26)
    expect(s.el).toBeLessThan(-8)
    expect(m.el).toBeGreaterThan(5)
    expect(Math.abs(m.el + s.el)).toBeLessThan(8)
    expect(angDiff(m.az, s.az + 180)).toBeLessThan(12)
  })
  it('stays on the sphere over a month', () => {
    for (let d = 0; d < 30; d++) {
      const m = moonPosition(new Date(Date.UTC(2026, 9, 1 + d, 21)), 45, 5)
      expect(m.el).toBeGreaterThanOrEqual(-90)
      expect(m.el).toBeLessThanOrEqual(90)
      expect(m.az).toBeGreaterThanOrEqual(0)
      expect(m.az).toBeLessThan(360)
    }
  })
})
