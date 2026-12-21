import { describe, expect, it } from 'vitest'
import { forestMix, hasBocage, pickSpecies, treeRows, roadsideMix, scrubMix, SPECIES, SPECIES_ALL, riparianOnly, treeRegion, treeRegionOf, type Species, type TreeRegion } from './trees'
import { houseZone } from './zones'
import { seasonLook, SEASONS_ALL, treeLook } from './season'

/** Every species a mix can give, sampled across 0..1 */
function speciesOf(region: TreeRegion, altM: number, setting: 'forest' | 'roadside' | 'scrub' = 'forest'): Set<Species> {
  const out = new Set<Species>()
  for (let i = 0; i < 200; i++) out.add(pickSpecies(region, altM, (i + 0.5) / 200, setting))
  return out
}

const regionAt = (lng: number, lat: number, alt: number) => treeRegion(houseZone(lng, lat, alt))

describe('tree species by region and altitude', () => {
  it('maps real places to the tree regions', () => {
    expect(regionAt(6.07, 45.09, 1800)).toBe('alps') // Alpe d'Huez
    expect(regionAt(6.07, 45.09, 700)).toBe('alps') // Bourg-d'Oisans, valley
    expect(regionAt(5.37, 43.53, 200)).toBe('med') // Aix-en-Provence
    expect(regionAt(-3.7, 40.4, 650)).toBe('spain') // Madrid
    expect(regionAt(2.82, 41.98, 80)).toBe('spain') // Girona
    expect(regionAt(6.02, 47.24, 250)).toBe('jura') // Besançon
    expect(regionAt(9.19, 45.46, 120)).toBe('lombardy') // Milan
    expect(regionAt(-2.76, 48.0, 100)).toBe('atlantic') // Brittany
    expect(regionAt(0.1, 49.2, 100)).toBe('atlantic') // Normandy
    expect(regionAt(3.72, 51.05, 10)).toBe('flanders') // Ghent
    expect(regionAt(1.9, 46.8, 150)).toBe('generic') // Indre
  })

  it('Alps: beech below about 1,000 m, spruce, fir and larch above, larch toward the tree line', () => {
    const low = speciesOf('alps', 700)
    expect(low.has('beech')).toBe(true)
    const mid = speciesOf('alps', 1300)
    expect(mid.has('beech')).toBe(false)
    expect([...mid].sort()).toEqual(['fir', 'larch', 'spruce'])
    const high = speciesOf('alps', 1900)
    expect(high.has('larch')).toBe(true)
    expect(high.has('beech')).toBe(false)
    expect(forestMix('alps', 1900).find((m) => m.species === 'larch')!.weight).toBeGreaterThan(forestMix('alps', 1300).find((m) => m.species === 'larch')!.weight)
  })

  it('Provence: stone pine, holm oak and garrigue in the woods; cypress and olive-like shrubs on the verges', () => {
    expect([...speciesOf('med', 200)]).toEqual(expect.arrayContaining(['stone-pine', 'holm-oak', 'garrigue']))
    expect([...speciesOf('med', 200, 'roadside')]).toEqual(expect.arrayContaining(['cypress', 'olive']))
    expect(speciesOf('med', 200, 'scrub').has('garrigue')).toBe(true)
    // No Alpine spruce by the sea
    expect(speciesOf('med', 200).has('spruce')).toBe(false)
  })

  it('Spain: cork and holm oak with stone pine', () => {
    expect([...speciesOf('spain', 400)].sort()).toEqual(['cork-oak', 'holm-oak', 'stone-pine'])
  })

  it('Jura: spruce and beech', () => {
    const s = speciesOf('jura', 800)
    expect(s.has('spruce')).toBe(true)
    expect(s.has('beech')).toBe(true)
  })

  it('Lombardy: chestnut woods and poplar rows along the road', () => {
    expect(speciesOf('lombardy', 200).has('chestnut')).toBe(true)
    expect(treeRows('lombardy').map((r) => r.species)).toEqual(['poplar'])
  })

  it('Atlantic: oak and chestnut, hedgerow bocage; Flanders: poplar and pollarded willow rows', () => {
    expect([...speciesOf('atlantic', 100)]).toEqual(expect.arrayContaining(['oak', 'chestnut']))
    expect(hasBocage('atlantic')).toBe(true)
    expect(hasBocage('alps')).toBe(false)
    expect(treeRows('flanders').map((r) => r.species).sort()).toEqual(['poplar', 'willow'])
    expect(speciesOf('flanders', 10, 'roadside').has('willow')).toBe(true)
  })

  it('Generic: mixed oak, beech and pine', () => {
    expect([...speciesOf('generic', 200)].sort()).toEqual(['beech', 'oak', 'pine'])
  })

  it('a wood tagged leaf_type keeps only needles or leaves', () => {
    for (const r of ['alps', 'med', 'jura', 'generic', 'atlantic'] as TreeRegion[]) {
      for (let i = 0; i < 50; i++) {
        expect(SPECIES[pickSpecies(r, 600, i / 50, 'forest', 'needleleaved')].needles).toBe(true)
        expect(SPECIES[pickSpecies(r, 600, i / 50, 'forest', 'broadleaved')].needles).toBe(false)
      }
    }
  })

  it('scrub only in the south, and every mix only names known species', () => {
    expect(scrubMix('alps')).toBeNull()
    for (const r of ['alps', 'med', 'spain', 'jura', 'lombardy', 'atlantic', 'flanders', 'generic'] as TreeRegion[]) {
      for (const alt of [0, 800, 1200, 1800]) for (const m of [...forestMix(r, alt), ...roadsideMix(r, alt)]) expect(SPECIES_ALL).toContain(m.species)
    }
  })
})

