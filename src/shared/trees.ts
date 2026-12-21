// Which trees grow where: tree species by region (from the house-style zone table), altitude
// band and, where a source carries it, the OSM `leaf_type` of the wood. Pure data plus a
// weighted pick, so the scene stays a renderer and the choice is testable.
//
// OpenMapTiles (our vector tiles) drops `leaf_type`, so today it arrives undefined; a baked
// tile set that keeps it only has to pass it through.

import { pickWeighted, type HouseZone } from './zones'
import type { BiomeInfo } from './biome'

export type Species =
  | 'spruce' | 'fir' | 'larch' | 'pine' | 'canary-pine' | 'stone-pine' | 'cypress'
  | 'oak' | 'beech' | 'chestnut' | 'holm-oak' | 'cork-oak' | 'olive' | 'garrigue' | 'poplar' | 'willow' | 'hedge'
  // The world beyond Europe (real-world plan B2): umbrella acacia (also camelthorn, mesquite,
  // khejri), baobab, date palm, tropical palm (coconut, buriti), saguaro, eucalyptus (ghost
  // gum), birch, tamarisk, desert shrub clump, tropical broadleaf
  | 'acacia' | 'baobab' | 'date-palm' | 'palm' | 'saguaro' | 'eucalyptus' | 'birch' | 'tamarisk' | 'shrub' | 'tropical'

// The lower boughs of these conifers stay near the ground even on
// mature trees. Their far silhouettes share the same crown envelope.
export const CONE_CROWNS: ReadonlySet<Species> = new Set(['spruce', 'fir', 'larch'])

export const SPECIES_ALL: Species[] = [
  'spruce', 'fir', 'larch', 'pine', 'canary-pine', 'stone-pine', 'cypress', 'oak', 'beech', 'chestnut', 'holm-oak', 'cork-oak', 'olive', 'garrigue', 'poplar', 'willow', 'hedge',
  'acacia', 'baobab', 'date-palm', 'palm', 'saguaro', 'eucalyptus', 'birch', 'tamarisk', 'shrub', 'tropical',
]

/** How a species goes through the year: evergreen, or leafless in winter (larch drops its needles too) */
export type Leaf = 'evergreen' | 'deciduous'

export interface SpeciesInfo {
  leaf: Leaf
  /** Needles or leaves (OSM leaf_type) */
  needles: boolean
  /** Crown radius at scale 1, metres (road clearance, camera occluders) */
  crownR: number
  /** Top at scale 1, metres */
  height: number
}

export const SPECIES: Record<Species, SpeciesInfo> = {
  spruce: { leaf: 'evergreen', needles: true, crownR: 2.4, height: 11 },
  fir: { leaf: 'evergreen', needles: true, crownR: 3.0, height: 10 },
  larch: { leaf: 'deciduous', needles: true, crownR: 2.6, height: 11 },
  pine: { leaf: 'evergreen', needles: true, crownR: 2.8, height: 10 },
  'canary-pine': { leaf: 'evergreen', needles: true, crownR: 4.1, height: 14.4 },
  'stone-pine': { leaf: 'evergreen', needles: true, crownR: 4.4, height: 9 },
  cypress: { leaf: 'evergreen', needles: true, crownR: 1.2, height: 10 },
  oak: { leaf: 'deciduous', needles: false, crownR: 4.2, height: 9 },
  beech: { leaf: 'deciduous', needles: false, crownR: 3.4, height: 10.5 },
  chestnut: { leaf: 'deciduous', needles: false, crownR: 4.0, height: 9.5 },
  'holm-oak': { leaf: 'evergreen', needles: false, crownR: 3.4, height: 7 },
  'cork-oak': { leaf: 'evergreen', needles: false, crownR: 3.8, height: 7.5 },
  olive: { leaf: 'evergreen', needles: false, crownR: 2.2, height: 4 },
  garrigue: { leaf: 'evergreen', needles: false, crownR: 1.1, height: 1.2 },
  poplar: { leaf: 'deciduous', needles: false, crownR: 1.6, height: 15 },
  willow: { leaf: 'deciduous', needles: false, crownR: 2.4, height: 5.5 },
  // Hedgerows keep their mass through the winter (holly, gorse, bramble, dead leaves): they brown, never go bare
  hedge: { leaf: 'evergreen', needles: false, crownR: 1.4, height: 2.2 },
  acacia: { leaf: 'evergreen', needles: false, crownR: 3.8, height: 5 },
  // Leafless in the dry season (the season table's winter there)
  baobab: { leaf: 'deciduous', needles: false, crownR: 3.2, height: 8 },
  'date-palm': { leaf: 'evergreen', needles: false, crownR: 3.2, height: 10 },
  palm: { leaf: 'evergreen', needles: false, crownR: 3.6, height: 12 },
  saguaro: { leaf: 'evergreen', needles: false, crownR: 1.2, height: 7 },
  eucalyptus: { leaf: 'evergreen', needles: false, crownR: 3.2, height: 12 },
  birch: { leaf: 'deciduous', needles: false, crownR: 2.2, height: 10 },
  tamarisk: { leaf: 'evergreen', needles: true, crownR: 2.2, height: 4 },
  shrub: { leaf: 'evergreen', needles: false, crownR: 0.9, height: 0.9 },
  tropical: { leaf: 'evergreen', needles: false, crownR: 5, height: 16 },
}

