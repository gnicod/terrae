import { describe, expect, it } from 'vitest'
import { WaterShape, type Pt } from './water-geom'
import { carveHeight, RiverIndex, type RiverRun } from './water-carve'

const rect = (x0: number, z0: number, x1: number, z1: number): Pt[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]

describe('carveHeight', () => {
  const shape = new WaterShape([{ rings: [rect(0, 0, 200, 200)] }])
  const bodies = [{ level: 100, shape }]
  it('sinks the lake bed under the level, leaves the far ground alone, never jumps more than the slope', () => {
    expect(carveHeight(100, 100, 100, bodies, null)).toBeLessThan(98.6)
    expect(carveHeight(103, -50, 100, bodies, null)).toBe(103)
    let prev = carveHeight(104, -20, 100, bodies, null)
    for (let x = -19; x <= 40; x++) {
      const h = carveHeight(100 + Math.max(0, -x) * 0.2, x, 100, bodies, null)
      expect(Math.abs(h - prev)).toBeLessThan(1.2)
      prev = h
    }
  })
  it('spreads a steep reservoir bank inland without shifting the waterline or changing the sea', () => {
    const bank = (d: number) => carveHeight(116, -d, 50, bodies, null)
    expect(bank(0)).toBeCloseTo(99.7)
    expect(bank(3)).toBeGreaterThan(100)
    expect(bank(6)).toBeLessThan(103)
    expect(bank(28)).toBe(116)
    for (let d = 1; d <= 28; d++) {
      expect(bank(d)).toBeGreaterThanOrEqual(bank(d - 1))
      expect(bank(d) - bank(d - 1)).toBeLessThan(1.2)
    }
    expect(carveHeight(116, -6, 50, [{ level: 100, shape, sea: true }], null)).toBe(116)
    expect(carveHeight(100.2, -10, 50, bodies, null)).toBe(100.2)
  })
  it('is the same from any cell: it only depends on the point', () => {
    expect(carveHeight(101, 1, 50, bodies, null)).toBe(carveHeight(101, 1, 50, [{ level: 100, shape }], null))
  })
})

describe('RiverIndex', () => {
  const run: RiverRun = { x: Float64Array.from([0, 10, 20, 30]), z: new Float64Array(4), level: Float32Array.from([50, 49.9, 49.8, 49.7]), half: Float32Array.from([6, 6, 6, 6]) }
  const idx = new RiverIndex([run])
  it('cuts a trough along the centre line and eases the bank to the DEM', () => {
    expect(carveHeight(52, 15, 0, [], idx)).toBeLessThan(49.8)
    expect(carveHeight(52, 15, 30, [], idx)).toBe(52)
    expect(carveHeight(52, 15, 8, [], idx)).toBeLessThan(52)
  })
})
