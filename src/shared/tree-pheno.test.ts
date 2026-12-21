import { describe, expect, it } from 'vitest'
import { phenoGroupOf, phenoTreeLook, type SeasonTreeLooks } from './tree-pheno'
import type { TreeLook } from './season'

const L = (colours: string[], bareShare = 0, blossomShare = 0): TreeLook => ({ colours, bareShare, bare: ['#5a4a3a'], blossomShare, blossom: ['#ffffff'] })
const looks: SeasonTreeLooks = {
  spring: L(['#88bb44'], 0, 0.3),
  summer: L(['#336622']),
  autumn: L(['#dd8833'], 0.1),
  winter: L(['#336622'], 1),
}

describe('trees through their year', () => {
  it('keeps the summer and winter tables', () => {
    expect(phenoTreeLook(0, looks, 'summer')).toBe(looks.summer)
    expect(phenoTreeLook(1, looks, 'winter')).toBe(looks.winter)
  })
  it('turns tree by tree in autumn, gold first, then bare up high', () => {
    const valley = phenoTreeLook(0.5, looks, 'autumn')
    const gold = valley.colours.filter((c) => c === '#dd8833').length
    expect(gold).toBeGreaterThan(0)
    expect(gold).toBeLessThan(valley.colours.length)
    expect(phenoTreeLook(0.95, looks, 'autumn').bareShare).toBeGreaterThan(0.7)
  })
  it('leaves the mountain wood bare in a spring pick while the valley buds and blossoms', () => {
    expect(phenoTreeLook(0, looks, 'spring').bareShare).toBe(1)
    const valley = phenoTreeLook(0.4, looks, 'spring')
    expect(valley.bareShare).toBe(0)
    expect(valley.blossomShare).toBeGreaterThan(0)
  })
  it('groups larches apart, evergreens out', () => {
    expect(phenoGroupOf('larch')).toBe('larch')
    expect(phenoGroupOf('beech')).toBe('broadleaf')
    expect(phenoGroupOf('spruce')).toBeNull()
  })
})