/**
 * The tree regions: Europe's house zones grouped by what grows there (the brief), and beyond
 * Europe's tuned zones the biome and region (real-world plan B2: at most 4 kits each)
 */
export type TreeRegion =
  | 'canaries' | 'alps' | 'med' | 'spain' | 'jura' | 'lombardy' | 'atlantic' | 'flanders' | 'generic'
  | 'desert-sahara' | 'desert-kalahari' | 'desert-australia' | 'desert-americas' | 'desert-thar' | 'desert-cold'
  | 'steppe-africa' | 'steppe-americas' | 'steppe-asia'
  | 'savanna-africa' | 'savanna-baobab' | 'savanna-australia' | 'savanna-tropics'
  | 'rainforest' | 'monsoon' | 'med-world' | 'boreal' | 'tundra' | 'bare' | 'prairie'

const AFRICA = new Set(['sahel', 'west-central-africa', 'east-africa', 'southern-africa'])
const AMERICAS = new Set(['na-north', 'na-east', 'na-plains', 'na-west', 'na-southwest', 'mexico-central-america', 'amazonia', 'brazil-east', 'pampas-patagonia'])

/**
 * The tree region for a 2 km cell: Europe's tuned house zones as before, else the biome and
 * region (`lat` for the baobab line: north of 24.5° S in southern Africa, below 1,500 m in east
 * Africa, Madagascar). Without a biome (no data yet), today's generic mix
 */
export function treeRegionOf(zone: HouseZone, info: Pick<BiomeInfo, 'biome' | 'region' | 'country'> | null, lat: number, altM = 0): TreeRegion {
  if (zone !== 'generic' || !info) return treeRegion(zone)
  const r = info.region
  switch (info.biome) {
    case 'hot-desert':
      if (r === 'andes') return 'bare'
      if (r === 'southern-africa') return 'desert-kalahari'
      if (r === 'australia') return 'desert-australia'
      if (r === 'south-asia') return 'desert-thar'
      if (AMERICAS.has(r)) return 'desert-americas'
      return 'desert-sahara'
    case 'cold-desert':
      return r === 'andes' ? 'bare' : 'desert-cold'
    case 'steppe':
      if (r === 'na-plains') return 'prairie'
      if (AFRICA.has(r) || r === 'maghreb' || r === 'sahara') return 'steppe-africa'
      if (r === 'australia') return 'desert-australia'
      if (r === 'south-asia') return 'desert-thar'
      if (AMERICAS.has(r)) return 'steppe-americas'
      return 'steppe-asia'
    case 'savanna': {
      if (r === 'australia') return 'savanna-australia'
      if (AFRICA.has(r)) {
        const baobab = info.country === 'MG' || (r === 'southern-africa' && lat > -24.5) || (r === 'east-africa' && altM < 1500)
        return baobab ? 'savanna-baobab' : 'savanna-africa'
      }
      return 'savanna-tropics'
    }
    case 'rainforest':
      return 'rainforest'
    case 'monsoon':
      return 'monsoon'
    case 'mediterranean':
      return r === 'europe-west' || r === 'mediterranean-east' || r === 'maghreb' ? 'med' : 'med-world'
    case 'boreal':
      return 'boreal'
    case 'tundra':
      return 'tundra'
    case 'ice':
      return 'bare'
    default:
      // The Great Plains: open prairie, trees only along the creeks (riparianOnly)
      if (r === 'na-plains' && (info.biome === 'continental' || info.biome === 'subtropical')) return 'prairie'
      return r === 'australia' || r === 'new-zealand' ? 'savanna-australia' : 'generic'
  }
}

