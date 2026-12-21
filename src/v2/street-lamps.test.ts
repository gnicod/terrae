import { describe, expect, it } from 'vitest'
import type { Track } from '../shared/route-track'
import { LAMP_CLASSES, LAMP_SPACING_M, LAMP_VERGE_M, packLamps, planStreetLamps, LAMP_STRIDE } from './street-lamps'

const line = (len: number): Track => {
  const n = Math.floor(len / 10) + 1
  const x = Array.from({ length: n }, (_, i) => i * 10)
  const s = Float64Array.from(x)
  return { n, s, x: Float64Array.from(x), y: new Float64Array(n), z: new Float64Array(n), baseAlt: 0, total: (n - 1) * 10, truncated: false, routeTotal: (n - 1) * 10 }
}
const base = { track: line(300), half: 3.2, cls: 'residential', seed: 7, ok: () => true, groundY: () => 0 }

describe('street lamps by rule', () => {
  it('only primary, secondary, tertiary and residential streets (the Nice avenue is primary)', () => {
    expect([...LAMP_CLASSES].sort()).toEqual(['primary', 'residential', 'secondary', 'tertiary'])
    for (const cls of ['motorway', 'path']) expect(planStreetLamps({ ...base, cls })).toEqual([])
  })
  it('about 30 m apart, the sides alternating, outside the road edge', () => {
    const l = planStreetLamps(base)
    expect(l.length).toBeGreaterThanOrEqual(8)
    expect(l.length).toBeLessThanOrEqual(11)
    for (let i = 1; i < l.length; i++) {
      const d = Math.abs(l[i].x - l[i - 1].x)
      expect(d).toBeGreaterThan(LAMP_SPACING_M - 8)
      expect(d).toBeLessThan(LAMP_SPACING_M + 8)
      expect(Math.sign(l[i].z)).toBe(-Math.sign(l[i - 1].z))
    }
    for (const p of l) expect(Math.abs(p.z)).toBeCloseTo(3.2 + LAMP_VERGE_M, 5)
  })
  it('the lamp faces the road: its yaw points back to the centreline', () => {
    for (const p of planStreetLamps(base)) {
      const fz = Math.cos(p.yaw)
      expect(Math.sign(fz)).toBe(-Math.sign(p.z))
    }
  })
  it('none where the cell says no (open road, no village mass)', () => {
    expect(planStreetLamps({ ...base, ok: () => false })).toEqual([])
    const half = planStreetLamps({ ...base, ok: (x) => x < 150 })
    expect(half.length).toBeGreaterThan(0)
    expect(half.every((p) => p.x < 150)).toBe(true)
  })
  it('deterministic, one tone per street, capped, packed', () => {
    const a = planStreetLamps(base)
    expect(planStreetLamps(base)).toEqual(a)
    expect(new Set(a.map((p) => p.tone)).size).toBe(1)
    expect(planStreetLamps({ ...base, cap: 3 }).length).toBe(3)
    expect(packLamps(a).length).toBe(a.length * LAMP_STRIDE)
  })
})
