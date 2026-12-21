// The season the world is painted in, and one table that crosses it with the climate zone:
// grass and meadow colour, tree canopy, field crops, vines and orchards, verge flowers
// (density and species) and the snow line. Pure data (hex strings), so the scene can recolour
// live (instance colours, colour attributes, uniforms) when the rider picks another season.
//
// The season comes from the ride date (Auto, northern hemisphere: Dec-Feb winter, Mar-May
// spring, Jun-Aug summer, Sep-Nov autumn) or the rider's pick. seasonFor / resolveLocalSeason
// (end of file) are the hemisphere- and tropics-aware versions.

import type { HouseZone } from './zones'
import { SPECIES, type Species } from './trees'

export type Season = 'spring' | 'summer' | 'autumn' | 'winter'
export const SEASONS_ALL: Season[] = ['spring', 'summer', 'autumn', 'winter']

/** The rider's choice: a season, or Auto (from the ride date) */
export type SeasonPick = Season | 'auto'
export const SEASON_PICKS: SeasonPick[] = ['auto', ...SEASONS_ALL]

export function seasonOf(date: Date): Season {
  const m = date.getMonth()
  if (m === 11 || m <= 1) return 'winter'
  if (m <= 4) return 'spring'
  if (m <= 7) return 'summer'
  return 'autumn'
}

/** The season shown: the pick, or the ride date's season (today when no date is set) */
export function resolveSeason(pick: SeasonPick | null | undefined, rideDate: Date | null | undefined, now: Date = new Date()): Season {
  if (pick && pick !== 'auto') return pick
  return seasonOf(rideDate && !Number.isNaN(rideDate.getTime()) ? rideDate : now)
}

/**
 * Climate zone for the season table: the Alps keep snow longer, the Mediterranean stays
 * green in winter (and dries in summer), everything else is temperate
 */
export type SeasonZone = 'alps' | 'med' | 'temperate'
export const SEASON_ZONES: SeasonZone[] = ['alps', 'med', 'temperate']

export function seasonZone(zone: HouseZone): SeasonZone {
  if (zone === 'alpine-chalet' || zone === 'alpine-valley') return 'alps'
  if (zone === 'provence' || zone === 'spain-med') return 'med'
  return 'temperate'
}

export type Crop = 'wheat' | 'maize' | 'ploughed' | 'sunflower' | 'pasture' | 'lavender'
export const CROPS: Crop[] = ['wheat', 'maize', 'ploughed', 'sunflower', 'pasture', 'lavender']

export interface SeasonLook {
  /** Grass by altitude (low under 800 m, high from 2000 m) and the forest floor */
  grass: { low: string; high: string; floor: string }
  /** Farmland under the crop strips (terrain colour), 4 tones */
  fieldsGround: [string, string, string, string]
  /** Meadow tufts on the verges */
  tufts: string[]
  canopy: {
    broad: string[]
    conifer: string[]
    larch: string
    /** Lowland broadleaf in blossom (share of trees) and its colours */
    blossomShare: number
    blossom: string[]
    /** Broadleaf without leaves (share of trees): thin grey-brown crowns */
    bareShare: number
    bare: string[]
  }
  /** Each crop: two tones, alternating strip by strip */
  crops: Record<Crop, [string, string]>
  vines: string[]
  orchard: string[]
  /** Verge flowers: share of the full per-km density shown, and the species colours (repeats weight them) */
  flowers: { density: number; species: string[] }
  /** Snow on ground, roofs and conifers above this altitude, metres */
  snowLineM: number
  /** Share of the meadow tufts shown (biome-look.ts: sparse shrubs in a desert); 1 when unset */
  tuftShare?: number
  /** Share of the trees on open ground (biome-look.ts, interim until B2: sparse in deserts); 1 when unset */
  treeShare?: number
  /** Europe's hand-tuned zone (biome-look.ts); unset = the season table as it is */
  tuned?: boolean
  /** More trees in this cell's chunks (biome-look.ts: the rainforest's dense canopy); 1 when unset */
  treeBoost?: number
  /** Road shoulder and verge colour (biome-look.ts: red laterite in the tropics); the grey kerb when unset */
  verge?: string
}