describe('tree species through the seasons', () => {
  it('larch gold in autumn (some already bare, golden-brown) and bare in winter, deciduous bare in winter, evergreens keep their crowns', () => {
    const autumn = treeLook(seasonLook('autumn', 'alps'), 'autumn', 'larch')
    expect(autumn.bareShare).toBeGreaterThan(0)
    expect(autumn.bareShare).toBeLessThan(0.5)
    expect(treeLook(seasonLook('winter', 'alps'), 'winter', 'larch').bareShare).toBe(1)
    for (const sp of ['oak', 'beech', 'chestnut', 'poplar', 'willow'] as Species[]) expect(treeLook(seasonLook('winter', 'temperate'), 'winter', sp).bareShare).toBe(1)
    for (const s of SEASONS_ALL) for (const sp of ['spruce', 'fir', 'pine', 'stone-pine', 'cypress', 'holm-oak', 'cork-oak', 'olive'] as Species[]) {
      expect(treeLook(seasonLook(s, 'temperate'), s, sp).bareShare).toBe(0)
    }
  })

  it('autumn colours differ by species (beech copper, poplar yellow)', () => {
    const lk = seasonLook('autumn', 'temperate')
    expect(treeLook(lk, 'autumn', 'beech').colours).not.toEqual(treeLook(lk, 'autumn', 'poplar').colours)
    expect(treeLook(lk, 'summer', 'holm-oak').colours).toEqual(treeLook(lk, 'winter', 'holm-oak').colours)
  })
})

describe('trees beyond Europe (real-world plan B2)', () => {
  const at = (biome: string, region: string, lat = 0, country: string | null = null) => treeRegionOf('generic', { biome, region, country } as never, lat)
  it('keeps the tuned zones (the Alps, Brittany)', () => {
    expect(treeRegionOf('alpine-chalet', { biome: 'boreal', region: 'europe-west', country: 'FR' } as never, 45)).toBe('alps')
    expect(treeRegionOf('brittany', { biome: 'oceanic', region: 'europe-west', country: 'FR' } as never, 48)).toBe('atlantic')
  })
  it('gives the Sahara palms in its oases and shrubs on the reg, the Atacama nothing but shrubs', () => {
    expect(forestMix(at('hot-desert', 'sahara'), 0).map((m) => m.species)).toContain('date-palm')
    expect(roadsideMix(at('hot-desert', 'maghreb'), 0).map((m) => m.species)).toContain('shrub')
    expect(at('hot-desert', 'andes')).toBe('bare')
  })
  it('draws the baobab line: Limpopo yes, Pilanesberg no', () => {
    expect(at('savanna', 'southern-africa', -23)).toBe('savanna-baobab')
    expect(at('savanna', 'southern-africa', -25.3)).toBe('savanna-africa')
  })
  it('keeps at most 4 kits per region, every one a species we draw', () => {
    const regions: TreeRegion[] = ['desert-sahara', 'desert-kalahari', 'desert-australia', 'desert-americas', 'desert-thar', 'desert-cold', 'steppe-africa', 'steppe-americas', 'steppe-asia', 'savanna-africa', 'savanna-baobab', 'savanna-australia', 'savanna-tropics', 'rainforest', 'monsoon', 'med-world', 'boreal', 'tundra', 'bare', 'prairie']
    for (const r of regions) {
      const kits = new Set([...forestMix(r, 0), ...forestMix(r, 900), ...roadsideMix(r, 0)].map((m) => m.species))
      expect(kits.size).toBeLessThanOrEqual(4)
      for (const k of kits) expect(SPECIES_ALL).toContain(k)
    }
  })
  it('keeps the Kansas prairie open: trees along the creeks only', () => {
    expect(at('continental', 'na-plains', 38.4)).toBe('prairie')
    expect(riparianOnly('prairie')).toBe(true)
    expect(riparianOnly('generic')).toBe(false)
  })
  it('gives Lapland birch and spruce', () => {
    expect(roadsideMix(at('boreal', 'europe-nordic', 66.5), 0).map((m) => m.species).sort()).toEqual(['birch', 'spruce'])
  })
})
