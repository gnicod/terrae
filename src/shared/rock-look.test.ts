import { describe, expect, it } from 'vitest'
import { rockRegionAt, rockTintAt } from './rock-look'

const light = (h: string) => [1, 3, 5].reduce((s, i) => s + parseInt(h.slice(i, i + 2), 16), 0) / 3

describe('rock by region', () => {
  it('whitens Ventoux, greys Mont Blanc, reddens the Estérel', () => {
    expect(rockRegionAt(5.279, 44.174)).toBe('ventoux')
    expect(light(rockTintAt(5.279, 44.174, 1900)!.rock)).toBeGreaterThan(200)
    expect(rockRegionAt(6.86, 45.83)).toBe('mont-blanc')
    const e = rockTintAt(6.85, 43.45, 200)!.rock
    expect(parseInt(e.slice(1, 3), 16)).toBeGreaterThan(parseInt(e.slice(5, 7), 16) + 60)
  })
  it('says nothing where the table has no stone (Brittany, the Alpe)', () => {
    expect(rockTintAt(-3.0, 48.2, 150)).toBeNull()
    expect(rockTintAt(6.05, 45.07, 1500)).toBeNull()
  })
  it('falls back to the GLiM class: pale limestone, dark basalt, nothing on loose ground', () => {
    expect(light(rockTintAt(-3.0, 48.2, 150, 'carbonate')!.rock)).toBeGreaterThan(180)
    expect(light(rockTintAt(-3.0, 48.2, 150, 'basic-volcanic')!.rock)).toBeLessThan(90)
    expect(rockTintAt(-3.0, 48.2, 150, 'unconsolidated')).toBeNull()
    expect(rockTintAt(5.279, 44.174, 1900, 'metamorphic')!.rock).toBe(rockTintAt(5.279, 44.174, 1900)!.rock)
  })
  it('pales the rock up high', () => {
    expect(light(rockTintAt(6.86, 45.83, 4000)!.rock)).toBeGreaterThan(light(rockTintAt(6.86, 45.83, 2000)!.rock))
  })
})