const Y = '#efc443' // dandelion
const W = '#f4f1ea' // daisy
const B = '#5a86d0' // blue (speedwell, cornflower)
const R = '#d43a2f' // poppy
const L = '#9479c9' // lavender
const PK = '#e48ab0' // campion pink
const AS = '#a28ad0' // aster
const GOLD = '#dcab3e'

type Base = Omit<SeasonLook, 'snowLineM'>

// Natural mid-greens (the reference): lit by a 0.95 sun and a 0.5 sky, these land a little
// brighter on screen, never neon
const BASE: Record<Season, Base> = {
  spring: {
    grass: { low: '#63834e', high: '#859659', floor: '#485f3d' },
    fieldsGround: ['#90ba56', '#7fb04c', '#a3c264', '#9e8260'],
    tufts: ['#85b850', '#96c25b', '#76a846'],
    canopy: {
      broad: ['#60963f', '#6fa447', '#538838'], conifer: ['#295a3d', '#245036', '#316443'], larch: '#79a04c',
      blossomShare: 0.32, blossom: ['#f0a9c4', '#f6edf0', '#e992b6'], bareShare: 0, bare: ['#8b7c6f'],
    },
    crops: {
      wheat: ['#7da34c', '#739847'], maize: ['#8e7457', '#836b50'], ploughed: ['#7f6249', '#735943'],
      sunflower: ['#87a35a', '#7c9852'], pasture: ['#6a9a43', '#62913e'], lavender: ['#7f8c70', '#768366'],
    },
    vines: ['#7ea648', '#88ad4f', '#73993f'],
    orchard: ['#f3ecef', '#efb7cb', '#f6f0f2', '#86ad57'],
    flowers: { density: 1, species: [Y, Y, Y, W, W, W, B, B, PK] },
  },
  summer: {
    grass: { low: '#75874b', high: '#91985d', floor: '#495e37' },
    fieldsGround: ['#dcc26e', '#94b154', '#cbb468', '#b09a64'],
    tufts: ['#95a852', '#a5b55c', '#849a48'],
    canopy: {
      broad: ['#54883a', '#619642', '#4a7c34'], conifer: ['#2e573b', '#294f35', '#355f3e'], larch: '#4c7a42',
      blossomShare: 0.03, blossom: ['#f4efe6'], bareShare: 0, bare: ['#8b7c6f'],
    },
    crops: {
      wheat: ['#dfc162', '#d2b254'], maize: ['#6c903f', '#628638'], ploughed: ['#cdb57e', '#c1a871'],
      sunflower: ['#efc534', '#dfb22c'], pasture: ['#a9aa5e', '#8e9e4e'], lavender: ['#8c6dc2', '#7e61b2'],
    },
    vines: ['#5b8738', '#64903d', '#527d33'],
    orchard: ['#5a8a3a', '#66963f', '#537f35'],
    flowers: { density: 0.72, species: [R, R, R, B, B, B, W, Y] },
  },
  autumn: {
    grass: { low: '#7f8846', high: '#918d55', floor: '#6a6a3a' },
    fieldsGround: ['#8a6748', '#b9a271', '#7d6a45', '#9a8a55'],
    tufts: ['#a39656', '#b2a15e', '#8f884b'],
    canopy: {
      broad: ['#c9772f', '#dba13b', '#ad482c', '#b8903a'], conifer: ['#2f573c', '#2a4f36', '#37603f'], larch: '#daa33a',
      blossomShare: 0, blossom: ['#f4efe6'], bareShare: 0.08, bare: ['#8b7c6f', '#7d6e62'],
    },
    crops: {
      wheat: ['#8a6748', '#7d5d41'], maize: ['#c4a35a', '#b6944f'], ploughed: ['#7a5a40', '#6b4e37'],
      sunflower: ['#5a4a32', '#4f412c'], pasture: ['#8d9850', '#829049'], lavender: ['#8a8c74', '#80826b'],
    },
    vines: ['#b8452f', '#d19a3a', '#a63a2c', GOLD],
    orchard: ['#c9902f', '#b07a2c', '#8f9a3a'],
    flowers: { density: 0.16, species: [AS, AS, Y, W] },
  },
  winter: {
    // Frosty, pale and crisp sage: hoar frost on the grass and verges below the snow line
    grass: { low: '#9bb095', high: '#b0c0ac', floor: '#7f937a' },
    fieldsGround: ['#8f9c78', '#a19784', '#7f6852', '#a9ae98'],
    tufts: ['#c2c8bc', '#b2b9ab'],
    canopy: {
      broad: ['#55703f', '#5d7843'], conifer: ['#2c5139', '#284a34', '#33593c'], larch: '#a48a6a',
      blossomShare: 0, blossom: ['#f4efe6'], bareShare: 1, bare: ['#8b7c6f', '#7d6e62', '#94857a'],
    },
    crops: {
      wheat: ['#8f9c74', '#86936c'], maize: ['#a8957a', '#9d8b70'], ploughed: ['#7f6650', '#735c48'],
      sunflower: ['#8a7a62', '#7d6f59'], pasture: ['#a3aa8f', '#9aa186'], lavender: ['#8a8c7c', '#808272'],
    },
    vines: ['#7a6450', '#6f5a48'],
    orchard: ['#8a7a62', '#7d6f59'],
    flowers: { density: 0, species: [W] },
  },
}

