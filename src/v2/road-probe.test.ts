import { describe, expect, it } from 'vitest'
import { probeRoads, mergeProbe, emptyProbe } from './road-probe'

const bounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }
const line = (kind: 'ground' | 'tunnel' = 'ground') => ({ wayId: 1, cls: 'residential' as const, sx: [-50, 50], sz: [0, 0], y: [10, 10], kind: [kind, kind] })

describe('probeRoads', () => {
  it('reads 0 when the ground is under the road', () => {
    const r = probeRoads([line()], bounds, () => 9.9)
    expect(r.above).toBe(0)
    expect(r.floating).toBe(0)
    expect(r.points).toBeGreaterThan(50)
  })
  it('counts ground over the road and air under it', () => {
    expect(probeRoads([line()], bounds, () => 10.5).above).toBeGreaterThan(50)
    expect(probeRoads([line()], bounds, () => 5).floating).toBeGreaterThan(50)
  })
  it('allows a kerb on the shoulder but not on the carriageway', () => {
    const r = probeRoads([line()], bounds, (_x, z) => (Math.abs(z) > 2.7 ? 10.2 : 9.9))
    expect(r.above).toBe(0)
  })
  it('skips tunnels and counts holes apart', () => {
    expect(probeRoads([line('tunnel')], bounds, () => 50).points).toBe(0)
    const r = probeRoads([line()], bounds, () => Number.NaN)
    expect(r.holes).toBeGreaterThan(0)
    expect(r.above + r.floating).toBe(0)
  })
  it('does not count ground that another road covers at its height', () => {
    // A path along z=0 under a street at z=0 whose strip is at ground height: the path's poke-through is hidden under the street
    const street = { wayId: 2, cls: 'residential' as const, sx: [-50, 50], sz: [0, 0], y: [10.5, 10.5], kind: ['ground', 'ground'] as ('ground')[] }
    const path = { wayId: 3, cls: 'path' as const, sx: [-50, 50], sz: [0, 0], y: [10, 10], kind: ['ground', 'ground'] as ('ground')[] }
    const alone = probeRoads([path], bounds, () => 10.5)
    const both = probeRoads([path, street], bounds, () => 10.5)
    expect(alone.above).toBeGreaterThan(20)
    expect(both.covered).toBeGreaterThan(20)
    expect(both.above).toBeLessThan(alone.above / 5)
  })
  it('reports a steep fill under the shoulder apart from a hanging road', () => {
    const r = probeRoads([line()], bounds, (_x, z) => (Math.abs(z) > 2.7 ? 5 : 9.95))
    expect(r.floating).toBe(0)
    expect(r.embankment).toBeGreaterThan(20)
  })
  it('merges results', () => {
    const a = probeRoads([line()], bounds, () => 11)
    const m = mergeProbe(emptyProbe(), a)
    expect(m.above).toBe(a.above)
  })
})
