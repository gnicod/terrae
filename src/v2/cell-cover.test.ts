import { describe, expect, it } from 'vitest'
import { boxDist, COVER_MAX, countFor, coverCaps, coverPriced, coverScale, coverWant, FLOWER_TRIS, flowerReach, tuftReach } from './cell-cover'
import { MIX_WEIGHTS, SPARSE_WEIGHTS, splitMix, sumMix } from './cell-budget'

describe('cell-cover', () => {
  it('weights of both sets still sum to 1', () => {
    expect(sumMix(MIX_WEIGHTS)).toBeCloseTo(1, 9)
    expect(sumMix(SPARSE_WEIGHTS)).toBeCloseTo(1, 9)
  })
  it('the fades: all near, none past the reach, monotone', () => {
    expect(flowerReach(10)).toBe(1)
    expect(flowerReach(100)).toBe(0)
    expect(flowerReach(40)).toBe(1)
    expect(tuftReach(30)).toBe(1)
    expect(tuftReach(150)).toBe(0)
    let prev = 1
    for (let d = 0; d < 160; d += 5) {
      expect(flowerReach(d)).toBeLessThanOrEqual(prev)
      prev = flowerReach(d)
    }
  })
  it('countFor takes the ranks under the share', () => {
    const r = [0.1, 0.3, 0.5, 0.7, 0.9]
    expect(countFor(r, 0)).toBe(0)
    expect(countFor(r, 0.5)).toBe(2)
    expect(countFor(r, 1)).toBe(5)
  })
  it('want is the window the rider sees, capped; the scale thins the density; the price follows the window', () => {
    expect(coverWant(0, 1, 1)).toBe(0)
    expect(coverWant(100, 1.8, 1.8)).toBeLessThan(coverWant(5000, 1.8, 1.8))
    expect(coverWant(100_000, 4.5, 6)).toBe(COVER_MAX)
    expect(coverWant(5000, 1, 1)).toBe(coverWant(9000, 1, 1))
    expect(coverScale(500, 1000)).toBe(0.5)
    expect(coverScale(3000, 1000)).toBe(1)
    expect(coverScale(0, 0)).toBe(1)
    const full = coverCaps(1, 400, 1.8, 1.8)
    const half = coverCaps(0.5, 400, 1.8, 1.8)
    expect(half.flowers).toBeCloseTo(full.flowers / 2, -1)
    expect(coverCaps(1, 9000, 1.8, 1.8).flowers).toBe(24_000)
    expect(coverCaps(0, 3000, 1, 1)).toEqual({ flowers: 0, tufts: 0 })
    // Priced by the window: 3000 m of road costs what 260 m does
    expect(coverPriced(full.flowers, full.tufts, 3000)).toBeLessThanOrEqual(coverWant(3000, 1.8, 1.8) + 5)
    expect(coverPriced(10, 0, 100)).toBe(10 * FLOWER_TRIS)
  })
  it('boxDist is 0 inside and euclidean outside', () => {
    expect(boxDist(0, 10, 0, 10, 5, 5)).toBe(0)
    expect(boxDist(0, 10, 0, 10, 13, 14)).toBe(5)
  })
  it('splitMix gives cover its weight and stays within the total', () => {
    const m = splitMix({ bld: 50_000, trees: 50_000, life: 3000, fields: 1500, extras: 7000, cover: 16_000 }, 40_000)
    expect(m.cover).toBeGreaterThan(0)
    expect(sumMix(m)).toBeLessThanOrEqual(40_000)
    expect(splitMix({ bld: 5, trees: 5, life: 0, fields: 0, extras: 0 }, 10).cover).toBe(0)
  })
})