/** Snow line by season and zone, metres: the Alps keep snow longer, the south melts first */
const SNOW_LINE: Record<Season, Record<SeasonZone, number>> = {
  spring: { alps: 1700, temperate: 2100, med: 2500 },
  summer: { alps: 2650, temperate: 2900, med: 3200 },
  autumn: { alps: 2300, temperate: 2600, med: 2900 },
  winter: { alps: 800, temperate: 950, med: 1500 },
}

/** What a zone changes in a season (deep-merged over the season's base) */
type ZonePatch = {
  grass?: Partial<Base['grass']>
  tufts?: string[]
  canopy?: Partial<Base['canopy']>
  flowers?: Partial<Base['flowers']>
  fieldsGround?: Base['fieldsGround']
}

const ZONE: Partial<Record<SeasonZone, Partial<Record<Season, ZonePatch>>>> = {
  med: {
    // Sun-warmed coastal olive-sage scrub in spring, golden dry grass in summer
    spring: { grass: { low: '#79994a', high: '#8da356', floor: '#527338' }, tufts: ['#8fa452', '#a4ac5c', '#748d46'] },
    // Dry summer grass, lavender on the verges
    summer: { grass: { low: '#90a653', high: '#9eb05e' }, tufts: ['#a39c58', '#b0a462', '#8f8f4e'], flowers: { species: [L, L, L, R, R, B, Y, W] } },
    autumn: { grass: { low: '#748646', high: '#868c52' } },
    // Green winter grass, a few early flowers (holm oaks, stone pines and olives are evergreen species)
    winter: { grass: { low: '#79a84f', high: '#8db45c', floor: '#54853e' }, tufts: ['#7a9448', '#86a050'], fieldsGround: ['#7c9a4e', '#8a9558', '#7f6852', '#93a05e'] },
  },
  alps: {
    // Late spring up high: gentians and fewer blossoms
    spring: { canopy: { blossomShare: 0.2 }, flowers: { species: [Y, Y, W, W, B, B, B, PK] } },
    // Larches go gold in autumn
    autumn: { canopy: { larch: '#e0a234', broad: ['#d08a33', '#dba13b', '#b8562e', '#c9772f'] } },
  },
}

/** The season table: one season crossed with one climate zone */
export function seasonLook(season: Season, zone: SeasonZone): SeasonLook {
  const b = BASE[season]
  const p = ZONE[zone]?.[season] ?? {}
  return {
    grass: { ...b.grass, ...p.grass },
    fieldsGround: p.fieldsGround ?? b.fieldsGround,
    tufts: p.tufts ?? b.tufts,
    canopy: { ...b.canopy, ...p.canopy },
    crops: b.crops,
    vines: b.vines,
    orchard: b.orchard,
    flowers: { ...b.flowers, ...p.flowers },
    snowLineM: SNOW_LINE[season][zone],
  }
}

/** A stable pick from a list by a 0..1 number */
export function pickOf<T>(list: readonly T[], k: number): T {
  return list[Math.min(list.length - 1, Math.max(0, Math.floor(k * list.length)))]
}

/**
 * Each species' own colours by season, over the zone's canopy: what is not listed takes the
 * season's broadleaf (deciduous) or conifer (evergreen needles) colours. Evergreen broadleaf
 * and the southern trees keep one palette all year
 */
