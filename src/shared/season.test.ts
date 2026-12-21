import { describe, expect, it } from 'vitest'
import { CROPS, pickOf, resolveSeason, seasonLook, seasonOf, seasonZone, SEASON_ZONES, SEASONS_ALL, treeLook } from './season'
import { cropOf } from './fields'

const HEX = /^#[0-9a-f]{6}$/i
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
/** Saturation of a hex colour (HSL), 0..1 */
const sat = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => v / 255)
  const mx = Math.max(r, g, b)
  const mn = Math.min(r, g, b)
  const l = (mx + mn) / 2
  return mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1))
}

describe('season table', () => {
  it('maps the ride date to its season, and a pick wins over Auto', () => {
    expect(seasonOf(new Date(2026, 3, 12))).toBe('spring')
    expect(seasonOf(new Date(2026, 6, 14))).toBe('summer')
    expect(seasonOf(new Date(2026, 9, 4))).toBe('autumn')
    expect(seasonOf(new Date(2026, 0, 20))).toBe('winter')
    expect(seasonOf(new Date(2026, 11, 1))).toBe('winter')
    const now = new Date(2026, 9, 4)
    expect(resolveSeason('auto', new Date(2027, 4, 1), now)).toBe('spring')
    expect(resolveSeason('auto', null, now)).toBe('autumn')
    expect(resolveSeason('auto', new Date('nope'), now)).toBe('autumn')
    expect(resolveSeason('winter', new Date(2027, 4, 1), now)).toBe('winter')
  })

  it('puts every house zone in a climate zone', () => {
    expect(seasonZone('alpine-chalet')).toBe('alps')
    expect(seasonZone('alpine-valley')).toBe('alps')
    expect(seasonZone('provence')).toBe('med')
    expect(seasonZone('spain-med')).toBe('med')
    expect(seasonZone('normandy')).toBe('temperate')
    expect(seasonZone('franche-comte')).toBe('temperate')
  })

  it('gives a complete look (valid colours, every crop) for each season and zone', () => {
    for (const s of SEASONS_ALL) {
      for (const z of SEASON_ZONES) {
        const l = seasonLook(s, z)
        const all = [l.grass.low, l.grass.high, l.grass.floor, ...l.fieldsGround, ...l.tufts, ...l.canopy.broad, ...l.canopy.conifer, l.canopy.larch, ...l.canopy.blossom, ...l.canopy.bare, ...l.vines, ...l.orchard, ...l.flowers.species]
        for (const h of all) expect(h).toMatch(HEX)
        for (const c of CROPS) {
          expect(l.crops[c]).toHaveLength(2)
          for (const h of l.crops[c]) expect(h).toMatch(HEX)
        }
        expect(l.flowers.density).toBeGreaterThanOrEqual(0)
        expect(l.flowers.density).toBeLessThanOrEqual(1)
      }
    }
  })

  it('flowers: dense in spring, fewer in summer, a few in autumn, none in winter', () => {
    for (const z of SEASON_ZONES) {
      const d = SEASONS_ALL.map((s) => seasonLook(s, z).flowers.density)
      expect(d[0]).toBe(1)
      expect(d[1]).toBeLessThan(d[0])
      expect(d[2]).toBeLessThan(d[1])
      expect(d[2]).toBeGreaterThan(0)
      expect(d[3]).toBe(0)
    }
    // Lavender on Provence verges in summer, poppies everywhere
    expect(seasonLook('summer', 'med').flowers.species).toContain('#9479c9')
    expect(seasonLook('summer', 'temperate').flowers.species).not.toContain('#9479c9')
    expect(seasonLook('summer', 'temperate').flowers.species).toContain('#d43a2f')
  })

  it('trees: blossom in spring, gold larches in autumn, bare deciduous in winter, conifers dark green all year', () => {
    expect(seasonLook('spring', 'temperate').canopy.blossomShare).toBeGreaterThan(0.2)
    expect(seasonLook('summer', 'temperate').canopy.blossomShare).toBeLessThan(0.1)
    const larch = rgb(seasonLook('autumn', 'alps').canopy.larch)
    expect(larch[0]).toBeGreaterThan(larch[1])
    expect(larch[1]).toBeGreaterThan(larch[2])
    expect(seasonLook('winter', 'temperate').canopy.bareShare).toBe(1)
    // The Mediterranean keeps its evergreens: they are evergreen species (trees.test.ts), not a lower bare share
    expect(treeLook(seasonLook('winter', 'med'), 'winter', 'holm-oak').bareShare).toBe(0)
    for (const s of SEASONS_ALL) for (const c of seasonLook(s, 'temperate').canopy.conifer) {
      const [r, g, b] = rgb(c)
      expect(g).toBeGreaterThan(r)
      expect(g).toBeGreaterThan(b)
      expect(g).toBeLessThan(110)
    }
  })

  it('snow: lowest in winter, the Alps keep it longer, the south melts first', () => {
    for (const z of SEASON_ZONES) {
      const w = seasonLook('winter', z).snowLineM
      for (const s of ['spring', 'summer', 'autumn'] as const) expect(seasonLook(s, z).snowLineM).toBeGreaterThan(w)
    }
    for (const s of SEASONS_ALL) {
      expect(seasonLook(s, 'alps').snowLineM).toBeLessThan(seasonLook(s, 'temperate').snowLineM)
      expect(seasonLook(s, 'med').snowLineM).toBeGreaterThan(seasonLook(s, 'temperate').snowLineM)
    }
  })

  it('grass: the Mediterranean stays greener in winter, autumn turns olive-ochre, never neon', () => {
    const g = (h: string) => { const [r, gg, b] = rgb(h); return gg - (r + b) / 2 }
    expect(g(seasonLook('winter', 'med').grass.low)).toBeGreaterThan(g(seasonLook('winter', 'temperate').grass.low))
    const au = rgb(seasonLook('autumn', 'temperate').grass.low)
    expect(au[0]).toBeGreaterThan(110)
    for (const s of SEASONS_ALL) for (const z of SEASON_ZONES) {
      const l = seasonLook(s, z)
      for (const h of [l.grass.low, l.grass.high, ...l.canopy.broad.filter((c) => rgb(c)[1] > rgb(c)[0])]) expect(sat(h)).toBeLessThan(0.5)
    }
  })

  it('crops: hay-yellow wheat in summer, ploughed brown in autumn, sunflowers only in the south, lavender in Provence', () => {
    const [r, gg, b] = rgb(seasonLook('summer', 'temperate').crops.wheat[0])
    expect(r).toBeGreaterThan(gg)
    expect(gg).toBeGreaterThan(b + 50)
    const au = rgb(seasonLook('autumn', 'temperate').crops.wheat[0])
    expect(au[0]).toBeLessThan(150)
    expect(au[0]).toBeGreaterThan(au[2])
    const provence = new Set(Array.from({ length: 20 }, (_, i) => cropOf('provence', i / 20)))
    expect(provence.has('lavender')).toBe(true)
    expect(provence.has('sunflower')).toBe(true)
    expect(new Set(Array.from({ length: 20 }, (_, i) => cropOf('normandy', i / 20))).has('lavender')).toBe(false)
    expect(pickOf(['a', 'b', 'c'], 0.99)).toBe('c')
    expect(pickOf(['a', 'b', 'c'], 1)).toBe('c')
  })
})