/** Trees stand only along creeks and draws here (the open prairie between) */
export function riparianOnly(region: TreeRegion): boolean {
  return region === 'prairie'
}

export function treeRegion(zone: HouseZone): TreeRegion {
  switch (zone) {
    case 'alpine-chalet':
    case 'alpine-valley':
    case 'pyrenees':
      return 'alps'
    case 'provence':
      return 'med'
    case 'spain-med':
    case 'castile':
      return 'spain'
    case 'franche-comte':
    case 'alsace-germany':
      return 'jura'
    case 'lombardy':
      return 'lombardy'
    case 'brittany':
    case 'normandy':
    case 'basque':
      return 'atlantic'
    case 'flanders':
      return 'flanders'
    default:
      return 'generic'
  }
}

export type LeafType = 'needleleaved' | 'broadleaved' | 'mixed'

type Mix = Array<{ species: Species; weight: number }>
const mix = (o: Partial<Record<Species, number>>): Mix => Object.entries(o).map(([species, weight]) => ({ species: species as Species, weight: weight as number }))

/** Montane woods above the lowland mix (the Alps-like band most regions share from ~1000 m) */
const MONTANE = mix({ spruce: 0.45, fir: 0.3, beech: 0.25 })
const SUBALPINE = mix({ spruce: 0.4, larch: 0.45, pine: 0.15 })

/** The woods (OSM forest/wood): region and altitude band */
export function forestMix(region: TreeRegion, altM: number): Mix {
  switch (region) {
    case 'canaries':
      if (altM > 2070) return mix({ shrub: 1 })
      return altM >= 650 ? mix({ 'canary-pine': 1 }) : mix({ palm: .4, 'holm-oak': .6 })
    case 'alps':
      // Beech stops at about 1,000 m; larch takes over toward the tree line
      if (altM < 1000) return mix({ beech: 0.5, spruce: 0.3, fir: 0.2 })
      if (altM < 1600) return mix({ spruce: 0.55, fir: 0.3, larch: 0.15 })
      return SUBALPINE
    case 'med':
      if (altM >= 1000) return mix({ beech: 0.3, fir: 0.25, pine: 0.45 })
      if (altM >= 600) return mix({ 'holm-oak': 0.35, pine: 0.45, 'stone-pine': 0.2 })
      return mix({ 'stone-pine': 0.3, 'holm-oak': 0.35, pine: 0.15, garrigue: 0.2 })
    case 'spain':
      if (altM >= 1200) return mix({ pine: 0.6, 'holm-oak': 0.25, 'stone-pine': 0.15 })
      return mix({ 'cork-oak': 0.35, 'holm-oak': 0.4, 'stone-pine': 0.25 })
    case 'jura':
      if (altM < 500) return mix({ beech: 0.55, oak: 0.2, spruce: 0.25 })
      if (altM < 1300) return mix({ spruce: 0.5, beech: 0.35, fir: 0.15 })
      return mix({ spruce: 0.8, fir: 0.2 })
    case 'lombardy':
      if (altM >= 1000) return altM >= 1600 ? SUBALPINE : MONTANE
      return mix({ chestnut: 0.55, oak: 0.25, beech: 0.2 })
    case 'atlantic':
      if (altM >= 1000) return MONTANE
      return mix({ oak: 0.45, chestnut: 0.3, beech: 0.15, pine: 0.1 })
    case 'flanders':
      return mix({ oak: 0.35, beech: 0.35, poplar: 0.15, pine: 0.15 })
    // A wood in a desert is an oasis or a plantation
    case 'desert-sahara': return mix({ 'date-palm': 0.75, tamarisk: 0.25 })
    case 'desert-kalahari': return mix({ acacia: 0.8, shrub: 0.2 })
    case 'desert-australia': return mix({ eucalyptus: 0.6, acacia: 0.4 })
    case 'desert-americas': return mix({ acacia: 0.5, saguaro: 0.3, shrub: 0.2 })
    case 'desert-thar': return mix({ acacia: 0.7, 'date-palm': 0.3 })
    case 'desert-cold': return mix({ pine: 0.6, poplar: 0.4 })
    case 'steppe-africa': return mix({ acacia: 0.8, shrub: 0.2 })
    case 'steppe-americas': return mix({ poplar: 0.4, acacia: 0.3, pine: 0.3 })
    case 'steppe-asia': return mix({ pine: 0.6, poplar: 0.4 })
    case 'savanna-africa': return mix({ acacia: 0.7, tropical: 0.3 })
    case 'savanna-baobab': return mix({ acacia: 0.6, tropical: 0.25, baobab: 0.15 })
    case 'savanna-australia': return mix({ eucalyptus: 0.8, palm: 0.2 })
    case 'savanna-tropics': return mix({ tropical: 0.6, palm: 0.4 })
    case 'rainforest': return mix({ tropical: 0.8, palm: 0.2 })
    case 'monsoon': return mix({ tropical: 0.6, palm: 0.4 })
    case 'med-world': return mix({ eucalyptus: 0.4, 'holm-oak': 0.3, olive: 0.15, cypress: 0.15 })
    case 'boreal': return altM >= 600 ? mix({ spruce: 0.6, birch: 0.4 }) : mix({ spruce: 0.5, birch: 0.3, pine: 0.2 })
    case 'tundra': return mix({ shrub: 0.7, birch: 0.3 })
    case 'bare': return mix({ shrub: 1 })
    // Cottonwood (the poplar kit), bur oak, willow along the creeks
    case 'prairie': return mix({ poplar: 0.45, oak: 0.35, willow: 0.2 })
    default:
      if (altM >= 1600) return SUBALPINE
      if (altM >= 1000) return MONTANE
      return mix({ oak: 0.35, beech: 0.35, pine: 0.3 })
  }
}