const EVERGREEN: Partial<Record<Species, string[]>> = {
  'canary-pine': ['#456145', '#475a3d', '#486949', '#617341'],
  'stone-pine': ['#46663a', '#4d6e3f', '#3f5e36'],
  cypress: ['#2d4a2f', '#33512f', '#284329'],
  'holm-oak': ['#4a6034', '#506738', '#43592f'],
  'cork-oak': ['#55683a', '#5b6f3e', '#4d6034'],
  olive: ['#7f8f5a', '#8a9862', '#748554'],
  garrigue: ['#7d8650', '#6f7c48', '#8a8d58'],
  // Beyond Europe (real-world plan B2)
  acacia: ['#7a8a3e', '#6f8038', '#86924a'],
  'date-palm': ['#6f8a3a', '#7a9442', '#627e34'],
  palm: ['#4f8a34', '#5a9438', '#467d2f'],
  saguaro: ['#5e7f48', '#668650'],
  eucalyptus: ['#7f9070', '#8a9a78', '#738564'],
  tamarisk: ['#8a9a7a', '#94a284'],
  shrub: ['#8d8656', '#7f7c4e', '#969060'],
  tropical: ['#2f5a2a', '#3e6d31', '#4f7d36'],
}

const SPECIES_SEASON: Record<Season, Partial<Record<Species, string[]>>> = {
  spring: {
    beech: ['#79a447', '#86ad4e', '#6e9a42'],
    poplar: ['#86a94f', '#7aa046'],
    willow: ['#9cb55a', '#a8bd62'],
    pine: ['#3d6340', '#456b45'],
    hedge: ['#6a9a40', '#77a446', '#5f8f3b'],
  },
  summer: {
    birch: ['#6a9a3e', '#78a446'],
    baobab: ['#6f8f3c', '#7a9842'],
    beech: ['#4f8236', '#5a8c3b'],
    chestnut: ['#4a7a30', '#53843a'],
    poplar: ['#5b8a3c', '#64923f'],
    willow: ['#86a05a', '#90a862'],
    pine: ['#3a5f3e', '#42683f'],
    hedge: ['#4d7c34', '#58863a', '#45722f'],
  },
  autumn: {
    // Beech copper, oak tan, chestnut and poplar yellow, willow late and yellow-green
    beech: ['#d27a2e', '#c4682a', '#de9640'],
    oak: ['#a8782f', '#b98a3a', '#8f6a2c', '#7f7a35'],
    chestnut: ['#c9952f', '#b98330', '#d6a63c'],
    poplar: ['#e3c13f', '#d9b23a', '#ecd056'],
    willow: ['#bfae4a', '#a9a44a'],
    pine: ['#3c5f3e', '#43663f'],
    hedge: ['#a2622c', '#b9853a', '#8c6a35', '#9a3f2a'],
    // Boreal birch goes yellow (ruska); baobab bronze before it drops its leaves
    birch: ['#e0b83a', '#d9a832', '#e8c650'],
    baobab: ['#a8763a', '#9a8a3a'],
  },
  winter: {
    pine: ['#365a3a', '#3e613d'],
    hedge: ['#6f6248', '#7a6a4e', '#5d5a40', '#4f5f3a'],
  },
}

export interface TreeLook {
  /** Crown colours (bare crowns use `bare`) */
  colours: string[]
  /** Share of this species' trees standing leafless, and their twig colours */
  bareShare: number
  bare: string[]
  /** Share in blossom (lowland broadleaf in spring) */
  blossomShare: number
  blossom: string[]
}

/** One species in one season and climate zone */
export function treeLook(look: SeasonLook, season: Season, sp: Species): TreeLook {
  const c = look.canopy
  const ev = EVERGREEN[sp]
  if (ev) return { colours: ev, bareShare: 0, bare: c.bare, blossomShare: 0, blossom: c.blossom }
  // Larches: golden in autumn with some already bare (late autumn, golden-brown), all bare in winter
  if (sp === 'larch') return { colours: [c.larch], bareShare: season === 'winter' ? 1 : season === 'autumn' ? 0.3 : 0, bare: season === 'autumn' ? ['#9a7a52', '#8c6e4a'] : c.bare, blossomShare: 0, blossom: c.blossom }
  const info = SPECIES[sp]
  const own = SPECIES_SEASON[season][sp]
  if (info.leaf === 'evergreen') return { colours: own ?? c.conifer, bareShare: 0, bare: c.bare, blossomShare: 0, blossom: c.blossom }
  // Spring blossom on the broadleaf (oak, chestnut, beech), never on poplar rows or hedges
  const blooms = season === 'spring' && (sp === 'oak' || sp === 'chestnut' || sp === 'beech')
  return { colours: own ?? c.broad, bareShare: c.bareShare, bare: c.bare, blossomShare: blooms ? c.blossomShare : 0, blossom: c.blossom }
}

