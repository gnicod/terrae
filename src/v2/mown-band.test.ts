import { describe, expect, it } from 'vitest'
import { HALF_WIDTH_M } from './distance-field'
import { MOWN_END_M, MOWN_FULL_M, MownIndex, mownSteps, mownWeight } from './mown-band'
import { runSync } from '../shared/steps'

const road = { cls: 'tertiary', sx: [0, 50, 100], sz: [0, 0, 0] }

describe('mown band (L1)', () => {
  it('measures to the road edge, not its centre', () => {
    const ix = new MownIndex([road])
    const h = HALF_WIDTH_M.tertiary
    expect(ix.edgeDistance(25, h + 1.5)).toBeCloseTo(1.5, 5)
    expect(ix.edgeDistance(25, 0)).toBeCloseTo(-h, 5)
    expect(ix.edgeDistance(25, 60)).toBe(Infinity)
  })

  it('is full beside the tarmac, gone past MOWN_END_M, and smooth between', () => {
    expect(mownWeight(-2)).toBe(1)
    expect(mownWeight(MOWN_FULL_M)).toBe(1)
    expect(mownWeight(MOWN_END_M)).toBe(0)
    expect(mownWeight((MOWN_FULL_M + MOWN_END_M) / 2)).toBeCloseTo(0.5, 5)
  })

  it('writes 8 bit weights per vertex and skips decks', () => {
    const h = HALF_WIDTH_M.tertiary
    const xz = [10, h + 0.2, 10, h + 1.7, 10, h + 5, 10, -h - 0.3]
    const w = runSync(mownSteps(xz, [road]))
    expect(w[0]).toBe(255)
    expect(w[1]).toBeGreaterThan(0)
    expect(w[1]).toBeLessThan(255)
    expect(w[2]).toBe(0)
    expect(w[3]).toBe(255)
    const bridge = runSync(mownSteps(xz, [{ ...road, kind: ['bridge', 'bridge', 'bridge'] }]))
    expect(Array.from(bridge)).toEqual([0, 0, 0, 0])
  })
})
