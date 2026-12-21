import { describe, expect, it } from 'vitest'
import { leafTypeOf } from './forest-type'
import { pickSpecies, SPECIES } from './trees'

describe('forests by leaf type', () => {
  it('maps the LC100 forest classes to the planter leaf types', () => {
    expect(leafTypeOf('evergreen-needle')).toBe('needleleaved')
    expect(leafTypeOf('deciduous-needle')).toBe('needleleaved')
    expect(leafTypeOf('deciduous-broad')).toBe('broadleaved')
    expect(leafTypeOf('evergreen-broad')).toBe('broadleaved')
    expect(leafTypeOf('mixed')).toBe('mixed')
    expect(leafTypeOf('')).toBeUndefined()
  })
  it('plants needles in a needle wood and leaves in a broadleaf wood', () => {
    for (let i = 0; i < 20; i++) {
      const r = i / 20
      expect(SPECIES[pickSpecies('alps', 1200, r, 'forest', 'needleleaved')].needles).toBe(true)
      expect(SPECIES[pickSpecies('alps', 1200, r, 'forest', 'broadleaved')].needles).toBe(false)
    }
  })
})