// ---------------------------------------------------------------------------------------------
// The local season (real-world plan 1.2): the picker names the season where the ride is
// ('summer' is January in Cape Town), each pick reads a representative local month (spring =
// April, summer = July, autumn = October, winter = January, six months on in the south), Auto
// reads the ride's own month, and the tropics have a wet and a dry season instead of a winter.

/** Wet or dry season, in the tropics only */
export type TropicalPhase = 'wet' | 'dry'

export interface LocalSeason {
  /** The season to paint, local (July is winter in the southern hemisphere) */
  season: Season
  /** Calendar month to read the climate arrays at (BiomeInfo wetness, snowCover...), 0 = January */
  month: number
  hemisphere: 'N' | 'S'
  tropical: boolean
  /** In the tropics: wet or dry (always wet in the rainforest); null elsewhere */
  phase: TropicalPhase | null
}

/** What seasonFor reads of the place (a BiomeInfo fits) */
export interface SeasonPlace {
  tropical?: boolean
  koppen?: string | null
  /** Monthly wetness 0..1 (index 0 = January): decides wet or dry in the tropics */
  wetness?: readonly number[]
}

const FLIP: Record<Season, Season> = { spring: 'autumn', summer: 'winter', autumn: 'spring', winter: 'summer' }
const PICK_MONTH: Record<Season, number> = { spring: 3, summer: 6, autumn: 9, winter: 0 }

/** A northern-hemisphere (calendar) season seen from a latitude */
export function localSeasonOf(date: Date, lat: number): Season {
  const s = seasonOf(date)
  return lat < 0 ? FLIP[s] : s
}

/** The calendar month a picked (local) season reads at a latitude */
export function monthForPick(season: Season, lat: number): number {
  return (PICK_MONTH[season] + (lat < 0 ? 6 : 0)) % 12
}

/**
 * Wet or dry in the tropics: from the month's wetness when known (P/PET at least 0.5 is
 * wet), else the rains follow the sun (May-October north of the equator, November-April
 * south). The rainforest (Af) is wet all year
 */
function phaseOf(month: number, lat: number, place: SeasonPlace): TropicalPhase {
  if (place.koppen === 'Af') return 'wet'
  if (place.wetness && place.wetness.length === 12) return place.wetness[month] >= 0.5 ? 'wet' : 'dry'
  const northWet = month >= 4 && month <= 9
  return (lat >= 0 ? northWet : !northWet) ? 'wet' : 'dry'
}

/**
 * The local season for a ride date or a picked (already local) season at a latitude.
 * `place` (the BiomeInfo there) sets the tropics; without it, within 15° of the equator
 */
export function seasonFor(when: Date | Season, lat: number, place: SeasonPlace = {}): LocalSeason {
  const hemisphere = lat < 0 ? 'S' : 'N'
  const date = when instanceof Date ? (Number.isNaN(when.getTime()) ? new Date() : when) : null
  const season: Season = date ? localSeasonOf(date, lat) : (when as Season)
  const month = date ? date.getMonth() : monthForPick(season, lat)
  const tropical = place.tropical ?? Math.abs(lat) < 15
  return { season, month, hemisphere, tropical, phase: tropical ? phaseOf(month, lat, place) : null }
}

/** resolveSeason, local: the pick (already local), or the ride date (today when unset) at this latitude */
export function resolveLocalSeason(pick: SeasonPick | null | undefined, rideDate: Date | null | undefined, lat: number, place: SeasonPlace = {}, now: Date = new Date()): LocalSeason {
  if (pick && pick !== 'auto') return seasonFor(pick, lat, place)
  return seasonFor(rideDate && !Number.isNaN(rideDate.getTime()) ? rideDate : now, lat, place)
}
