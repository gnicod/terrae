import { describe, expect, it } from 'vitest'
import { GEOMETRY, DETAIL_TIERS } from '../shared/detail'
import { GRID_R0_M, GRID_R1_M, latticeFor } from './cell-terrain'
import { farGridStep } from './far-terrain'

describe('GP1 dense terrain', () => {
  it('keeps today\'s grids with the switch off', () => {
    for (const t of DETAIL_TIERS) {
      const d = GEOMETRY[t].terrainDensity
      expect(latticeFor(0, d, false)).toBe(GRID_R0_M)
      expect(latticeFor(1, d, false)).toBe(GRID_R1_M)
      expect(farGridStep(d, false)).toBe(farGridStep(d))
    }
  })

  it('is finer on every tier and finer again on each tier up', () => {
    let prev = { r0: Infinity, r1: Infinity, far: Infinity }
    for (const t of DETAIL_TIERS) {
      const d = GEOMETRY[t].terrainDensity
      const now = { r0: latticeFor(0, d, true), r1: latticeFor(1, d, true), far: farGridStep(d, true) }
      expect(now.r0).toBeLessThanOrEqual(GRID_R0_M)
      expect(now.r1).toBeLessThan(GRID_R1_M)
      expect(now.far).toBeLessThanOrEqual(farGridStep(d))
      expect(now.r1).toBeLessThan(prev.r1)
      expect(now.far).toBeLessThan(prev.far)
      expect(now.r0).toBeLessThanOrEqual(prev.r0)
      prev = now
    }
  })

  it('gives Ultra a 28 m R1 lattice and a 100 m far grid', () => {
    expect(latticeFor(1, GEOMETRY.ultra.terrainDensity, true)).toBe(28)
    expect(latticeFor(0, GEOMETRY.ultra.terrainDensity, true)).toBe(24)
    expect(farGridStep(GEOMETRY.ultra.terrainDensity, true)).toBe(100)
  })
})
