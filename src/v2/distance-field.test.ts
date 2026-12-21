import { describe, expect, it } from 'vitest'
import { DistanceField } from './distance-field'

const bounds = { minX: 0, minZ: 0, maxX: 400, maxZ: 400 }

describe('distance field', () => {
  it('measures to the road edge: centre distance minus the half width, negative on the road', () => {
    const f = DistanceField.build({ bounds, lines: [{ x: [0, 400], z: [200, 200], half: 4 }] })
    expect(f.at(100, 200)).toBeCloseTo(-4, 1)
    expect(f.at(100, 210)).toBeCloseTo(6, 1)
    expect(f.at(100, 225)).toBeCloseTo(21, 1)
    // far away the chamfer is within ~8 % of the true distance
    expect(f.at(100, 390)).toBeGreaterThan(186 * 0.97)
    expect(f.at(100, 390)).toBeLessThan(186 * 1.09)
  })

  it('takes the nearest of many roads with their own widths', () => {
    const f = DistanceField.build({
      bounds,
      lines: [
        { x: [0, 400], z: [100, 100], half: 7 },
        { x: [0, 400], z: [300, 300], half: 1.5 },
      ],
    })
    expect(f.at(200, 150)).toBeCloseTo(43, 1) // 50 - 7
    expect(f.at(200, 250)).toBeCloseTo(48.5, 1) // 50 - 1.5
    // between them the nearer edge wins: 160 is 60 from the wide road (53) and 140 from the narrow one
    expect(f.at(200, 160)).toBeCloseTo(53, 1)
  })

  it('handles a diagonal polyline, no roads and points outside', () => {
    const f = DistanceField.build({ bounds, lines: [{ x: [0, 200, 400], z: [0, 200, 0], half: 3 }] })
    expect(f.at(100, 100)).toBeCloseTo(-3, 1)
    expect(f.at(100, 120)).toBeCloseTo(20 / Math.SQRT2 - 3, 0)
    expect(f.at(-5, 10)).toBe(Infinity)
    const none = DistanceField.build({ bounds, lines: [] })
    expect(none.at(10, 10)).toBe(Infinity)
  })

  it('is exact within 30 m of a road whatever the angle', () => {
    const f = DistanceField.build({ bounds, lines: [{ x: [50, 350], z: [50, 350], half: 0 }] })
    for (const [px, pz, want] of [[200, 220, 20 / Math.SQRT2], [150, 130, 20 / Math.SQRT2], [100, 80, 20 / Math.SQRT2]] as const) {
      expect(Math.abs(f.at(px, pz) - want)).toBeLessThan(1)
    }
  })

  it('knows a road 44 m past the edge (a neighbour cell pulls the shared border to it)', () => {
    for (const cell of [5, 10]) {
      const f = DistanceField.build({ bounds, cell, lines: [{ x: [-44, -44], z: [0, 400], half: 3.6 }] })
      // On the edge: 44 m to the centre line, 40.4 m to the road edge (not "no road")
      expect(f.at(0, 200)).toBeCloseTo(40.4, 0)
      expect(f.at(10, 200)).toBeLessThan(56)
    }
  })
})
