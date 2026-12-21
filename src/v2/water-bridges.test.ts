import { describe, expect, it } from 'vitest'
import { bridgeOverWater } from './water-bridges'
import type { Profile } from './road-profile'

const line = (n: number, yAt: (i: number) => number): { x: Float64Array; z: Float64Array; p: Profile } => {
  const x = Float64Array.from({ length: n }, (_, i) => i * 10)
  const z = new Float64Array(n)
  const p: Profile = { s: Float32Array.from(x), y: Float32Array.from({ length: n }, (_, i) => yAt(i)), kind: new Array(n).fill('ground'), nodeAt: new Int32Array(0), cls: 'secondary', straight: false }
  return { x, z, p }
}

describe('bridgeOverWater', () => {
  it('leaves a dry road alone (the same object)', () => {
    const { x, z, p } = line(20, () => 10)
    expect(bridgeOverWater(x, z, p, () => null)).toBe(p)
  })
  it('makes the lake span a bridge held above the water, tapered at the abutments', () => {
    // A road at the lake level (a causeway in the DEM) across x 60..120
    const { x, z, p } = line(20, () => 100)
    const out = bridgeOverWater(x, z, p, (px) => (px >= 60 && px <= 120 ? { level: 100, still: true } : null))
    expect(out).not.toBe(p)
    for (let i = 6; i <= 12; i++) expect(out.kind[i]).toBe('bridge')
    expect(out.kind[5]).toBe('ground')
    expect(out.kind[13]).toBe('ground')
    expect(out.y[9]).toBeCloseTo(101, 5)
    // No step: the lift grows over the taper
    for (let i = 1; i < out.y.length; i++) expect(Math.abs(out.y[i] - out.y[i - 1])).toBeLessThan(0.5)
    // The input is untouched
    expect(p.y[9]).toBe(100)
  })
  it('ignores a long river span (a road along the bank)', () => {
    const { x, z, p } = line(40, () => 50)
    const out = bridgeOverWater(x, z, p, (px) => (px >= 50 && px <= 350 ? { level: 49, still: false } : null))
    expect(out).toBe(p)
  })
  it('bridges a short river crossing and keeps a high deck as it is', () => {
    const { x, z, p } = line(20, (i) => 60 + i)
    const out = bridgeOverWater(x, z, p, (px) => (px >= 90 && px <= 100 ? { level: 40, still: false } : null))
    expect(out.kind[9]).toBe('bridge')
    expect(out.y[9]).toBeCloseTo(69, 4)
  })
})
