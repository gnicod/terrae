// Ground palettes per biome (real-world plan 1.4, phase B1: "the Sahara is sand, not grass").
// The season table (season.ts) stays the reference where we tuned it by hand: Europe's house
// zones (the Alps, Brittany, Provence) keep their look. Everywhere else the biome at the 2 km
// cell decides the ground, the meadow tufts, the verge flowers, the bare slopes and the snow:
//   colour = mix(wet look, dry look, k), k = 1 - climateGreen (the cell's dryness and the
//   month's wetness), with thermal seasons first where they are real (continental, boreal,
//   tundra, subtropical) and the tropics on their wet and dry months only
//   snow only where the climatology lays it that month (BiomeInfo.snowLineM)
//   deserts: erg sand and reg gravel mottled over ~300 m, no grass, shrub clumps for tufts, no
//   flowers (Namaqualand in a wet August-September excepted), bare rock early on slopes
//   fields in a dry biome are irrigated green (pivots, oases, the Orange river strip)
// Pure data (hex strings) like season.ts, so a season change only recolours.

import type { BiomeInfo, Region } from './biome'
import { climateGreen } from './biome'
import type { Season, SeasonLook } from './season'

/** What the terrain colour reads beyond the season table: bare slopes, the mottle, dry beds */
export interface GroundExtras {
  /** Scree and rock tints, and the slope (normal y) where each starts and is full */
  scree: string
  rock: string
  screeNy: [number, number]
  rockNy: [number, number]
  /** A second ground tone mottled over ~300 m (erg and reg, lichen carpets), and how much */
  mottle: string
  mottleAmt: number
  /** Water that is no lake or sea: a river's gravel bed, a desert's dry wadi bed */
  bed: string
}

/** A season look that knows its biome (the extras), plus how dense the meadow tufts are */
export interface BiomeLook extends SeasonLook {
  ground: GroundExtras
  /** Share of the meadow tufts shown, 0..1 */
  tuftShare: number
  /** Rivers and ponds tagged intermittent are dry beds this month */
  dryBeds: boolean
  /** Europe's hand-tuned zone: the season table as it is, today's terrain colour */
  tuned: boolean
  /** A hot or cold desert (WorldCover's cropland and grass there are mostly sparse cover, not fields) */
  desert?: boolean
}

const cos = (deg: number) => Math.cos((deg * Math.PI) / 180)
/** A slope band (degrees) as normal-y thresholds for smoothstep(start, full, ny) */
const band = (fromDeg: number, toDeg: number): [number, number] => [cos(fromDeg), cos(toDeg)]

/** Today's bare slopes (world-chunk SCREE / ROCK at 21-30° and 32-42°): Europe and the default */
export const DEFAULT_GROUND: GroundExtras = {
  scree: '#bdae97', rock: '#8c8797', screeNy: [0.93, 0.86], rockNy: [0.85, 0.74], mottle: '#000000', mottleAmt: 0, bed: '#b4ad98',
}

function hex(n: number): string {
  return '#' + Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0')
}

/** Mix two hex colours (sRGB, as the tables are written) */
export function mixHex(a: string, b: string, t: number): string {
  const p = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16)
  const k = Math.max(0, Math.min(1, t))
  return hex(p(a, 0) + (p(b, 0) - p(a, 0)) * k) + hex(p(a, 1) + (p(b, 1) - p(a, 1)) * k).slice(1) + hex(p(a, 2) + (p(b, 2) - p(a, 2)) * k).slice(1)
}

const shade = (h: string, f: number) => mixHex(h, f < 1 ? '#000000' : '#ffffff', Math.abs(1 - f))

/** Hot desert sand, reg gravel and rock by region (plan 1.4, hot desert table) */
const HOT_DESERT: Partial<Record<Region, { sand: string; reg: string; rock: string }>> & { default: { sand: string; reg: string; rock: string } } = {
  default: { sand: '#dfb67c', reg: '#b99470', rock: '#9c7a5e' },
  sahara: { sand: '#dfb67c', reg: '#b99470', rock: '#5f5852' },
  maghreb: { sand: '#dfb67c', reg: '#b99470', rock: '#c9a46e' },
  'arabia-persia': { sand: '#dfb67c', reg: '#b99470', rock: '#a5583a' },
  'southern-africa': { sand: '#c97a4a', reg: '#a8704e', rock: '#7a5a48' },
  australia: { sand: '#ae5735', reg: '#ac7441', rock: '#994b35' },
  'south-asia': { sand: '#d6b88a', reg: '#b49a76', rock: '#c9a46e' },
  'na-southwest': { sand: '#c4a07a', reg: '#a68b6c', rock: '#a5583a' },
  'mexico-central-america': { sand: '#c4a07a', reg: '#a68b6c', rock: '#a5583a' },
  andes: { sand: '#b8a089', reg: '#a39478', rock: '#8a7f72' },
}

