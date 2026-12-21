// World v2 PF1: the paint of the Painted Facets look, per biome. Two parts, both pure:
//   1. worldBiome(): which biome a 2 km look cell is (first matching rule wins, its score is the weight; the
//      second matching rule is the neighbour it blends with), from biomeAt's BiomeInfo, the cell's land-cover shares and
//      the house zone. Spec: .claude/council/indoor/world-v2-look-biomes.md section 1.
//   2. PALETTES / paletteLook(): the Painted Facets rows of section 2.2 (hex strings, like season.ts) x four seasons, as a
//      BiomeLook the ground painter already understands (ground-look.ts), plus the light character per biome (section 3,
//      as a modifier on the rider's light part, never a part).
// The style is the look, the biome is the paint: nothing here changes a mesh, a texture or a shader.
import { isRegionalBiome, regionalBiome, REGIONAL_BIOMES, type RegionalBiome } from './regional-biomes'
import type { BiomeInfo } from './biome'
import { mixHex, DEFAULT_GROUND, type BiomeLook } from './biome-look'
import type { Season, SeasonLook } from './season'

export type BiomeId =
  | RegionalBiome
  | 'canary-volcanic' | 'dolomites' | 'volcanic-uplands' | 'uk-upland' | 'alpine-high' | 'alpine-valley' | 'lavender'
  | 'tuscan-hills' | 'garrigue' | 'med-coast' | 'meseta' | 'chalk-coast' | 'atlantic-green' | 'northern-farm'
  | 'english-lowland' | 'temperate'

/** The painted biomes in rule order, then the fallback */
export const BIOME_IDS: BiomeId[] = [
  ...REGIONAL_BIOMES,
  'canary-volcanic', 'dolomites', 'volcanic-uplands', 'uk-upland', 'alpine-high', 'alpine-valley', 'lavender', 'tuscan-hills',
  'garrigue', 'med-coast', 'meseta', 'chalk-coast', 'atlantic-green', 'northern-farm', 'english-lowland', 'temperate',
]

/**
 * Shares (0..1 of the cell) of the cell's land cover. `known` is false where no land cover reaches the cell (WorldCover
 * covers a 2 km corridor each side of the road), then the rules that need the shares stay neutral instead of failing.
 * WorldCover has no leaf type or vineyard class: wood goes in `woodMixed`, vines stay 0 unless OSM carries them.
 */
export interface CoverShares {
  known: boolean
  meadow: number
  scrub: number
  heath: number
  bareRock: number
  scree: number
  sand: number
  vineyard: number
  orchard: number
  farmland: number
  residential: number
  woodNeedle: number
  woodBroad: number
  woodMixed: number
}

export const NO_SHARES: CoverShares = {
  known: false, meadow: 0, scrub: 0, heath: 0, bareRock: 0, scree: 0, sand: 0, vineyard: 0, orchard: 0, farmland: 0, residential: 0,
  woodNeedle: 0, woodBroad: 0, woodMixed: 0,
}

export interface WorldBiomePlace {
  lng: number
  lat: number
  /** Cell elevation, m (the DEM at the cell centre; falls back to the route's base altitude) */
  altM: number
  /** Relief in 10 km, m, when known (unset = unused: the rules fall back to the band) */
  reliefM?: number
}

