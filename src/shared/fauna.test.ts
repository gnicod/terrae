import { describe, expect, it } from 'vitest'
import { ANIMALS, faunaFor, FAUNA_REGIONS, HERD, herdGroundOk } from './fauna'
import { GROUND_CODE } from './mvt-classes'
import { REGIONS } from './biome'

const sample = (region: Parameters<typeof faunaFor>[0], biome: Parameters<typeof faunaFor>[1]) => {
  const seen = new Map<string, number>()
  for (let i = 0; i < 1000; i++) {
    const a = faunaFor(region, biome, (i + 0.5) / 1000)
    seen.set(String(a), (seen.get(String(a)) ?? 0) + 1)
  }
  return seen
}

describe('animals by region', () => {
  it('the bushveld has giraffes, zebras and springbok; the Karoo springbok and ostriches, few giraffes', () => {
    const bush = sample('southern-africa', 'savanna')
    for (const a of ['giraffe', 'zebra', 'springbok']) expect(bush.get(a)).toBeGreaterThan(200)
    const karoo = sample('southern-africa', 'steppe')
    expect(karoo.get('springbok')).toBeGreaterThan(400)
    expect(karoo.get('ostrich')).toBeGreaterThan(250)
    expect(karoo.get('giraffe') ?? 0).toBeLessThan(150)
  })
  it('the hot semi-arid bushveld (Pilanesberg, BSh) has the savanna herds, the drier Karoo steppe does not', () => {
    const bush = new Set<string>()
    const karoo = new Set<string>()
    for (let i = 0; i < 100; i++) {
      bush.add(String(faunaFor('southern-africa', 'steppe', (i + 0.5) / 100, { koppen: 'BSh', dryness: 0.53 })))
      karoo.add(String(faunaFor('southern-africa', 'steppe', (i + 0.5) / 100, { koppen: 'BSk', dryness: 0.78 })))
    }
    expect(bush.has('zebra')).toBe(true)
    expect(karoo.has('zebra')).toBe(false)
    // The Karoo has no giraffes at all
    expect(karoo.has('giraffe')).toBe(false)
  })
  it('Australia has kangaroos everywhere and emus in the outback; the Sahara camels and goats', () => {
    for (const b of ['hot-desert', 'savanna', 'subtropical', 'oceanic'] as const) expect(sample('australia', b).get('kangaroo')).toBeGreaterThan(450)
    expect(sample('australia', 'hot-desert').get('emu')).toBeGreaterThan(250)
    const sahara = sample('sahara', 'hot-desert')
    expect([...sahara.keys()].sort()).toEqual(['camel', 'goat'])
  })
  it('Europe and the rest keep the farm herds', () => {
    for (const r of REGIONS) if (!FAUNA_REGIONS.has(r)) expect(faunaFor(r, 'oceanic', 0.3)).toBe('farm')
    expect(faunaFor('europe-west', 'savanna', 0.5)).toBe('farm')
  })
  it('wild and arid herds also stand on bare and sandy ground, farm herds on grass (and some farmland)', () => {
    expect(herdGroundOk('camel', GROUND_CODE.none, 0)).toBe(true)
    expect(herdGroundOk('kangaroo', GROUND_CODE.sand, 0)).toBe(true)
    expect(herdGroundOk('cow', GROUND_CODE.none, 0)).toBe(false)
    expect(herdGroundOk('cow', GROUND_CODE.grass, 0)).toBe(true)
    expect(herdGroundOk('sheep', GROUND_CODE.farmland, 0.1)).toBe(true)
    expect(herdGroundOk('sheep', GROUND_CODE.farmland, 0.5)).toBe(false)
    expect(herdGroundOk('zebra', GROUND_CODE.wood, 0)).toBe(false)
    for (const a of ANIMALS) expect(HERD[a].max).toBeGreaterThanOrEqual(HERD[a].min)
  })
})
