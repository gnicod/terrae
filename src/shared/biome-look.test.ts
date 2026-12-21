import { describe, expect, it } from 'vitest'
import type { BiomeInfo } from './biome'
import { biomeLook, mixHex } from './biome-look'
import { monthForPick, seasonLook } from './season'

const info = (o: Partial<BiomeInfo>): BiomeInfo => ({
  biome: 'oceanic', koppen: 'Cfb', koppenLocal: 'Cfb', band: 'lowland', region: 'europe-west', country: 'FR', drivingSide: 'right',
  dryness: 0.2, wetness: new Array(12).fill(0.8), tempC: new Array(12).fill(12), snowCover: new Array(12).fill(0), snowLineM: new Array(12).fill(3000),
  treelineM: 2100, cellElevM: 200, coastKm: 50, mix: null, source: 'window', hemisphere: 'N', tropical: false,
  ...o,
})

/** Hue (degrees) and saturation of a hex colour */
function hueSat(hex: string): [number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  const mx = Math.max(r, g, b)
  const d = mx - Math.min(r, g, b)
  if (!d) return [0, 0]
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4
  return [(h * 60 + 360) % 360, d / mx]
}
const green = (hex: string) => {
  const [h, s] = hueSat(hex)
  return h >= 70 && h <= 160 && s > 0.25
}

const SAHARA = info({ biome: 'hot-desert', koppen: 'BWh', koppenLocal: 'BWh', region: 'sahara', dryness: 0.97, wetness: new Array(12).fill(0.02), snowLineM: new Array(12).fill(9000) })

describe('ground looks per biome', () => {
  it('keeps the hand-tuned table in Europe (the Alps, Brittany)', () => {
    const base = seasonLook('summer', 'alps')
    const lk = biomeLook(base, info({}), 'summer', 6, true)
    expect(lk.grass).toEqual(base.grass)
    expect(lk.snowLineM).toBe(base.snowLineM)
    expect(lk.tuned).toBe(true)
  })
  it('paints the Sahara sand and gravel in every season: no green, no flowers, no snow', () => {
    for (const se of ['spring', 'summer', 'autumn', 'winter'] as const) {
      const lk = biomeLook(seasonLook(se, 'temperate'), SAHARA, se, monthForPick(se, 25), false)
      for (const c of [lk.grass.low, lk.grass.high, lk.grass.floor, lk.ground.mottle]) expect(green(c)).toBe(false)
      expect(lk.flowers.density).toBe(0)
      expect(lk.tuftShare).toBeLessThan(0.1)
      expect(lk.snowLineM).toBeGreaterThan(5000)
      expect(lk.dryBeds).toBe(true)
    }
  })
  it('turns desert fields into irrigated green', () => {
    const lk = biomeLook(seasonLook('summer', 'temperate'), SAHARA, 'summer', 6, false)
    expect(lk.fieldsGround.slice(0, 3).every(green)).toBe(true)
  })
  it('reads the red centre of Australia red, and greens its spinifex in a wet month', () => {
    const ali = info({ biome: 'hot-desert', koppen: 'BWh', region: 'australia', dryness: 0.85, wetness: [0.35, 0.3, 0.2, 0.1, 0.1, 0.05, 0.05, 0.05, 0.05, 0.1, 0.15, 0.25], hemisphere: 'S' })
    const dry = biomeLook(seasonLook('winter', 'temperate'), ali, 'winter', monthForPick('winter', -23.7), false)
    expect(hueSat(dry.grass.low)[0]).toBeLessThan(25)
    const wet = biomeLook(seasonLook('summer', 'temperate'), ali, 'summer', monthForPick('summer', -23.7), false)
    expect(wet.grass.high).not.toBe(dry.grass.high)
  })
  it('makes a savanna golden in the dry season and green in the wet one', () => {
    const sav = info({ biome: 'savanna', koppen: 'Aw', region: 'southern-africa', dryness: 0.45, wetness: [0.9, 0.9, 0.8, 0.5, 0.2, 0.1, 0.05, 0.05, 0.1, 0.3, 0.6, 0.8], tropical: true })
    const wet = biomeLook(seasonLook('summer', 'temperate'), sav, 'summer', 0, false)
    const dry = biomeLook(seasonLook('winter', 'temperate'), sav, 'winter', 7, false)
    expect(green(wet.grass.low)).toBe(true)
    expect(green(dry.grass.low)).toBe(false)
  })
  it('greens a monsoon-driven hot steppe in July and dries it in January (Udaipur)', () => {
    const udaipur = info({ biome: 'steppe', koppen: 'BSh', region: 'south-asia', dryness: 0.65, wetness: [0.05, 0.05, 0.03, 0.02, 0.05, 0.3, 0.95, 0.95, 0.6, 0.1, 0.05, 0.05] })
    expect(green(biomeLook(seasonLook('summer', 'temperate'), udaipur, 'summer', 6, false).grass.low)).toBe(true)
    expect(green(biomeLook(seasonLook('winter', 'temperate'), udaipur, 'winter', 0, false).grass.low)).toBe(false)
  })
  it('lays snow only where the climatology does (Lapland in January)', () => {
    const lap = info({ biome: 'boreal', koppen: 'Dfc', region: 'europe-nordic', snowCover: [1, 1, 1, 0.8, 0.2, 0, 0, 0, 0, 0.3, 0.8, 1], snowLineM: [-500, -500, -500, 0, 600, 3000, 3000, 3000, 2000, 300, -500, -500] })
    expect(biomeLook(seasonLook('winter', 'temperate'), lap, 'winter', 0, false).snowLineM).toBeLessThan(0)
    expect(biomeLook(seasonLook('summer', 'temperate'), lap, 'summer', 6, false).snowLineM).toBeGreaterThan(2000)
  })
  it('mixes hex colours', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#102030', '#102030', 0.7)).toBe('#102030')
  })
})