/** Single trees along the verges, outside the woods */
export function roadsideMix(region: TreeRegion, altM: number): Mix {
  switch (region) {
    case 'canaries':
      if (altM > 2070) return mix({ shrub: 1 })
      return altM >= 650 ? mix({ 'canary-pine': 1 }) : mix({ palm: .4, 'holm-oak': .6 })
    case 'alps':
      if (altM < 1000) return mix({ beech: 0.6, oak: 0.2, spruce: 0.2 })
      return mix({ spruce: 0.5, larch: 0.35, fir: 0.15 })
    case 'med':
      return mix({ cypress: 0.3, olive: 0.35, 'stone-pine': 0.2, 'holm-oak': 0.15 })
    case 'spain':
      if (altM < 300) return mix({ 'stone-pine': 0.28, cypress: 0.24, olive: 0.22, 'holm-oak': 0.16, palm: 0.1 })
      return mix({ 'holm-oak': 0.4, 'stone-pine': 0.3, olive: 0.3 })
    case 'jura':
      return mix({ beech: 0.6, spruce: 0.2, oak: 0.2 })
    case 'lombardy':
      return mix({ chestnut: 0.5, poplar: 0.3, oak: 0.2 })
    case 'atlantic':
      return mix({ oak: 0.6, chestnut: 0.4 })
    case 'flanders':
      return mix({ willow: 0.4, poplar: 0.3, oak: 0.3 })
    default: {
      const open = OPEN[region]
      if (open) return open
      if (altM >= 1000) return mix({ spruce: 0.5, beech: 0.3, larch: 0.2 })
      return mix({ oak: 0.4, beech: 0.4, pine: 0.2 })
    }
  }
}

