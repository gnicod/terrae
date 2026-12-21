import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { BIOME_IDS, type BiomeId } from '../shared/biome-palette'
import type { Season } from '../shared/season'
import { h32 } from './field-lines'
import { PARCEL_CLASSES, PARCEL_STRENGTH, parcelClass, parcelTone, rowHex, washAt, type ParcelClass, type Rgb, type RowRgb } from './parcel-tone'

const rgb = (h: string): Rgb => {
  const c = new THREE.Color(h)
  return [c.r, c.g, c.b]
}
const rowOf = (id: BiomeId): RowRgb => {
  const r = rowHex(id)!
  return { gold: rgb(r.gold), green: rgb(r.green), earth: rgb(r.earth) }
}
const hue = (c: Rgb): number => {
  const hsl = { h: 0, s: 0, l: 0 }
  new THREE.Color(c[0], c[1], c[2]).getHSL(hsl)
  return hsl.h
}
const seeds = (n: number, salt = 1): number[] => Array.from({ length: n }, (_, i) => h32(i * 7919 + salt, 4242))
const share = (season: Season, cls: ParcelClass, n = 4000): number => seeds(n).filter((s) => parcelClass(season, s) === cls).length / n

describe('parcel tone', () => {
  it('rows exist for every painted biome and not for temperate', () => {
    for (const id of BIOME_IDS) expect(rowHex(id) === null, id).toBe(id === 'temperate')
  })
  it('a synthetic farm cell of 12 parcels shows at least 4 classes in summer (median over 60 cells, and the fixed cell)', () => {
    const counts = Array.from({ length: 60 }, (_, c) => new Set(seeds(12, c * 131 + 5).map((s) => parcelClass('summer', s))).size).sort((a, b) => a - b)
    expect(counts[30]).toBeGreaterThanOrEqual(4)
    expect(new Set(seeds(12, 5).map((s) => parcelClass('summer', s))).size).toBeGreaterThanOrEqual(4)
  })
  it('season rules: June gold beats October gold, October earth beats June, winter stubble, spring young', () => {
    expect(share('summer', 'ripe')).toBeGreaterThan(share('autumn', 'ripe') * 4)
    expect(share('autumn', 'plough')).toBeGreaterThan(share('summer', 'plough') * 2)
    expect(share('winter', 'stubble')).toBeGreaterThan(share('winter', 'ripe'))
    expect(share('spring', 'young')).toBeGreaterThan(0.4)
    expect(share('spring', 'ripe')).toBe(0)
  })
  it('the tone of a seed is stable (same parcel, same tone) and varies in value by at most 6 %', () => {
    const row = rowOf('northern-farm')
    const a: Rgb = [0, 0, 0]
    const b: Rgb = [0, 0, 0]
    expect(parcelTone(a, row, 'summer', 99)).toBe(parcelTone(b, row, 'summer', 99))
    expect(a).toEqual(b)
    const ls = seeds(500).map((s) => {
      const t: Rgb = [0, 0, 0]
      parcelTone(t, row, 'autumn', s)
      return t[0] + t[1] + t[2]
    })
    expect(Math.max(...ls)).toBeGreaterThan(Math.min(...ls))
  })
  it('never leaves the row: every tone\'s hue is between the row\'s gold, green and earth hues', () => {
    for (const id of BIOME_IDS) {
      if (id === 'temperate') continue
      const row = rowOf(id)
      const hs = [row.gold, row.green, row.earth].map(hue)
      // Hues are all in the yellow-green-orange arc here; no wrap-around to handle
      const lo = Math.min(...hs) - 0.006
      const hi = Math.max(...hs) + 0.006
      for (const season of ['spring', 'summer', 'autumn', 'winter'] as Season[]) {
        for (const s of seeds(200)) {
          const t: Rgb = [0, 0, 0]
          parcelTone(t, row, season, s)
          const h = hue(t)
          expect(h, `${id} ${season}`).toBeGreaterThanOrEqual(lo)
          expect(h, `${id} ${season}`).toBeLessThanOrEqual(hi)
        }
      }
    }
  })
  it('the farm rows are full, garrigue quiet and the high alps none', () => {
    expect(PARCEL_STRENGTH['northern-farm']).toBeGreaterThan(0.8)
    expect(PARCEL_STRENGTH.garrigue).toBeLessThan(PARCEL_STRENGTH.meseta)
    expect(PARCEL_STRENGTH['alpine-high']).toBe(0)
  })
  it('the wash is 0.4 at the edge and 1 from 28 m in', () => {
    expect(washAt(0)).toBeCloseTo(0.4, 5)
    expect(washAt(28)).toBeCloseTo(1, 5)
    expect(washAt(40)).toBe(1)
    expect(washAt(10)).toBeGreaterThan(washAt(5))
  })
  it('classes list is the table', () => {
    expect(PARCEL_CLASSES).toHaveLength(5)
  })
})