export interface WorldBiome {
  top: [BiomeId, number]
  second: [BiomeId, number] | null
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
/** 0 at or below a, 1 at or above b */
const ramp = (v: number, a: number, b: number) => clamp01((v - a) / (b - a))
/** Weighted evidence; the weights of one rule sum to 1 and none exceeds 0.7, so no single input decides a biome alone */
const score = (...terms: Array<[number, number]>): number => terms.reduce((s, [w, v]) => s + Math.min(0.7, w) * clamp01(v), 0)

const ALPINE_ZONES = new Set(['alpine-chalet', 'alpine-valley', 'pyrenees', 'franche-comte'])
const VOLCANIC = new Set(['basic-volcanic', 'pyroclastic', 'intermediate-volcanic', 'acid-volcanic', 'basic-plutonic'])
/** The Canary archipelago, lat 27.4-29.5, lng -18.3 to -13.3 (the sea between is never asked) */
const inCanaries = (lng: number, lat: number) => lat >= 27.4 && lat <= 29.5 && lng >= -18.3 && lng <= -13.3
const inBox = (lng: number, lat: number, w: number, s: number, e: number, n: number) => lng >= w && lng <= e && lat >= s && lat <= n
/** The Dolomites and the carbonate ranges of the Italian eastern Alps (Brenta to the Carnic Prealps) */
const inDolomites = (lng: number, lat: number) => inBox(lng, lat, 10.5, 46.0, 12.9, 47.0)
/** Massif Central: Chaîne des Puys, Monts Dore, Cantal, Aubrac, Margeride, Velay */
const inMassifCentral = (lng: number, lat: number) => inBox(lng, lat, 2.0, 44.3, 4.2, 46.3)
/** The Provence lavender plateaus: Valensole, Albion/Sault, Luberon, the Drôme provençale and the Baronnies */
const inLavender = (lng: number, lat: number) => inBox(lng, lat, 4.7, 43.55, 6.7, 44.6)
/** The Channel chalk: the Pays de Caux and Picardy to Cap Blanc-Nez, Dorset and the Isle of Wight to Dover */
const inChalkCoast = (lng: number, lat: number) =>
  inBox(lng, lat, -0.3, 49.3, 1.9, 50.35) || inBox(lng, lat, 1.3, 50.35, 1.9, 51.0) || inBox(lng, lat, -2.1, 50.55, 1.5, 51.4)
const BRITISH_ISLES = new Set(['GB', 'IE'])

/** The minimum top weight; below it the cell keeps today's tuned zone look */
export const MIN_TOP_WEIGHT = 0.45
const MIN_SECOND_WEIGHT = 0.15

/**
 * The biome of a look cell. Rules as the table (first match wins, in order), each with a score from its inputs; the second
 * biome is the next rule that also matches, with the weight it scored (capped at what the top leaves). Under MIN_TOP_WEIGHT
 * the answer is the temperate fallback, today's season-table look.
 */
export function worldBiome(info: BiomeInfo, shares: CoverShares, houseZone: string, monthIdx: number, at: WorldBiomePlace): WorldBiome {
  const sh = shares
  const known = sh.known
  const open = known ? clamp01(1 - sh.woodNeedle - sh.woodBroad - sh.woodMixed - sh.residential) : 0.5
  const bareish = sh.bareRock + sh.scree + sh.sand
  const dry = clamp01(0.5 * info.dryness + 0.5 * (1 - (info.wetness[monthIdx] ?? 1 - info.dryness)))
  const rock = info.rockClass ?? null
  const koppen = `${info.koppen}`
  const koppenLocal = `${info.koppenLocal}`
  const cs = koppen.startsWith('Cs') || koppenLocal.startsWith('Cs')
  const cfb = koppen === 'Cfb' || koppenLocal === 'Cfb' || koppen === 'Dfb' || koppenLocal === 'Dfb'
  const alt = at.altM
  const country = info.country
  const isles = country !== null && BRITISH_ISLES.has(country)
  const wood = sh.woodNeedle + sh.woodBroad + sh.woodMixed
  const hits: Array<[BiomeId, number]> = []

  // Local landscapes take priority within their elevation bands. Let the
  // next rule supply the neighbouring paint at a wooded or rocky boundary.
  const region = regionalBiome(country, at.lng, at.lat, alt)
  if (region && info.band !== 'nival') {
    hits.push([region, known ? 0.72 + 0.2 * clamp01(wood + sh.farmland + sh.meadow + bareish + sh.scrub) : 0.8])
  }

  // 1 canary-volcanic: the archipelago, on volcanic ground, bare or dry or high
  if (inCanaries(at.lng, at.lat) && (!known || bareish > 0.3 || info.dryness > 0.55 || info.band === 'subalpine' || info.band === 'alpine' || info.band === 'nival' || alt > 1700)) {
    hits.push(['canary-volcanic', score(
      [0.35, rock ? (VOLCANIC.has(rock) ? 1 : 0.4) : 0.8],
      [0.25, known ? ramp(bareish, 0.1, 0.5) : 0.5],
      [0.25, Math.max(ramp(info.dryness, 0.3, 0.7), ramp(alt, 800, 1800))],
      [0.15, info.band === 'lowland' ? 0.3 : 1],
    )])
  }
  // 2 dolomites: the Italian eastern Alps' pale towers, montane and up (Tre Cime, Sella, Cortina, Brenta); before the alpine rows
  if (country === 'IT' && inDolomites(at.lng, at.lat) && alt >= 900 && info.band !== 'lowland' && info.band !== 'nival') {
    hits.push(['dolomites', score(
      [0.35, info.band === 'montane' ? 0.85 : 1],
      [0.2, rock === 'carbonate' ? 1 : 0.6],
      [0.25, known ? clamp01(sh.meadow + sh.bareRock + sh.scree + sh.woodNeedle + sh.woodMixed + 0.2) : 0.7],
      [0.2, 1 - info.dryness],
    )])
  }
  // 3 volcanic-uplands: the Massif Central above 600 m, green pasture on basalt (Puy de Dôme, Cantal, Aubrac); not the dry Cévennes
  if (country === 'FR' && inMassifCentral(at.lng, at.lat) && alt > 600 && info.band !== 'nival' && (!cs || alt > 900)) {
    hits.push(['volcanic-uplands', score(
      [0.3, rock ? (VOLCANIC.has(rock) ? 1 : rock === 'acid-plutonic' || rock === 'metamorphic' ? 0.75 : 0.45) : 0.7],
      [0.3, known ? ramp(sh.meadow + sh.farmland + sh.heath, 0.3, 0.7) : 0.6],
      [0.2, ramp(alt, 600, 1000)],
      [0.2, 1 - info.dryness],
    )])
  }
  // 4 uk-upland: the moors, fells and dales of Britain and Ireland (Malham, the Peak, the Lakes, Snowdonia, Wicklow, the Highlands);
  // before the alpine rows, whose tree line the wet Atlantic climate puts at a few hundred metres
  const upland = alt >= 250 || (at.reliefM ?? 0) >= 350 || (info.band !== 'lowland' && alt >= 150)
  if (isles && upland && info.band !== 'nival') {
    hits.push(['uk-upland', score(
      [0.35, info.band !== 'lowland' ? 1 : ramp(alt, 150, 450)],
      [0.3, known ? ramp(sh.meadow + sh.heath + sh.scrub + sh.bareRock + sh.scree, 0.3, 0.7) : 0.6],
      [0.2, known ? 1 - ramp(wood, 0.2, 0.6) : 0.6],
      [0.15, rock === 'carbonate' ? 1 : 0.6],
    )])
  }
  // 5 alpine-high: above the tree line + 100 m (Galibier, Tourmalet, Ventoux summit)
  if (info.band === 'alpine' || info.band === 'nival') {
    hits.push(['alpine-high', score(
      [0.5, info.band === 'nival' ? 1 : 0.85],
      [0.3, ramp(alt - (info.treelineM + 100), 0, 300)],
      [0.2, known ? open : 0.7],
    )])
  }
  // 6 alpine-valley: montane or subalpine, in alpine house country or with a big relief
  // The valley floor around Prato is just below the local montane
  // threshold. The mapped Alpine zone still has firs and chalet roofs.
  const valley = info.band === 'lowland' && alt >= 650 && (houseZone === 'alpine-valley' || houseZone === 'alpine-chalet')
  if (valley || ((info.band === 'montane' || info.band === 'subalpine') && (ALPINE_ZONES.has(houseZone) || (at.reliefM ?? 0) > 800))) {
    hits.push(['alpine-valley', score(
      [0.3, info.band === 'subalpine' ? 1 : 0.85],
      [0.4, ALPINE_ZONES.has(houseZone) ? 1 : 0.6],
      [0.15, known ? clamp01(sh.meadow + sh.woodNeedle + sh.woodMixed + sh.woodBroad + 0.2) : 0.7],
      [0.15, 1 - info.dryness],
    )])
  }
  // 7 lavender: the Provence plateaus where farmland leads (Valensole, Sault, the Luberon): rows of lavender in golden wheat
  const farmLeads = known && sh.farmland >= 0.3 && sh.farmland >= sh.scrub + sh.heath + sh.bareRock
  if (country === 'FR' && cs && inLavender(at.lng, at.lat) && alt >= 300 && alt <= 1150 && info.coastKm > 8 && farmLeads && sh.residential < 0.4) {
    hits.push(['lavender', score(
      [0.35, ramp(sh.farmland, 0.2, 0.6)],
      [0.25, 1 - Math.abs((alt - 700) / 500)],
      [0.2, rock === 'carbonate' ? 1 : rock === 'mixed-sedimentary' || rock === 'unconsolidated' ? 0.7 : 0.4],
      [0.2, ramp(info.coastKm, 15, 60)],
    )])
  }
  // 8 tuscan-hills: inland Italy below 900 m with a Mediterranean (or a warm humid, south of the Po) climate: ochre fields, olive,
  // cypress (Siena, the Chianti, Umbria, the Marche); before garrigue so Italy keeps its own row, the coast stays med-coast
  if (country === 'IT' && (cs || (koppen === 'Cfa' && at.lat < 44)) && alt < 900 && info.coastKm > 8 && sh.residential < 0.4) {
    hits.push(['tuscan-hills', score(
      [0.3, 1],
      [0.25, ramp(info.coastKm, 8, 25)],
      [0.25, known ? ramp(sh.farmland + sh.meadow + sh.vineyard + sh.orchard + sh.scrub, 0.2, 0.6) : 0.6],
      [0.2, 1 - Math.abs((alt - 350) / 550)],
    )])
  }
  // 9 garrigue: Mediterranean climate inland, scrub or limestone, not a town
  const dryCover = sh.scrub + sh.heath + sh.vineyard + sh.bareRock + sh.scree
  if (cs && info.coastKm > 8 && (!known || dryCover > 0.2 || rock === 'carbonate') && sh.residential < 0.4) {
    hits.push(['garrigue', score(
      [0.3, 1],
      [0.3, known ? ramp(dryCover, 0.1, 0.4) : 0.5],
      [0.2, rock === 'carbonate' ? 1 : 0.3],
      [0.2, ramp(info.coastKm, 8, 30)],
    )])
  }
  // 10 med-coast: Mediterranean climate within 8 km of the sea, or a town
  // The arid Mediterranean coast includes steppe climate pixels in
  // Barcelona. Keep the sea-distance constraint for these dry patches.
  const dryCoast = country === 'ES' && houseZone === 'spain-med' && info.coastKm <= 8 &&
    (koppen.startsWith('BS') || koppenLocal.startsWith('BS'))
  if (dryCoast || (cs && (info.coastKm <= 8 || sh.residential > 0.4))) {
    hits.push(['med-coast', score(
      [0.3, 1],
      [0.4, 1 - ramp(info.coastKm, 2, 8)],
      [0.3, known ? ramp(sh.residential, 0.1, 0.5) : 0.4],
    )])
  }
  // 11 meseta: Spain, 550-1200 m, far from the sea, farmland or dry
  if (info.country === 'ES' && alt >= 550 && alt <= 1200 && info.coastKm > 80 && ((known ? sh.farmland > 0.4 : false) || info.dryness > 0.5 || (!known && houseZone === 'castile'))) {
    hits.push(['meseta', score(
      [0.2, houseZone === 'castile' ? 1 : 0.5],
      [0.2, 1 - Math.abs((alt - 875) / 325)],
      [0.4, Math.max(known ? ramp(sh.farmland, 0.2, 0.6) : 0.4, ramp(dry, 0.3, 0.7))],
      [0.2, ramp(info.coastKm, 80, 200)],
    )])
  }
  // 12 chalk-coast: the white Channel cliffs and their clifftop turf (Étretat, Fécamp, the Seven Sisters, Dover). The fallback
  // grid only knows the coast to its 0.5 deg cell (~28 km steps), the climate tiles to a few km
  const chalkReach = info.source === 'fallback' ? 30 : 12
  if (cfb && at.lat > 49.2 && info.coastKm <= chalkReach && inChalkCoast(at.lng, at.lat) && (rock === 'carbonate' || rock === null || info.coastKm <= 4) && sh.residential < 0.4) {
    hits.push(['chalk-coast', score(
      [0.3, rock === 'carbonate' ? 1 : 0.5],
      [0.25, 1 - ramp(info.coastKm, 6, 40)],
      [0.25, known ? open : 0.6],
      [0.2, known ? ramp(sh.meadow + sh.farmland + sh.bareRock, 0.2, 0.6) : 0.5],
    )])
  }
  // 13 atlantic-green: Cfb near the Atlantic coast (Brittany, Basque country, Cantabria, Galicia), all of Ireland, and the wet west of
  // Britain (Cornwall, Devon, Wales, Cumbria, the west of Scotland, Northern Ireland)
  const atlanticReach = country === 'IE' || (country === 'GB' ? at.lng < -2.6 && info.coastKm <= 60 : info.coastKm <= 60 && (at.lng < -0.8 || houseZone === 'brittany' || houseZone === 'basque'))
  if (cfb && atlanticReach) {
    hits.push(['atlantic-green', score(
      [0.3, 1],
      [0.3, 1 - ramp(info.coastKm, 20, 60)],
      [0.2, 1 - info.dryness],
      [0.2, houseZone === 'brittany' || houseZone === 'basque' || country === 'IE' ? 1 : 0.4],
    )])
  }
  // 14 northern-farm: Cfb or Dfb north of 47.5, flat farmland (Beauce, Normandy plain, Flanders)
  const flat = at.reliefM !== undefined ? at.reliefM < 150 : info.band === 'lowland' && alt < 400
  if ((koppen.startsWith('C') || koppen.startsWith('D')) && koppen.endsWith('b') && at.lat > 47.5 && (known ? sh.farmland > 0.45 : false) && flat) {
    hits.push(['northern-farm', score(
      [0.5, ramp(sh.farmland, 0.3, 0.7)],
      [0.25, flat ? 1 : 0],
      [0.1, ramp(at.lat, 47.5, 49)],
      [0.15, cfb ? 1 : 0.6],
    )])
  }
  // 15 english-lowland: Britain's lowland patchwork of hedged pasture and crops (the Cotswolds, the Midlands, the Weald, Yorkshire's
  // vales) that the arable northern-farm row does not take
  if (country === 'GB' && alt < 300 && (koppen.startsWith('C') || koppen.startsWith('D')) && sh.residential < 0.5) {
    hits.push(['english-lowland', score(
      [0.35, known ? ramp(sh.meadow + sh.farmland, 0.3, 0.7) : 0.5],
      [0.25, 1 - ramp(alt, 150, 350)],
      [0.2, cfb ? 1 : 0.5],
      [0.2, known ? 1 - ramp(sh.residential, 0.2, 0.5) : 0.7],
    )])
  }

  const first = hits[0]
  if (!first || first[1] < MIN_TOP_WEIGHT) return { top: ['temperate', 1], second: null }
  const top: [BiomeId, number] = [first[0], round2(first[1])]
  const next = hits[1]
  const w2 = next ? Math.min(next[1], 1 - top[1]) : 0
  return { top, second: next && w2 >= MIN_SECOND_WEIGHT ? [next[0], round2(w2)] : null }
}

const round2 = (v: number) => Math.round(v * 100) / 100

// ---------------------------------------------------------------------------------------------
// The palette table (world-v2-look-biomes.md section 2.2, Painted Facets)

export interface PaletteRow {
  /** Meadow or main ground, and the second ground tone where the table has one (lavender, wheat/beet); snow is the global SNOW */
  meadow: string
  meadow2: string | null
  /** Darkest tree tone (conifers, x 0.9) and lightest (broadleaf, warmed 4 %) */
  conifer: string
  broad: string
  rock: string
  scree: string
  /** Earth and brick, where the table has them; otherwise a mix of scree and meadow */
  earth: string
  /** Far haze step, sky top and horizon (at the row's reference time of day) */
  haze: string
  skyTop: string
  skyHorizon: string
  /** Hooks for the sea: today's water-colour.ts value stays unless the row names one (not wired in PF1, see the note) */
  sea: string | null
  /** Pale ground (snow, limestone, straw, pumice, pale stone): the magenta line gets the darker edge */
  pale: boolean
}

const row = (r: Omit<PaletteRow, 'earth' | 'sea' | 'meadow2' | 'pale'> & Partial<Pick<PaletteRow, 'earth' | 'sea' | 'meadow2' | 'pale'>>): PaletteRow => ({
  meadow2: null, sea: null, pale: false, earth: mixHex(r.scree, r.meadow, 0.4), ...r,
})

export const PALETTES: Record<Exclude<BiomeId, 'temperate'>, PaletteRow> = {
  'jura-pastures': row({ meadow: '#98AD67', meadow2: '#B7B574', conifer: '#315849', broad: '#70904C', rock: '#B8B3A4', scree: '#D7CAB1', earth: '#967853', haze: '#AABFD0', skyTop: '#8AABCA', skyHorizon: '#F2E1C5' }),
  'rioja-vines': row({ meadow: '#AAAE62', meadow2: '#D1A660', conifer: '#515D3B', broad: '#778442', rock: '#A88064', scree: '#D0AD87', earth: '#A76244', haze: '#C9B9AA', skyTop: '#749BC5', skyHorizon: '#F8DBAF' }),
  'apulian-olive': row({ meadow: '#B8AD70', meadow2: '#D6BD83', conifer: '#50624D', broad: '#858F5F', rock: '#D7C9AD', scree: '#E4DABC', earth: '#B37651', haze: '#B3CBCA', skyTop: '#7CADD7', skyHorizon: '#F4E3BC', sea: '#4197B6', pale: true }),
  'dinaric-karst': row({ meadow: '#A7A66C', meadow2: '#CAC197', conifer: '#385C51', broad: '#737F4C', rock: '#C3BCAC', scree: '#E2D7BE', earth: '#A6896E', haze: '#A7C2C8', skyTop: '#749CCA', skyHorizon: '#F2DBB0', sea: '#428BA7', pale: true }),
  'carpathian-forest': row({ meadow: '#899C5A', meadow2: '#B5AB68', conifer: '#284E43', broad: '#648443', rock: '#86868A', scree: '#B4AB95', earth: '#82664A', haze: '#A8BBC8', skyTop: '#819FBD', skyHorizon: '#EBD9C0' }),
  'nordic-fjord': row({ meadow: '#809768', meadow2: '#A79F76', conifer: '#29504A', broad: '#678957', rock: '#737C86', scree: '#A4A6A1', earth: '#75675B', haze: '#9BAFBF', skyTop: '#7E9EBD', skyHorizon: '#D7E2DD', sea: '#457D8D' }),
  'red-centre': row({ meadow: '#BD934D', meadow2: '#D8B669', conifer: '#5C6541', broad: '#808550', rock: '#AF5535', scree: '#D9824E', earth: '#B75834', haze: '#DAB396', skyTop: '#78A0C2', skyHorizon: '#FBD6A3' }),
  'cape-fynbos': row({ meadow: '#9C995C', meadow2: '#AB7F79', conifer: '#425C46', broad: '#717843', rock: '#AB9081', scree: '#D1B393', earth: '#B78059', haze: '#B7C4C1', skyTop: '#7AA7CB', skyHorizon: '#F0D7AF' }),
  'andean-puna': row({ meadow: '#B69B5E', meadow2: '#D4BC81', conifer: '#4B6155', broad: '#79804A', rock: '#866C65', scree: '#BAA08C', earth: '#A97450', haze: '#AEB9CA', skyTop: '#668DBE', skyHorizon: '#F3DDC4', pale: true }),
  'pacific-rainforest': row({ meadow: '#72925C', meadow2: '#9BA45E', conifer: '#224D46', broad: '#567D48', rock: '#778385', scree: '#A5A69B', earth: '#806D53', haze: '#99B2BF', skyTop: '#749DBB', skyHorizon: '#D6E1DF', sea: '#467B93' }),
  'honshu-cedar': row({ meadow: '#86A257', meadow2: '#ADC274', conifer: '#265049', broad: '#598645', rock: '#757A7E', scree: '#ACA59A', earth: '#80684D', haze: '#B3C5CD', skyTop: '#86A7C6', skyHorizon: '#F1DBCB' }),
  'sunda-terraces': row({ meadow: '#83AA50', meadow2: '#B5C76A', conifer: '#205646', broad: '#47813F', rock: '#5D6362', scree: '#929487', earth: '#95654D', haze: '#A6C9C3', skyTop: '#81B6D1', skyHorizon: '#F6E0BC', sea: '#2C8DAA' }),
  'alpine-high': row({ meadow: '#B3B27A', meadow2: '#F4F2F4', conifer: '#4A6650', broad: '#4A6650', rock: '#A09AAE', scree: '#C0B8AA', haze: '#A9BBD8', skyTop: '#7C9AD6', skyHorizon: '#EEDDE2', pale: true }),
  'alpine-valley': row({ meadow: '#A7C46A', conifer: '#3E6B4E', broad: '#6E9A4E', rock: '#A8A0AA', scree: '#C2B9AA', haze: '#A9BFD0', skyTop: '#9DB4E0', skyHorizon: '#F2D6A2' }),
  garrigue: row({ meadow: '#B5AE72', meadow2: '#9A88C8', conifer: '#637550', broad: '#637550', rock: '#E2D7C2', scree: '#E8DFCC', earth: '#D4A468', haze: '#E8CFB4', skyTop: '#96B6DA', skyHorizon: '#F6D49E', pale: true }),
  'med-coast': row({ meadow: '#9DBB68', conifer: '#6A8C52', broad: '#7CA455', rock: '#EDE1CB', scree: '#E6D8C0', earth: '#E6D8C0', haze: '#DCD8DE', skyTop: '#86BAE4', skyHorizon: '#F4E8D6', sea: '#4C9CBC', pale: true }),
  meseta: row({ meadow: '#DEC37E', conifer: '#687848', broad: '#687848', rock: '#C47F58', scree: '#CFA27A', earth: '#C47F58', haze: '#EADAC0', skyTop: '#6A9DDA', skyHorizon: '#F2D6A8', pale: true }),
  'canary-volcanic': row({ meadow: '#D2C2A6', conifer: '#5C8648', broad: '#5C8648', rock: '#4A4442', scree: '#6A5E56', earth: '#9A5840', haze: '#DDE3EA', skyTop: '#4A88DC', skyHorizon: '#D6E6F0', sea: '#1F5FA6', pale: true }),
  'atlantic-green': row({ meadow: '#6FA658', conifer: '#3C6640', broad: '#3C6640', rock: '#A6A8AA', scree: '#B4B4B0', earth: '#8C7A62', haze: '#BFCCD2', skyTop: '#9EB3C6', skyHorizon: '#E2E6E2', sea: '#6A8C9E' }),
  'northern-farm': row({ meadow: '#D6C47E', meadow2: '#8AB062', conifer: '#6A9654', broad: '#6A9654', rock: '#B4644A', scree: '#B9A38A', earth: '#9A7E62', haze: '#CDD1D4', skyTop: '#B2C1D2', skyHorizon: '#E8E6DE' }),
  // The ride-biomes concept frames (2026-12-13): golden wheat and violet rows on pale limestone, cypress and olive, lilac haze
  lavender: row({ meadow: '#CDB26C', meadow2: '#8E6CC0', conifer: '#4E6238', broad: '#7E8C54', rock: '#E8DAC4', scree: '#ECE0CA', earth: '#D69A5A', haze: '#CACDE2', skyTop: '#7EAEEA', skyHorizon: '#F4DCB4', pale: true }),
  // Warm chartreuse pasture on black basalt, beech and spruce, dark earth; the round cones step back in layered blues
  'volcanic-uplands': row({ meadow: '#97B24C', conifer: '#38583F', broad: '#5E8A44', rock: '#4F4B55', scree: '#6E6660', earth: '#5A4636', haze: '#A6BCD6', skyTop: '#78A8E8', skyHorizon: '#E8E4CC' }),
  // White chalk planes with grey flint bands, emerald clifftop turf, a grey-blue Channel
  'chalk-coast': row({ meadow: '#88B04E', conifer: '#3C5E3E', broad: '#5E8C46', rock: '#F0EBE2', scree: '#E0DBD2', earth: '#A08C70', haze: '#BCCDDC', skyTop: '#84AEE2', skyHorizon: '#E8ECE6', sea: '#4A8CAA', pale: true }),
  // Pale grey-pink towers, lush alpine meadow, spruce and larch
  dolomites: row({ meadow: '#9EC062', conifer: '#38604A', broad: '#709C4E', rock: '#D8C4BE', scree: '#E4D8D0', earth: '#B09A80', haze: '#ACC2DE', skyTop: '#7CA8EA', skyHorizon: '#F0DCC8', pale: true }),
  // Ochre and gold fields with green young crops, dark cypress, silver olive, terracotta earth
  'tuscan-hills': row({ meadow: '#CDB46A', meadow2: '#9CAC5C', conifer: '#475C38', broad: '#7E8E54', rock: '#DCC8A2', scree: '#DECCA8', earth: '#C47A4C', haze: '#DED0C0', skyTop: '#80B0E4', skyHorizon: '#F4D8AC', pale: true }),
  // Vivid olive-green turf, heather purple, grey limestone scars and walls, peat brown
  'uk-upland': row({ meadow: '#8EAE52', meadow2: '#8E6C8E', conifer: '#3C583C', broad: '#5C7E40', rock: '#AAA8A4', scree: '#BEBAB0', earth: '#7A6A54', haze: '#B4C4D4', skyTop: '#82A8DA', skyHorizon: '#E4E6DE' }),
  // Rich green hedged pasture and barley gold, oak hedgerows, Cotswold and flint stone
  'english-lowland': row({ meadow: '#84AE50', meadow2: '#CCBA6C', conifer: '#3C6440', broad: '#527E3E', rock: '#AC9E88', scree: '#C0B298', earth: '#8C6E52', haze: '#BCCAD4', skyTop: '#94B4D8', skyHorizon: '#E6E8DE' }),
}

/** The accent and its darker edge on pale ground (section 2) */
export const ACCENT = '#FF2D87'
export const ACCENT_EDGE = '#B0125E'

/** Winter and snow constants (section 2.1 modifiers, written into 2.2) */
const FROST = '#C4CAC0'
const BARE_BROADLEAF = '#8B7C6F'
const WARM = '#E8A860'
const COOL_HAZE = '#B8D0F0'

/** How far each season's zone table pulls the summer paint (spring blossom and fresh green, autumn gold) */
const SEASON_PULL: Record<Season, number> = { spring: 0.45, summer: 0, autumn: 0.6, winter: 0 }

export interface PaletteOptions {
  /** 0..1, how much the cell's climate lays snow this month (BiomeInfo.snowCover); 1 when forced with ?w3dbiome=id:winter */
  snowCover?: number
  /** Paint regional rows at the local snow line, including high tropical plateaux. */
  snowLineM?: number
  dryBeds?: boolean
}

/** The row of a biome in a season (haze cooled in winter), what the air tint and the legend read */
export function paletteRow(id: Exclude<BiomeId, 'temperate'>, season: Season): PaletteRow {
  const r = PALETTES[id]
  if (season !== 'winter') return r
  return { ...r, haze: mixHex(r.haze, COOL_HAZE, 0.1), skyHorizon: mixHex(r.skyHorizon, COOL_HAZE, 0.1) }
}

/** The ground's mottle tone and amount per row: garrigue and lavender their violet, heather on the moors, earth on the dry rows and the basalt */
const MOTTLE: Partial<Record<Exclude<BiomeId, 'temperate'>, (r: PaletteRow) => string>> = {
  garrigue: (r) => r.meadow2 as string,
  lavender: (r) => r.meadow2 as string,
  'uk-upland': (r) => r.meadow2 as string,
  'canary-volcanic': (r) => r.earth,
  meseta: (r) => r.earth,
  'tuscan-hills': (r) => r.earth,
  'volcanic-uplands': (r) => r.earth,
}
const MOTTLE_AMT: Partial<Record<Exclude<BiomeId, 'temperate'>, number>> = {
  garrigue: 0.3, lavender: 0.2, 'uk-upland': 0.25, 'canary-volcanic': 0.4, meseta: 0.25, 'tuscan-hills': 0.15, 'volcanic-uplands': 0.12,
}

const shade = (h: string, f: number) => mixHex(h, f < 1 ? '#000000' : '#ffffff', Math.abs(1 - f))

/**
 * The Painted Facets look of a biome in a season, as a BiomeLook over the zone's season table `base` (which keeps crops,
 * vines, orchards, flowers, the snow line and the seasonal canopy structure). Ground, tufts, field tones, crowns, rock and scree
 * are the palette's.
 */
export function paletteLook(id: Exclude<BiomeId, 'temperate'>, season: Season, base: SeasonLook, o: PaletteOptions = {}): BiomeLook {
  const r = PALETTES[id]
  const pull = SEASON_PULL[season]
  const frost = season === 'winter' ? 0.6 * clamp01(o.snowCover ?? 0.3) : 0
  const meadow = r.meadow
  const regional = isRegionalBiome(id)
  const dry = id === 'red-centre' || id === 'andean-puna'
  const tone = (palette: string, seasonal: string) => {
    let c = pull > 0 ? mixHex(palette, seasonal, pull) : palette
    if (frost > 0) c = mixHex(c, FROST, frost)
    return c
  }
  // Ground by altitude: the low tone, and a high tone a little earthier (the Alps' turf, the pumice slopes)
  const low = tone(meadow, base.grass.low)
  const high = tone(id === 'canary-volcanic' ? mixHex(meadow, r.earth, 0.22) : mixHex(meadow, r.earth, 0.18), base.grass.high)
  const floor = tone(mixHex(meadow, r.conifer, 0.45), base.grass.floor)
  const fields: [string, string, string, string] = regional || id === 'northern-farm' || id === 'tuscan-hills' || id === 'english-lowland'
    ? [r.meadow, r.meadow2 ?? r.meadow, shade(r.meadow, 0.94), r.earth]
    : id === 'lavender'
      ? [r.meadow, mixHex(r.meadow2 ?? r.meadow, r.meadow, 0.35), shade(r.meadow, 0.93), r.earth]
      : id === 'meseta'
      ? [r.meadow, shade(r.meadow, 0.93), r.earth, shade(r.meadow, 1.05)]
      : [meadow, shade(meadow, 1.05), shade(meadow, 0.94), r.earth]
  const fieldsGround = fields.map((c, i) => tone(c, base.fieldsGround[i])) as [string, string, string, string]
  // Crowns: conifer = the darkest tree tone x 0.9; broadleaf = the lighter tone warmed 4 %; winter strips the broadleaf
  const conifer = shade(r.conifer, 0.9)
  const broad = mixHex(r.broad, WARM, 0.04)
  const broadNow = season === 'winter' ? mixHex(broad, BARE_BROADLEAF, 0.55) : pull > 0 ? mixHex(broad, base.canopy.broad[0] ?? broad, pull) : broad
  const trio = (c: string): string[] => [c, shade(c, 0.94), shade(c, 1.06)]
  const evergreen = id === 'garrigue' || id === 'med-coast' || id === 'canary-volcanic' || id === 'meseta' || id === 'lavender' || id === 'tuscan-hills'
  const canopy = {
    ...base.canopy,
    broad: (evergreen && season !== 'winter') || id === 'sunda-terraces' || id === 'red-centre' ? trio(r.broad) : trio(broadNow),
    conifer: trio(conifer),
    // Larches stay the table's (gold in autumn, bare in winter); everything else is the palette's
    larch: base.canopy.larch,
  }
  const tuftBase = tone(meadow, base.tufts[0] ?? meadow)
  const ground = {
    ...DEFAULT_GROUND,
    scree: r.scree,
    rock: r.rock,
    mottle: regional ? r.meadow2 ?? r.earth : MOTTLE[id]?.(r) ?? '#000000',
    mottleAmt: regional ? (dry ? 0.34 : 0.19) : MOTTLE_AMT[id] ?? 0,
  }
  return {
    ...base,
    grass: { low, high, floor },
    fieldsGround,
    tufts: [shade(tuftBase, 0.96), tuftBase, shade(tuftBase, 1.06)],
    canopy,
    // Pumice has no grass; garrigue and meseta carry a sparse sward, the lavender and Tuscan fields a little more
    tuftShare: dry ? 0.24 : id === 'canary-volcanic' ? 0.1 : id === 'garrigue' || id === 'meseta' ? 0.5 : id === 'lavender' || id === 'tuscan-hills' ? 0.6 : 1,
    flowers: dry || id === 'canary-volcanic' ? { ...base.flowers, density: base.flowers.density * 0.15 } : base.flowers,
    ground,
    dryBeds: regional ? (o.dryBeds ?? dry) : false,
    ...(regional && Number.isFinite(o.snowLineM) ? { snowLineM: o.snowLineM } : {}),
    ...(dry ? { treeShare: id === 'andean-puna' ? 0 : 0.2 } : {}),
    // Regional rows keep WorldCover in gaps between mapped OSM polygons.
    tuned: !regional,
    ...(id === 'red-centre' ? { desert: true } : {}),
  }
}

// ---------------------------------------------------------------------------------------------
// Light character per biome (section 3, void columns removed): a modifier on the rider's light part

export interface BiomeAirRow {
  /** Key and shadow colour the part's are tinted towards (luma kept) */
  key: string
  shadow: string
  /** Share of fog at 10 km, 0..1 (section 3): rescales the part's haze */
  haze: number
  /** Key tint amount, shadow lift (hemi light x), key strength (sun x) and contrast (x) */
  keyK: number
  hemiK: number
  sunK: number
  contrastK: number
  /** PF1b: share of the part's colour strength the sky / haze / shadow pull keeps (0 = the plain pull, 1 = hue only) */
  satKeep: number
}

/** The part-agnostic character: canary harder and thin, atlantic and northern softer, lifted and thicker, the rest a light tint */
export const AIR: Record<Exclude<BiomeId, 'temperate'>, BiomeAirRow> = {
  'jura-pastures': { key: '#FFF0CB', shadow: '#596C88', haze: 0.39, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'rioja-vines': { key: '#FFDBA8', shadow: '#756581', haze: 0.26, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'apulian-olive': { key: '#FFE7BB', shadow: '#697A92', haze: 0.29, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'dinaric-karst': { key: '#FFE8C5', shadow: '#586888', haze: 0.23, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'carpathian-forest': { key: '#FFE0B4', shadow: '#56617E', haze: 0.48, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'nordic-fjord': { key: '#FFF0DA', shadow: '#526881', haze: 0.45, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'red-centre': { key: '#FFDBAC', shadow: '#846380', haze: 0.18, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'cape-fynbos': { key: '#FFDCB1', shadow: '#6D6587', haze: 0.32, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'andean-puna': { key: '#FFEACF', shadow: '#585D84', haze: 0.15, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'pacific-rainforest': { key: '#FFF0CD', shadow: '#496782', haze: 0.52, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'honshu-cedar': { key: '#FFE9CB', shadow: '#546A84', haze: 0.5, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'sunda-terraces': { key: '#FFE3B5', shadow: '#4D7081', haze: 0.5, keyK: 0.18, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'alpine-high': { key: '#FFF1DC', shadow: '#5C6898', haze: 0.15, keyK: 0.2, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'alpine-valley': { key: '#FFD9A8', shadow: '#6B5E8C', haze: 0.35, keyK: 0.2, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  garrigue: { key: '#FFD49A', shadow: '#7A6488', haze: 0.45, keyK: 0.22, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'med-coast': { key: '#FFF0D6', shadow: '#6A7AA8', haze: 0.3, keyK: 0.2, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  meseta: { key: '#FFCC8C', shadow: '#7A6070', haze: 0.25, keyK: 0.22, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'canary-volcanic': { key: '#FFFAF0', shadow: '#3E4A78', haze: 0.1, keyK: 0.3, hemiK: 0.9, sunK: 1.06, contrastK: 1.05, satKeep: 0.9 },
  'atlantic-green': { key: '#E8ECEC', shadow: '#6E7C88', haze: 0.6, keyK: 0.35, hemiK: 1.14, sunK: 0.9, contrastK: 0.95, satKeep: 0.3 },
  'northern-farm': { key: '#F2E8D8', shadow: '#78808E', haze: 0.5, keyK: 0.3, hemiK: 1.1, sunK: 0.92, contrastK: 0.96, satKeep: 0.4 },
  lavender: { key: '#FFDCA8', shadow: '#6C6898', haze: 0.4, keyK: 0.22, hemiK: 1, sunK: 1.02, contrastK: 1, satKeep: 0.85 },
  'volcanic-uplands': { key: '#FFF0D2', shadow: '#5A6A94', haze: 0.35, keyK: 0.2, hemiK: 1.02, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'chalk-coast': { key: '#FFF4E2', shadow: '#64789E', haze: 0.4, keyK: 0.22, hemiK: 1.06, sunK: 0.98, contrastK: 0.98, satKeep: 0.65 },
  dolomites: { key: '#FFE6C8', shadow: '#5E6496', haze: 0.2, keyK: 0.22, hemiK: 1, sunK: 1.02, contrastK: 1.02, satKeep: 0.85 },
  'tuscan-hills': { key: '#FFD6A0', shadow: '#6E6890', haze: 0.4, keyK: 0.24, hemiK: 1, sunK: 1, contrastK: 1, satKeep: 0.8 },
  'uk-upland': { key: '#F6EEDC', shadow: '#5E6E90', haze: 0.45, keyK: 0.25, hemiK: 1.08, sunK: 0.96, contrastK: 0.98, satKeep: 0.55 },
  'english-lowland': { key: '#F8EEDA', shadow: '#6A7896', haze: 0.5, keyK: 0.28, hemiK: 1.1, sunK: 0.94, contrastK: 0.97, satKeep: 0.45 },
}

// ---------------------------------------------------------------------------------------------
// The review switch ?w3dbiome=<id>[:winter]

export interface BiomeParam {
  id: BiomeId
  winter: boolean
}

export function parseBiomeParam(search: string): BiomeParam | null {
  const v = new URLSearchParams(search).get('w3dbiome')
  if (!v) return null
  const [id, mod] = v.split(':')
  if (!(BIOME_IDS as string[]).includes(id)) return null
  return { id: id as BiomeId, winter: mod === 'winter' }
}