/** Single trees on open ground and verges beyond Europe's zones (sparse where the biome says, biome-look.ts treeShare) */
const OPEN: Partial<Record<TreeRegion, Mix>> = {
  'desert-sahara': mix({ shrub: 0.75, acacia: 0.25 }),
  'desert-kalahari': mix({ acacia: 0.7, shrub: 0.3 }),
  'desert-australia': mix({ shrub: 0.5, acacia: 0.3, eucalyptus: 0.2 }),
  'desert-americas': mix({ saguaro: 0.4, shrub: 0.4, acacia: 0.2 }),
  'desert-thar': mix({ acacia: 0.6, shrub: 0.4 }),
  'desert-cold': mix({ shrub: 0.7, pine: 0.3 }),
  'steppe-africa': mix({ acacia: 0.6, shrub: 0.4 }),
  'steppe-americas': mix({ acacia: 0.4, poplar: 0.3, shrub: 0.3 }),
  'steppe-asia': mix({ shrub: 0.6, poplar: 0.4 }),
  'savanna-africa': mix({ acacia: 0.85, tropical: 0.15 }),
  // One baobab in forty
  'savanna-baobab': mix({ acacia: 0.8, tropical: 0.175, baobab: 0.025 }),
  'savanna-australia': mix({ eucalyptus: 0.7, acacia: 0.3 }),
  'savanna-tropics': mix({ tropical: 0.6, palm: 0.4 }),
  rainforest: mix({ palm: 0.5, tropical: 0.5 }),
  monsoon: mix({ palm: 0.5, tropical: 0.5 }),
  'med-world': mix({ eucalyptus: 0.4, olive: 0.3, cypress: 0.3 }),
  boreal: mix({ birch: 0.6, spruce: 0.4 }),
  tundra: mix({ shrub: 1 }),
  bare: mix({ shrub: 1 }),
  prairie: mix({ poplar: 0.45, oak: 0.35, willow: 0.2 }),
}

/** Open ground in the south (grass, scrub): low garrigue, olive-like round shrubs, a few holm oaks */
export function scrubMix(region: TreeRegion): Mix | null {
  if (region === 'canaries') return mix({ shrub: 1 })
  if (region === 'med') return mix({ garrigue: 0.42, olive: 0.22, 'stone-pine': 0.16, 'holm-oak': 0.12, cypress: 0.08 })
  if (region === 'spain') return mix({ garrigue: 0.32, 'holm-oak': 0.24, 'stone-pine': 0.2, olive: 0.14, cypress: 0.1 })
  // Beyond Europe: the open-ground mix (savanna and steppe trees stand scattered over the grass)
  return OPEN[region] ?? null
}

/** Keep only needles or only leaves for a wood that says which (falls back to the region's mix) */
export function withLeafType(m: Mix, leafType: LeafType | undefined): Mix {
  if (!leafType || leafType === 'mixed') return m
  const needles = leafType === 'needleleaved'
  const kept = m.filter((x) => SPECIES[x.species].needles === needles)
  if (kept.length) return kept
  return mix(needles ? { pine: 1 } : { oak: 1 })
}

export type TreeSetting = 'forest' | 'roadside' | 'scrub'

/** The species for one tree: region, altitude, where it stands, leaf_type, and a 0..1 number */
export function pickSpecies(region: TreeRegion, altM: number, r: number, setting: TreeSetting = 'forest', leafType?: LeafType): Species {
  const base = setting === 'roadside' ? roadsideMix(region, altM) : setting === 'scrub' ? (scrubMix(region) ?? forestMix(region, altM)) : forestMix(region, altM)
  return pickWeighted(withLeafType(base, leafType), r).species
}

/** Tree rows along the road (Lombardy and Flanders poplars, Flemish pollarded willows), or none */
export function treeRows(region: TreeRegion): Array<{ species: Species; spacingM: number }> {
  if (region === 'lombardy') return [{ species: 'poplar', spacingM: 9 }]
  if (region === 'flanders') return [{ species: 'poplar', spacingM: 9 }, { species: 'willow', spacingM: 8 }]
  return []
}

/** Hedgerow bocage along the field edges (Brittany, Normandy, the Basque coast) */
export function hasBocage(region: TreeRegion): boolean {
  return region === 'atlantic'
}

/** Stand-scale height variation. Tall interiors break into saplings at
 * the edge of a clearing. Only shrink, preserving every clearance test. */
export function canopyScale(x: number, z: number) {
  const edge = Math.sin(.035 * x + .057 * z) + .66 * Math.cos(.083 * x - .034 * z)
    + .41 * Math.sin(.147 * z + .119 * x)
  return 1 - .45 * Math.min(1, Math.max(0, (.26 - edge) * .83))
}

/** The limestone cap of Ventoux is exposed well below the generic Alpine
 * tree line. Vary its lower margin to keep the transition irregular. */
export function bareVentoux(lng: number, lat: number, altitude: number) {
  return lng > 5.235 && lng < 5.32 && lat > 44.15 && lat < 44.19 &&
    altitude > 1650 + 26 * Math.sin(lng * 712) + 18 * Math.sin(lat * 1390)
}
