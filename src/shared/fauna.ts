// Animals by region (the real-world plan, phase B3, section 3.2): which herd grazes beside the
// road, from the cultural and faunal region and the render biome at the spot (lib/world3d
// biome.ts). Wild herds where they really range (giraffe and zebra in the African savanna,
// springbok and ostrich in the Kalahari and the Karoo, kangaroo and emu across Australia,
// camel and goat in the Sahara and Arabia); elsewhere the farm herds of the old rules (Europe:
// life.ts herdFor by house zone). Pure, no three.js.

import type { KoppenCode, RenderBiome, Region } from './biome'
import { GROUND_CODE } from './mvt-classes'

export type Animal = 'cow' | 'sheep' | 'goat' | 'camel' | 'giraffe' | 'zebra' | 'springbok' | 'ostrich' | 'kangaroo' | 'emu'

export const ANIMALS: Animal[] = ['cow', 'sheep', 'goat', 'camel', 'giraffe', 'zebra', 'springbok', 'ostrich', 'kangaroo', 'emu']

/** Herd size range and how far the herd spreads (metres across) */
export const HERD: Record<Animal, { min: number; max: number; spread: number }> = {
  cow: { min: 3, max: 7, spread: 26 },
  sheep: { min: 5, max: 11, spread: 18 },
  goat: { min: 5, max: 12, spread: 20 },
  camel: { min: 2, max: 6, spread: 28 },
  giraffe: { min: 2, max: 5, spread: 40 },
  zebra: { min: 5, max: 10, spread: 30 },
  springbok: { min: 6, max: 14, spread: 32 },
  ostrich: { min: 2, max: 5, spread: 30 },
  kangaroo: { min: 3, max: 10, spread: 26 },
  emu: { min: 2, max: 5, spread: 24 },
}

/** The wild and arid herds also stand on bare and sandy ground (desert, steppe, savanna) */
export const ARID_ANIMALS = new Set<Animal>(['goat', 'camel', 'giraffe', 'zebra', 'springbok', 'ostrich', 'kangaroo', 'emu'])

type Pick = Array<[Animal, number]>

const pick = (table: Pick, r: number): Animal | null => {
  let acc = 0
  for (const [a, w] of table) {
    acc += w
    if (r < acc) return a
  }
  return null
}

/** Regions with their own herds (the rest keep the farm rules) */
export const FAUNA_REGIONS: ReadonlySet<Region> = new Set<Region>(['southern-africa', 'east-africa', 'australia', 'sahara', 'arabia-persia', 'maghreb', 'sahel'])

const DRY: ReadonlySet<RenderBiome> = new Set(['hot-desert', 'cold-desert', 'steppe'])

/**
 * The herd at a spot, from its region and biome (`r` a stable 0..1 number), or 'farm' where the
 * region keeps the old farm rules (Europe and the rest: life.ts herdFor by house zone), or null
 * for none. The dry Kalahari and Karoo keep few giraffes, more springbok and ostrich
 */
export function faunaFor(region: Region, biome: RenderBiome, r: number, more: { koppen?: KoppenCode; dryness?: number } = {}): Animal | 'farm' | null {
  switch (region) {
    case 'southern-africa':
      // The bushveld: savanna, or the hot semi-arid steppe that is not too dry (Pilanesberg is BSh,
      // dryness 0.53; the Karoo BSk 0.78 and the Kalahari BWh 0.92 are not)
      if (biome === 'savanna' || biome === 'subtropical' || (biome === 'steppe' && more.koppen === 'BSh' && (more.dryness ?? 1) < 0.65)) return pick([['zebra', 0.32], ['springbok', 0.3], ['giraffe', 0.26], ['ostrich', 0.07], ['cow', 0.05]], r)
      // The Karoo (cold steppe, BSk): merino sheep, springbok, ostrich, no giraffes; the Kalahari a few
      if (DRY.has(biome) && more.koppen === 'BSk') return pick([['springbok', 0.45], ['ostrich', 0.3], ['sheep', 0.2], ['goat', 0.05]], r)
      if (DRY.has(biome)) return pick([['springbok', 0.45], ['ostrich', 0.3], ['giraffe', 0.1], ['sheep', 0.1], ['goat', 0.05]], r)
      return pick([['cow', 0.55], ['sheep', 0.35], ['zebra', 0.1]], r)
    case 'east-africa':
      if (biome === 'savanna' || DRY.has(biome)) return pick([['zebra', 0.35], ['springbok', 0.3], ['giraffe', 0.2], ['cow', 0.1], ['goat', 0.05]], r)
      return pick([['cow', 0.6], ['goat', 0.25], ['sheep', 0.15]], r)
    case 'australia':
      if (DRY.has(biome)) return pick([['kangaroo', 0.6], ['emu', 0.3], ['camel', 0.06], ['sheep', 0.04]], r)
      if (biome === 'savanna') return pick([['kangaroo', 0.55], ['emu', 0.2], ['cow', 0.25]], r)
      return pick([['kangaroo', 0.5], ['sheep', 0.25], ['cow', 0.2], ['emu', 0.05]], r)
    case 'sahara':
      return pick([['camel', 0.6], ['goat', 0.4]], r)
    case 'arabia-persia':
      return DRY.has(biome) ? pick([['camel', 0.55], ['goat', 0.35], ['sheep', 0.1]], r) : pick([['goat', 0.5], ['sheep', 0.5]], r)
    case 'maghreb':
      return DRY.has(biome) ? pick([['goat', 0.45], ['sheep', 0.3], ['camel', 0.25]], r) : pick([['sheep', 0.55], ['goat', 0.35], ['cow', 0.1]], r)
    case 'sahel':
      return pick([['goat', 0.45], ['cow', 0.3], ['camel', 0.2], ['sheep', 0.05]], r)
    default:
      return 'farm'
  }
}

/** Ground a herd of this animal may stand on (`r` a stable 0..1 number: farmland only sometimes) */
export function herdGroundOk(animal: Animal, code: number, r: number): boolean {
  if (code === GROUND_CODE.grass) return true
  if (code === GROUND_CODE.farmland) return r < 0.25
  if (!ARID_ANIMALS.has(animal)) return false
  // Desert and steppe: no landcover (bare ground) or sand
  return code === GROUND_CODE.none || code === GROUND_CODE.sand
}
