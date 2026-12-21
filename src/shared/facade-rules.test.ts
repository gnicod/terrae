import { describe, expect, it } from 'vitest'
import { balconyFloors, closedWindow, coreThreshold, FACADE_ALIAS, FACADE_FALLBACK, FACADE_MAX_FLOORS, FACADE_ROWS, facadeStyleOfBiome, packFacade, pitchRawOf, rulesOf, shopBay, unpackFacade } from './facade-rules'
import { PALETTES } from './biome-palette'

describe('facade rules', () => {
  it('names the eight painted rows in order and falls back to the northern row', () => {
    // The eight rows the 3-bit style id carries, and every later painted row borrows one of them
    expect([...FACADE_ROWS, ...Object.keys(FACADE_ALIAS)].sort()).toEqual(Object.keys(PALETTES).sort())
    for (const target of Object.values(FACADE_ALIAS)) expect(FACADE_ROWS).toContain(target)
    expect(facadeStyleOfBiome('med-coast')).toBe(3)
    expect(facadeStyleOfBiome('lavender')).toBe(facadeStyleOfBiome('garrigue'))
    expect(facadeStyleOfBiome('dolomites')).toBe(facadeStyleOfBiome('alpine-valley'))
    expect(facadeStyleOfBiome('english-lowland')).toBe(facadeStyleOfBiome('northern-farm'))
    expect(facadeStyleOfBiome('temperate')).toBe(FACADE_FALLBACK)
    expect(facadeStyleOfBiome('nonsense')).toBe(FACADE_FALLBACK)
  })

  it('packs and unpacks every style, floor count, geo and core bit inside the Int16 the attribute holds', () => {
    for (let style = 0; style < FACADE_ROWS.length; style++) {
      for (const floors of [1, 2, 5, 17, FACADE_MAX_FLOORS, 60]) {
        for (const geo of [false, true]) {
          for (const core of [false, true]) {
            for (const pitch of [2.6, 3.2, 6.4, 12, 13.3, 15.9]) {
              const { pitchAdd, codeAdd } = packFacade(style, floors, geo, core)
              const zRaw = Math.round((pitchRawOf(pitch) / 32 + pitchAdd) * 32)
              const w = 16 * 2.8 * 0 + Math.round(2.8 * 16) + 256 * 6 + codeAdd
              expect(zRaw).toBeLessThanOrEqual(32767)
              expect(w).toBeLessThanOrEqual(32767)
              const u = unpackFacade(zRaw, w)
              expect(u).toEqual({ pitchRaw: pitchRawOf(pitch), floors: Math.min(FACADE_MAX_FLOORS, floors), geo, core, style, code: Math.round(2.8 * 16) + 256 * 6 })
            }
          }
        }
      }
    }
  })

  it('shops in about one bay in three, shut windows in about one in four', () => {
    let shops = 0
    let shut = 0
    let n = 0
    for (let pr = 83; pr < 400; pr += 7) {
      for (let fl = 1; fl < 9; fl++) {
        for (let k = 0; k < 10; k++) {
          n++
          if (shopBay(k, pr, fl)) shops++
          if (closedWindow(k, 3, pr, fl)) shut++
        }
      }
    }
    expect(shops / n).toBeGreaterThan(0.3)
    expect(shops / n).toBeLessThan(0.37)
    expect(shut / n).toBeGreaterThan(0.22)
    expect(shut / n).toBeLessThan(0.28)
  })

  it('balconies: every floor above the ground on the med-coast and atlantic rows, the 2nd and 5th in a Paris block, none elsewhere', () => {
    expect(balconyFloors(3, false, 4)).toEqual([1, 2, 3])
    expect(balconyFloors(6, false, 3)).toEqual([1, 2])
    expect(balconyFloors(7, false, 4)).toBeNull()
    expect(balconyFloors(3, true, 6)).toEqual([1, 4])
    expect(balconyFloors(7, true, 6)).toEqual([1, 4])
    expect(rulesOf(2, true, 3).paris).toBe(false)
    expect(rulesOf(2, true, 5).paris).toBe(true)
    expect(rulesOf(2, false, 9).paris).toBe(false)
  })

  it('shutters on the earth and Mediterranean rows only; shops only in a core', () => {
    const shutters = FACADE_ROWS.map((_r, i) => rulesOf(i, false, 2).shutters)
    expect(shutters).toEqual([false, false, true, true, true, true, false, false])
    expect(rulesOf(3, true, 2).shop).toBe(true)
    expect(rulesOf(3, false, 2).shop).toBe(false)
  })

  it('a village or hamlet never has a core', () => {
    expect(coreThreshold('village')).toBe(Infinity)
    expect(coreThreshold('hamlet')).toBe(Infinity)
    expect(coreThreshold('city')).toBeLessThan(coreThreshold('town'))
  })
})