const SHRUB = '#8d8656'
const IRRIGATED: [string, string, string, string] = ['#6f9a48', '#7aa34c', '#668f42', '#8a7154']

/** Verge flowers, by colour */
const F = { orange: '#e8902e', white: '#f2ede2', yellow: '#e2c04a', poppy: '#d43a2f', heliconia: '#e0663a', fireweed: '#b57fae', cotton: '#f2efe6', composite: '#efc443', azalea: '#c79ac0' }

/**
 * The look for a 2 km cell: `base` is today's table for the season (and the zone), `info` the
 * biome there, `month` the calendar month the season reads (season.ts monthForPick / the ride
 * date), `tuned` true where Europe's hand-tuned zones apply (the look stays `base`)
 */
export function biomeLook(base: SeasonLook, info: BiomeInfo, season: Season, month: number, tuned: boolean): BiomeLook {
  const plain: BiomeLook = { ...base, ground: DEFAULT_GROUND, tuftShare: 1, dryBeds: false, tuned }
  if (tuned) return plain
  const green = climateGreen(info, month)
  const k = 1 - green
  const wet = info.wetness[month] ?? 1 - info.dryness
  const dryBeds = info.dryness > 0.4 && wet < 0.3
  // Monsoon-driven ground (hot steppe, savanna, monsoon) follows the month far more than the
  // year: Udaipur is green in July and straw in January although its year is dry
  const kMonsoon = Math.min(1, Math.max(0, 0.25 * info.dryness + 0.75 * (1 - wet)))
  // Snow only where the climatology lays it that month (the cell's snow line)
  const snowLineM = Number.isFinite(info.snowLineM[month]) ? info.snowLineM[month] : 9000
  const look = (grass: SeasonLook['grass'], o: Partial<BiomeLook> = {}): BiomeLook => ({
    ...base,
    grass,
    snowLineM,
    dryBeds,
    tuftShare: 1,
    ground: DEFAULT_GROUND,
    tuned: false,
    ...o,
  })
  const flowers = (density: number, species: string[]) => ({ density, species })
  switch (info.biome) {
    case 'hot-desert': {
      const t = HOT_DESERT[info.region] ?? HOT_DESERT.default
      // Namaqualand: a wet August-September carpets the flats in orange and white
      const namaqua = info.region === 'southern-africa' && (month === 7 || month === 8) && wet >= 0.25
      // Australia's red centre greens its spinifex in a wet month
      const reg = info.region === 'australia' && wet >= 0.3 ? '#a3a85a' : t.reg
      return look({ low: t.sand, high: reg, floor: shade(t.sand, 0.85) }, {
        desert: true,
        tufts: [SHRUB, shade(SHRUB, 0.9)],
        tuftShare: 0.03,
        // Sparse shrubs and acacias (B2 kits); the Atacama has none
        treeShare: info.region === 'andes' ? 0 : 0.25,
        flowers: namaqua ? flowers(0.6, [F.orange, F.orange, F.white]) : flowers(0, base.flowers.species),
        fieldsGround: IRRIGATED,
        ground: { scree: t.reg, rock: t.rock, screeNy: band(8, 14), rockNy: band(20, 30), mottle: reg, mottleAmt: 0.5, bed: '#d2bf9a' },
      })
    }
    case 'cold-desert': {
      const dry = season === 'winter' ? '#cfc6b0' : '#c2b08e'
      const g = season === 'spring' ? mixHex('#b2ab84', dry, k) : dry
      return look({ low: g, high: '#a39478', floor: shade(g, 0.85) }, {
        desert: true,
        tufts: ['#8f9479', '#9a9c82'],
        tuftShare: 0.15,
        treeShare: info.region === 'andes' ? 0 : 0.15,
        flowers: season === 'spring' ? flowers(0.15, [F.yellow]) : flowers(0, base.flowers.species),
        fieldsGround: IRRIGATED,
        ground: { scree: '#a39478', rock: info.region === 'na-southwest' || info.region === 'na-west' ? '#a5583a' : '#8a7f72', screeNy: band(12, 18), rockNy: band(24, 34), mottle: '#a39478', mottleAmt: 0.35, bed: '#cbb995' },
      })
    }
    case 'steppe': {
      const cold = info.koppen === 'BSk'
      const ks = cold ? k : kMonsoon
      const g = season === 'winter' && cold ? '#bdb394' : mixHex(cold ? '#8f9a55' : '#6c9a45', cold ? '#c8b278' : '#c9ad72', ks)
      return look({ low: g, high: mixHex(g, '#a8875f', 0.35), floor: shade(g, 0.85) }, {
        tufts: [mixHex('#8f9a55', '#c8b278', ks), mixHex('#86924d', '#bba66c', ks)],
        tuftShare: 0.6,
        treeShare: 0.35,
        flowers: wet >= 0.4 ? flowers(0.4, info.region === 'southern-africa' ? [F.composite, F.composite, F.white] : [F.poppy, F.yellow, F.white]) : flowers(0, base.flowers.species),
        fieldsGround: info.dryness > 0.5 ? IRRIGATED : ['#d4b866', '#a8875f', '#c8aa58', '#9a8058'],
        ground: { ...DEFAULT_GROUND, scree: '#a8875f', screeNy: band(15, 22), rockNy: band(28, 38), mottle: '#a8875f', mottleAmt: 0.2, bed: '#c9b48e' },
      })
    }
    case 'savanna': {
      const soil = info.region === 'southern-africa' ? '#c49a6a' : '#a8583a'
      const g = mixHex('#6f9440', '#d1b26a', kMonsoon)
      return look({ low: g, high: mixHex(g, soil, 0.3), floor: mixHex(g, soil, 0.25) }, {
        tufts: [mixHex('#6f9440', '#d1b26a', kMonsoon), mixHex('#678a3c', '#c4a35e', kMonsoon)],
        flowers: wet >= 0.5 ? flowers(0.2, [F.yellow, F.white]) : flowers(0, base.flowers.species),
        fieldsGround: info.dryness > 0.5 ? IRRIGATED : ['#8a9a4e', '#a08a5a', '#7c9446', soil],
        verge: soil,
        ground: { ...DEFAULT_GROUND, scree: soil, rock: '#9a8a7a', screeNy: band(18, 25), rockNy: band(30, 40), mottle: soil, mottleAmt: 0.15, bed: '#c9a87a' },
      })
    }
    case 'rainforest':
      // The forest floor is the canopy seen from above: dark and a little blue under the crowns
      return look({ low: '#6e9a3c', high: '#5f8a38', floor: '#264632' }, {
        treeBoost: 2,
        tufts: ['#6a9a3a', '#5f8f34'],
        flowers: flowers(0.1, [F.heliconia, F.orange]),
        fieldsGround: ['#6e9a3c', '#7aa443', '#628f36', '#b0603a'],
        // Red laterite verges and tracks: the tropics' strongest signature
        verge: '#b0603a',
        ground: { ...DEFAULT_GROUND, scree: '#b0603a', screeNy: band(45, 50), rockNy: band(50, 60), mottle: '#b0603a', mottleAmt: 0.06 },
      })
    case 'monsoon': {
      const g = mixHex('#5f9a3a', '#9b9a62', kMonsoon)
      return look({ low: g, high: mixHex(g, '#a0623e', 0.2), floor: mixHex(shade(g, 0.8), '#264632', 0.6) }, {
        treeBoost: 1.5,
        tufts: [g, mixHex(g, '#b8a06a', 0.3)],
        tuftShare: Math.max(0.3, 1 - kMonsoon),
        flowers: flowers(wet >= 0.5 ? 0.25 : 0.05, [F.orange, F.yellow, F.white]),
        verge: '#a0623e',
        fieldsGround: kMonsoon > 0.6 ? ['#b8a06a', '#d2b25a', '#9b9a62', '#a0623e'] : ['#7fb04a', '#6f9a40', '#86b250', '#a0623e'],
        ground: { ...DEFAULT_GROUND, scree: '#a0623e', screeNy: band(30, 36), rockNy: band(42, 50), mottle: '#a0623e', mottleAmt: 0.1 },
      })
    }
    case 'mediterranean': {
      const g = season === 'summer' ? mixHex('#9a9a5c', '#c7a46a', k) : season === 'autumn' ? '#9a9a5c' : season === 'winter' ? '#6c8a47' : '#77894f'
      return look({ low: g, high: mixHex(g, '#6f7a48', 0.3), floor: '#5f6c40' }, {
        flowers: season === 'summer' ? { ...base.flowers, density: 0.1 } : base.flowers,
        ground: { ...DEFAULT_GROUND, scree: '#c9b08a', screeNy: band(20, 26), rockNy: band(32, 40) },
      })
    }
    case 'subtropical': {
      const g = season === 'winter' ? (info.koppen === 'Cwa' ? '#a4a06a' : '#a39a6a') : season === 'summer' ? '#4f8a36' : mixHex('#4f8a36', '#8f9a55', k * 0.6)
      return look({ low: g, high: mixHex(g, base.grass.high, 0.5), floor: shade(g, 0.8) }, {
        flowers: season === 'spring' ? flowers(0.8, [F.azalea, F.white, F.composite]) : base.flowers,
        ground: { ...DEFAULT_GROUND, screeNy: band(26, 32), rockNy: band(38, 46) },
      })
    }
    case 'oceanic': {
      // Today's temperate table, with the dry season of the tropical highlands (Cwb, Cwc)
      const dryHigh = info.koppen === 'Cwb' || info.koppen === 'Cwc' ? k : 0
      return look({ low: mixHex(base.grass.low, '#b9a66c', dryHigh), high: mixHex(base.grass.high, '#b9a66c', dryHigh * 0.8), floor: base.grass.floor }, {
        ground: { ...DEFAULT_GROUND, mottle: '#a19360', mottleAmt: season === 'spring' || season === 'summer' ? 0.19 : 0 },
        flowers: info.koppen === 'Cfc' ? { ...base.flowers, density: base.flowers.density * 0.5 } : base.flowers,
      })
    }
    case 'continental': {
      const g = season === 'spring' ? '#67824c' : season === 'summer' ? '#637d44' : season === 'autumn' ? '#8f8a52' : '#a79a74'
      return look({ low: mixHex(g, '#b9a66c', Math.max(0, k - 0.5)), high: mixHex(g, base.grass.high, 0.3), floor: shade(g, 0.8) }, {
        ground: { ...DEFAULT_GROUND, screeNy: band(26, 32), rockNy: band(38, 46) },
      })
    }
    case 'boreal': {
      const g = season === 'autumn' ? mixHex('#6f7a4e', '#b8552e', 0.35) : season === 'winter' ? '#cfd3cc' : '#6f7a4e'
      return look({ low: g, high: g, floor: '#56623e' }, {
        tufts: ['#7a8450', '#6f7a4e'],
        tuftShare: 0.4,
        flowers: season === 'summer' ? flowers(0.5, [F.fireweed, F.fireweed, F.white]) : flowers(0, base.flowers.species),
        ground: { ...DEFAULT_GROUND, rock: '#7f7d78', screeNy: band(28, 34), rockNy: band(38, 46), mottle: '#b9b48e', mottleAmt: season === 'winter' ? 0 : 0.3, bed: '#9a9886' },
      })
    }
    case 'tundra': {
      const g = season === 'autumn' ? '#a0583a' : season === 'winter' ? '#d9ddd6' : '#8a8e5a'
      return look({ low: g, high: g, floor: g }, {
        tufts: ['#8a8e5a', '#9a9a68'],
        tuftShare: 0.5,
        flowers: season === 'summer' ? flowers(0.5, [F.cotton]) : flowers(0, base.flowers.species),
        ground: { ...DEFAULT_GROUND, rock: '#7f7d78', screeNy: band(20, 26), rockNy: band(30, 38), mottle: '#b5ae8a', mottleAmt: 0.35, bed: '#9a9886' },
      })
    }
    case 'ice':
      return look({ low: '#f2f5fa', high: '#f2f5fa', floor: '#c9d8ea' }, {
        tuftShare: 0,
        treeShare: 0,
        flowers: flowers(0, base.flowers.species),
        snowLineM: -1000,
        ground: { ...DEFAULT_GROUND, scree: '#c9d8ea', rock: '#5c5a5e', screeNy: band(25, 30), rockNy: band(40, 50) },
      })
  }
  return plain
}
