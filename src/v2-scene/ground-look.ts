import { paintHillside } from './hillside'
import { onTenerife } from '../shared/atmosphere'
// World v2 ground look (job J10): the colour of the ground, its season and its climate, for the cells.
//
// The v1 world builds one look per 2 km cell (the season table crossed with Europe's tuned zones or the
// biome), turns it into a GroundLook and paints every terrain vertex with terrainColor. v2 does the same
// from the same modules, over the session frame and with the grids of ground-sources.ts instead of the
// corridor sources: WorldCover fills the ground OSM left untagged, EUCROPMAP colours the fields by the
// month shown, Sentinel-2's mean colour shifts open ground a little. `stamp()` moves whenever any of it
// changes (a season, a grid landing), and the cells repaint when it does.
import * as THREE from 'three'
import { GROUND_CODE } from '../shared/mvt-classes'
import { biomeAt, type BiomeInfo, type RenderBiome } from '../shared/biome'
import { biomeLook, mixHex, type BiomeLook } from '../shared/biome-look'
import { regionalBiome } from '../shared/regional-biomes'
import { BIOME_IDS, NO_SHARES, paletteLook, worldBiome, type BiomeId, type CoverShares, type WorldBiome } from '../shared/biome-palette'
import { cropColours as cropPalette } from '../shared/crop-palette'
import { cropStage } from '../shared/crops'
import { groundOfWorldCover } from '../shared/landcover'
import { rockTintAt, type RockTint } from '../shared/rock-look'
import { applySatTint, satMeanAt, satReference, type SatRef } from '../shared/sat-tint'
import { monthForPick, seasonLook, seasonOf, seasonZone, SEASON_ZONES, SEASONS_ALL, type Season, type SeasonLook, type SeasonZone } from '../shared/season'
import { houseFamily, houseZone, type HouseZone } from '../shared/zones'
import type { LocalProjection } from '../shared/projection'
import { engineDebug, type EngineDebug } from '../engine/debug'
import { terrainColor, WC_BARE_CODE, WC_SHRUB_CODE, type GroundLook } from '../shared-scene/world-chunk'
import { ROCK, SNOW } from '../shared-scene/gouache'
import { bandWeights, paintBands, type BandColours, type FarCover } from './backdrop-bands'
import type { BuildingsEnv } from './cell-buildings'
import type { GroundData } from './ground-sources'
import { createParcelPaint, type ParcelPaint } from './ground-parcels'

/** The look cells are this wide, metres (as v1) */
const LOOK_CELL_M = 2000
/** FR1: the wood floor is the season's floor green at this share of its light, a quarter of the way to dark leaf litter */
const FLOOR_DARK = 0.62
const FLOOR_LITTER = 0.25
const LITTER = new THREE.Color('#3b2f1d')
/** Render biomes whose rock comes from the GLiM class rather than the region table (as v1) */
const ROCK_CLASS_BIOMES = new Set<RenderBiome>(['mediterranean', 'subtropical', 'oceanic', 'continental', 'boreal', 'tundra', 'savanna', 'monsoon', 'rainforest'])
const PF_TMP = new THREE.Color()
const smoothstep01 = (v: number) => {
  const t = Math.max(0, Math.min(1, v))
  return t * t * (3 - 2 * t)
}
const SAT_SEASON: Record<Season, number> = { spring: 0.85, summer: 1, autumn: 0.75, winter: 0.4 }

/** Countries with full rule sets in addition to the regional envelopes. */
const PF_COUNTRIES = new Set(['FR', 'ES', 'IT', 'GB', 'IE'])
/** PF1: the look cell is sampled on a lattice this wide for its land-cover shares */
const SHARE_LATTICE = 7
/** PF1: the blend between biomes is smoothstepped over this far, metres (coast: wider), and cached per block of this size */
const BLEND_M = 3000
const BLEND_COAST_M = 5000
const MIX_BLOCK_M = 125
/** PF1: vertically, alpine-valley becomes alpine-high around the tree line + 100 m over this far, metres */
const BAND_BLEND_M = 150

interface LookCell {
  zone: SeasonZone
  tuned: boolean
  info: BiomeInfo
  lat: number
  lng: number
  /** The cell centre (local metres), and the house zone there */
  cx: number
  cz: number
  hz: HouseZone
  rock: RockTint | null
  looks: Partial<Record<Season, BiomeLook>>
  /** PF1: the classification per season, with the data version and the altitude it was made at */
  pf: Partial<Record<Season, { wb: WorldBiome; ver: number; altKnown: boolean }>>
  shares: { ver: number; s: CoverShares } | null
  pfLooks: Map<string, BiomeLook>
  groundCache?: { season: Season; looks: Map<BiomeLook, GroundLook> }
}

/** PF1: where the camera (or a vertex) stands among the biomes: the top two and the second's share */
export interface BiomeMix {
  a: BiomeId
  b: BiomeId | null
  /** The second's share, 0..1 */
  t: number
  /** The top biome's weight in the cell it came from (the classifier's score), 0..1 */
  w: number
}

/** The ground look's review switches (EngineDebug's) */
export type GroundReview = Pick<EngineDebug, 'crops' | 'pheno' | 'sat' | 'biome' | 'place'>

export interface GroundLookOptions {
  proj: LocalProjection
  data: GroundData
  season?: Season
  /** Altitude the climate is asked at when a point has none, metres (the route's first point) */
  baseAlt?: number
  /** The review switches (?w3dsat, ?w3dcrops, ?w3dpheno, ?w3dregion, ?w3dbiome); default the world's (engineDebug) */
  review?: GroundReview
  /** PF1: the terrain height at a local point, NaN where unknown (the cell's altitude for the biome rules; the route's base altitude otherwise) */
  altAt?: (x: number, z: number) => number
}

export interface GroundLookHandle {
  readonly season: Season
  setSeason(se: Season): boolean
  /** Moves whenever a colour may have changed (season, a grid landed, the satellite reference) */
  stamp(): number
  lookAt(x: number, z: number, se?: Season): BiomeLook
  /**
   * P12: the climate of the look cell at a point for the per-tree phenology (tree-pheno.ts), the same object every call so
   * painters can memoise on it; null where phenology is out (?w3dpheno=0, tropical cells, no monthly temperatures)
   */
  climateAt(x: number, z: number): { readonly info: BiomeInfo; readonly lat: number } | null
  /** The route's first altitude, metres (the lapse reference of the monthly temperatures) */
  readonly baseAlt: number
  groundLookAt(x: number, z: number): GroundLook
  /** PF1: the top two painted biomes at a point and the second's share, blended over 3 km (2 minimum, 5 at the coast); a = 'temperate' where today's look stays */
  mixAt(x: number, z: number): BiomeMix
  /** PF1: ?w3dbiome=<id>[:winter] in effect, else null */
  forcedBiome(): { id: BiomeId; winter: boolean } | null
  /** WorldCover's ground code for untagged ground (0 in Europe's tuned zones, where OSM carries the look, and until the grid lands) */
  fillGround(x: number, z: number): number
  /** The code the far ring paints a point with: WorldCover alone, tuned zones included */
  farCode(x: number, z: number): number
  /** S8: the snow line a vertex stands under, metres: the look's line, 250 m lower on the shady side (nz = the mesh normal's z; the hemisphere flips it) */
  snowLineAt(x: number, z: number, nz: number): number
  /** The colour of a terrain vertex: OSM code (0 = untagged, then WorldCover's) at the point */
  colourAt(out: THREE.Color, alt: number, ny: number, nz: number, x: number, z: number, osmCode: number): THREE.Color
  /** The far ring's colour of a vertex (WorldCover alone) */
  farColourAt(out: THREE.Color, alt: number, ny: number, x: number, z: number): THREE.Color
  /** F5: farColourAt with the backdrop's bands over it: a dark forest band on the lower slopes, rock on steep faces, the snow cap (backdrop-bands.ts) */
  farBackdropAt(out: THREE.Color, alt: number, ny: number, x: number, z: number): THREE.Color
  /** S7b: the parcel raster filler (a farm cell's terrain material samples what it writes); null with ?w3dfields=off */
  readonly parcels: ParcelPaint | null
  env: Required<Pick<BuildingsEnv, 'zoneAt' | 'placeAt' | 'facadeAt'>>
  stats(): { cells: number; grounds: number; satRef: boolean; stamp: number; season: Season; biomes: Record<string, number> }
}

export function createGroundLook(o: GroundLookOptions): GroundLookHandle {
  const { proj, data } = o
  const rv = o.review ?? engineDebug()
  const baseAlt = o.baseAlt ?? 0
  let season: Season = o.season ?? seasonOf(new Date())
  let seasonEpoch = 0
  let satEpoch = 0
  const cropsOn = rv.crops
  const phenoOn = rv.pheno
  const satParam = rv.sat
  const satK = satParam === null ? 1 : Math.max(0, Number(satParam) || 0)

  const forced = rv.biome
  let pfEpoch = 0
  const altOf = (x: number, z: number): number => {
    const h = o.altAt?.(x, z)
    return h !== undefined && Number.isFinite(h) ? h : NaN
  }

  const lookCells = new Map<number, LookCell>()
  const cellAt = (x: number, z: number): LookCell => {
    const key = (Math.floor(x / LOOK_CELL_M) + 5000) * 10000 + (Math.floor(z / LOOK_CELL_M) + 5000)
    let c = lookCells.get(key)
    if (!c) {
      const [lng, lat] = proj.toLngLat(Math.floor(x / LOOK_CELL_M) * LOOK_CELL_M + LOOK_CELL_M / 2, Math.floor(z / LOOK_CELL_M) * LOOK_CELL_M + LOOK_CELL_M / 2)
      const hz = houseZone(lng, lat, 0)
      const info = biomeAt(lng, lat, baseAlt)
      const cx = Math.floor(x / LOOK_CELL_M) * LOOK_CELL_M + LOOK_CELL_M / 2
      const cz = Math.floor(z / LOOK_CELL_M) * LOOK_CELL_M + LOOK_CELL_M / 2
      lookCells.set(key, (c = { zone: seasonZone(hz), tuned: hz !== 'generic', info, lat, lng, cx, cz, hz, rock: null, looks: {}, pf: {}, shares: null, pfLooks: new Map() }))
      c.rock = rockTintAt(lng, lat, baseAlt, ROCK_CLASS_BIOMES.has(info.biome) ? info.rockClass : null)
    }
    return c
  }
  // PF1: the cell's land-cover shares from the WorldCover grid (a 7 x 7 lattice over the 2 km cell; `known` false where no grid reaches it)
  const sharesOf = (c: LookCell): CoverShares => {
    if (c.shares && c.shares.ver === data.version) return c.shares.s
    const n = SHARE_LATTICE
    const step = LOOK_CELL_M / n
    const cnt = new Map<number, number>()
    let seen = 0
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const cls = data.landcoverAt(c.cx - LOOK_CELL_M / 2 + (i + 0.5) * step, c.cz - LOOK_CELL_M / 2 + (j + 0.5) * step)
        if (!cls) continue
        seen++
        cnt.set(cls, (cnt.get(cls) ?? 0) + 1)
      }
    }
    const f = (cls: number) => (seen ? (cnt.get(cls) ?? 0) / seen : 0)
    const s: CoverShares = seen < n * n * 0.25 ? NO_SHARES : {
      known: true, meadow: f(30) + f(90), scrub: f(20), heath: f(100), bareRock: f(60), scree: 0, sand: 0, vineyard: 0, orchard: 0,
      farmland: f(40), residential: f(50), woodNeedle: 0, woodBroad: 0, woodMixed: f(10),
    }
    c.shares = { ver: data.version, s }
    return s
  }
  const NONE: WorldBiome = { top: ['temperate', 1], second: null }
  /** Outside the authored areas keep the climate look and skip the cover lattice. */
  const biomeOfCell = (c: LookCell, se: Season): WorldBiome => {
    if (forced) return { top: [forced.id, 1], second: null }
    if (!c.info.country) return NONE
    const hit = c.pf[se]
    // A known classification stays valid until the grid changes. A
    // missing altitude must still be retried as the DEM streams in.
    if (hit?.altKnown && hit.ver === data.version) return hit.wb
    const alt0 = altOf(c.cx, c.cz)
    const altKnown = Number.isFinite(alt0)
    if (!altKnown && hit?.ver === data.version) return hit.wb
    const altM = altKnown ? alt0 : baseAlt
    // The climate is asked at the cell's own height, so the band (tree line, snow line) is the cell's, not the route start's
    const info = altKnown && Math.abs(altM - baseAlt) > 100 ? biomeAt(c.lng, c.lat, altM) : c.info
    const regional = info.band !== 'nival' && regionalBiome(info.country, c.lng, c.lat, altM)
    const wb = !regional && !PF_COUNTRIES.has(c.info.country) ? NONE
      : worldBiome(info, sharesOf(c), houseZone(c.lng, c.lat, altM), monthForPick(se, c.lat), { lng: c.lng, lat: c.lat, altM })
    if (hit && hit.wb.top[0] !== wb.top[0]) pfEpoch++
    c.pf[se] = { wb, ver: data.version, altKnown }
    return wb
  }
  const winterForced = forced?.winter ?? false
  const pfLookOf = (c: LookCell, id: BiomeId, se: Season): BiomeLook => {
    const base = LOOKS[se][c.zone]
    if (id === 'temperate') return tunedLookOf(base, c, se)
    const key = `${id}|${se}`
    let lk = c.pfLooks.get(key)
    if (!lk) {
      const sx = winterForced ? 'winter' : se
      const month = monthForPick(se, c.lat)
      lk = paletteLook(id, sx, winterForced ? LOOKS.winter[c.zone] : base, {
        snowCover: winterForced ? 1 : c.info.snowCover[month] ?? 0,
        snowLineM: winterForced ? undefined : c.info.snowLineM[month],
        dryBeds: c.info.dryness > 0.4 && c.info.wetness[month] < 0.3,
      })
      pfSet.add(lk)
      c.pfLooks.set(key, lk)
    }
    return lk
  }
  const LOOKS = Object.fromEntries(SEASONS_ALL.map((se) => [se, Object.fromEntries(SEASON_ZONES.map((z) => [z, seasonLook(se, z)]))])) as Record<Season, Record<SeasonZone, SeasonLook>>
  const tunedLooks = new Map<SeasonLook, BiomeLook>()
  const pfSet = new WeakSet<BiomeLook>()
  /** Today's look of the cell: the tuned zone table in Europe's zones, the biome look elsewhere */
  const tunedLookOf = (base: SeasonLook, c: LookCell, se: Season): BiomeLook => {
    let lk = c.looks[se]
    if (!lk) {
      if (c.tuned) {
        lk = tunedLooks.get(base)
        if (!lk) tunedLooks.set(base, (lk = biomeLook(base, c.info, se, 0, true)))
      } else lk = biomeLook(base, c.info, se, monthForPick(se, c.lat), false)
      c.looks[se] = lk
    }
    return lk
  }
  const lookAt = (x: number, z: number, se: Season = season): BiomeLook => {
    const c = cellAt(x, z)
    const wb = biomeOfCell(c, se)
    return wb.top[0] === 'temperate' ? tunedLookOf(LOOKS[se][c.zone], c, se) : pfLookOf(c, wb.top[0], se)
  }

  const colours = new Map<string, THREE.Color>()
  const col = (hex: string): THREE.Color => {
    let c = colours.get(hex)
    if (!c) colours.set(hex, (c = new THREE.Color(hex)))
    return c
  }

  // The satellite's patchwork: how each place's Sentinel-2 colour differs from the reference (the first grid
  // to land, which stays the reference so the world does not shift as more grids come) shifts open ground
  let satRef: SatRef | null = null
  let satTried = 0
  const satAmt = (ground: number): number => (ground === GROUND_CODE.farmland ? 0.55 : ground === 0 || ground === GROUND_CODE.grass ? 0.4 : ground === GROUND_CODE.wood ? 0.3 : ground === WC_SHRUB_CODE || ground === WC_BARE_CODE ? 0.35 : 0)
  const satShift = (out: THREE.Color, x: number, z: number, ground: number) => {
    if (satK <= 0) return
    const a = satAmt(ground) * SAT_SEASON[season] * satK
    if (!a) return
    const [lng, lat] = proj.toLngLat(x, z)
    const grid = data.tintGridAt(lng, lat)
    if (!grid) return
    if (!satRef) {
      // J14: a bake fixes the reference of the whole route; every cell of a blob session shares it
      const fixed = data.fixedSatRef()
      if (fixed) {
        satRef = fixed
        satEpoch++
      }
    }
    if (!satRef) {
      // The reference is the mean of the first grid held; asked once per landing
      if (satTried === data.version) return
      satTried = data.version
      // 3000 lattice cells (not v1's 200000): the median is as steady and the build stays inside one piece
      satRef = satReference(grid, 3000)
      if (satRef) satEpoch++
      if (!satRef) return
    }
    const here = satMeanAt(grid, lng, lat)
    if (here) applySatTint(out, here, satRef, Math.min(0.9, a))
  }

  const cropGround = (x: number, z: number): readonly [THREE.Color, THREE.Color] | null => {
    if (!cropsOn) return null
    const crop = data.cropAt(x, z)
    if (!crop) return null
    const lat = cellAt(x, z).lat
    const st = cropStage(crop, monthForPick(season, lat), lat)
    if (!st) return null
    const [a, b] = cropPalette(crop, st)
    return [col(a), col(b)]
  }

  // FR1: the floor under a wood is shade and leaf litter, not a meadow: darker and browner than the season's floor green (only wood ground reads it)
  const forestFloor = (c: THREE.Color): THREE.Color => c.clone().multiplyScalar(FLOOR_DARK).lerp(LITTER, FLOOR_LITTER)

  const grounds = new Map<string, GroundLook>()
  const lookIds = new Map<SeasonLook, number>()
  const groundOfLook = (lk: BiomeLook, cell: LookCell): GroundLook => {
    // Resolution of rock, climate and palette is constant across the
    // cell. Satellite tint and crop sampling still run per vertex.
    if (cell.groundCache?.season !== season) cell.groundCache = { season, looks: new Map() }
    const cached = cell.groundCache.looks.get(lk)
    if (cached) return cached
    const rock = cell.rock
    let id = lookIds.get(lk)
    if (id === undefined) lookIds.set(lk, (id = lookIds.size))
    const climLine = cell.info.snowLineM[monthForPick(season, cell.lat)]
    const snow = lk.tuned && Number.isFinite(climLine) ? Math.round(Math.max(lk.snowLineM - 400, Math.min(lk.snowLineM + 400, climLine)) / 50) * 50 : lk.snowLineM
    const teide = onTenerife(cell.lng, cell.lat)
    const gkey = `${teide}|${id}|${rock ? rock.rock : ''}|${cell.info.rockClass === 'carbonate' ? 'c' : ''}|${snow}|${cell.lat < 0 ? 's' : ''}`
    let g = grounds.get(gkey)
    if (!g) {
      const pf = pfSet.has(lk)
      g = { teide, low: col(lk.grass.low), high: col(lk.grass.high), floor: forestFloor(col(lk.grass.floor)), fields: lk.fieldsGround.map(col), snow, snowAspect: cell.lat < 0 ? -1 : 1, sat: satShift, crop: cropGround }
      if (!lk.tuned || pf) {
        const e = lk.ground
        Object.assign(g, { scree: col(e.scree), rock: col(e.rock), screeNy: e.screeNy, rockNy: e.rockNy, mottle: col(e.mottle), mottleAmt: e.mottleAmt, bed: col(e.bed), dryBeds: lk.dryBeds })
      }
      // PF1: the palette's rock stays the paint; the regional stone (GLiM, the region boxes) pulls it 30 % so Vercors stays pale and the Écrins grey
      if (rock) Object.assign(g, pf ? { rock: col(mixHex(lk.ground.rock, rock.rock, 0.3)), scree: col(mixHex(lk.ground.scree, rock.scree, 0.3)) } : { rock: col(rock.rock), scree: col(rock.scree) })
      g.beach = col(cell.info.rockClass === 'carbonate' ? '#c9c1b0' : '#dccb9e')
      grounds.set(gkey, g)
    }
    cell.groundCache.looks.set(lk, g)
    return g
  }
  const groundLookAt = (x: number, z: number): GroundLook => groundOfLook(lookAt(x, z), cellAt(x, z))

  // PF1: the biomes around a point. Each cell near the point lays its (normalised) top two on the point with a falling weight
  // ((1 - d / W)^3: the neighbour counts half at the cell border, a few percent at the next cell's centre), W 3 km, 5 km at the coast.
  const mixBlocks = new Map<number, BiomeMix>()
  let mixEpoch = -1
  const mixAt = (x: number, z: number): BiomeMix => {
    const ep = seasonEpoch + satEpoch + data.version + pfEpoch
    if (ep !== mixEpoch) {
      mixBlocks.clear()
      mixEpoch = ep
    }
    const bx = Math.floor(x / MIX_BLOCK_M)
    const bz = Math.floor(z / MIX_BLOCK_M)
    const key = (bx + 100000) * 200000 + (bz + 100000)
    const hit = mixBlocks.get(key)
    if (hit) return hit
    const px = (bx + 0.5) * MIX_BLOCK_M
    const pz = (bz + 0.5) * MIX_BLOCK_M
    const own = biomeOfCell(cellAt(px, pz), season)
    const coastal = own.top[0] === 'med-coast' || own.top[0] === 'atlantic-green' || own.top[0] === 'chalk-coast' || cellAt(px, pz).info.coastKm <= 8
    const W = coastal ? BLEND_COAST_M : BLEND_M
    const reach = Math.ceil(W / LOOK_CELL_M)
    const acc = new Map<BiomeId, number>()
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        const c = cellAt(px + dx * LOOK_CELL_M, pz + dz * LOOK_CELL_M)
        const d = Math.hypot(c.cx - px, c.cz - pz)
        if (d >= W) continue
        const k = (1 - d / W) ** 3
        const wb = biomeOfCell(c, season)
        const w2 = wb.second ? wb.second[1] : 0
        const sum = wb.top[1] + w2
        acc.set(wb.top[0], (acc.get(wb.top[0]) ?? 0) + (k * wb.top[1]) / sum)
        if (wb.second) acc.set(wb.second[0], (acc.get(wb.second[0]) ?? 0) + (k * w2) / sum)
      }
    }
    const ranked = [...acc].sort((p, q) => q[1] - p[1])
    const total = ranked.reduce((t, e) => t + e[1], 0) || 1
    const [a, wa] = ranked[0] ?? (['temperate', 1] as [BiomeId, number])
    const second = ranked[1]
    const t = second ? second[1] / (wa + second[1]) : 0
    // Smoothstep so the middle of the border moves faster than its ends
    const tt = t * t * (3 - 2 * t)
    // w: the classifier's own score for the cell the point is in when it agrees with the blended top, else the blended share
    const m: BiomeMix = { a, b: second && tt > 0.01 ? second[0] : null, t: second ? tt : 0, w: own.top[0] === a ? own.top[1] : wa / total }
    mixBlocks.set(key, m)
    return m
  }

  // Two neighbouring biomes can each straddle the tree line. Reuse up to
  // four slots per vertex, preserving blend order and double precision.
  const ids: BiomeId[] = []
  const weights = new Float64Array(4)
  const addWeight = (n: number, id: BiomeId, weight: number) => {
    ids[n] = id
    weights[n] = weight
    return n + 1
  }
  const addBiome = (n: number, id: BiomeId, w: number, high: number) => {
    if (w <= 0) return n
    if (id !== 'alpine-valley' && id !== 'alpine-high') return addWeight(n, id, w)
    if (high < 1) n = addWeight(n, 'alpine-valley', w * (1 - high))
    if (high > 0) n = addWeight(n, 'alpine-high', w * high)
    return n
  }
  const weightsAt = (cell: LookCell, m: BiomeMix, alt: number) => {
    const high = smoothstep01((alt - (cell.info.treelineM + 100 - BAND_BLEND_M / 2)) / BAND_BLEND_M)
    const n = addBiome(0, m.a, 1 - m.t, high)
    return m.b ? addBiome(n, m.b, m.t, high) : n
  }
  const colourOf = (out: THREE.Color, alt: number, ny: number, nz: number, x: number, z: number, osmCode: number, far: boolean, bands = false): THREE.Color => {
    const m = mixAt(x, z)
    const cell = cellAt(x, z)
    const plain = m.a === 'temperate' && !m.b
    const n = plain && !bands ? 1 : weightsAt(cell, m, alt)
    let meadow = true
    let sum = 0
    for (let i = 0; i < n; i++) {
      const lk = plain ? lookAt(x, z) : pfLookOf(cell, ids[i], season)
      const code = osmCode || codeOf(x, z, lk, far)
      if (code !== 0 && code !== GROUND_CODE.grass && code !== WC_SHRUB_CODE) meadow = false
      const c = terrainColor(n === 1 ? out : PF_TMP, groundOfLook(lk, cell), alt, ny, x, z, code, nz)
      if (n === 1) break
      if (i === 0) out.setRGB(0, 0, 0)
      const w = weights[i]
      out.r += c.r * w
      out.g += c.g * w
      out.b += c.b * w
      sum += w
    }
    if (n > 1) out.multiplyScalar(1 / sum)
    if (meadow && ny > .72) {
      const slope = smoothstep01((ny - .72) / .16)
      const woodland = smoothstep01((cell.info.treelineM - alt) / 180)
      paintHillside(out, x, z, slope * woodland, plain && season === 'summer')
    }
    if (bands) applyBands(out, cell, n, x, z, alt, ny)
    return out
  }

  const codeOf = (x: number, z: number, lk: BiomeLook, tunedToo: boolean): number => {
    const cls = data.landcoverAt(x, z)
    if (!cls) return 0
    if (lk.tuned && !tunedToo) return 0
    switch (groundOfWorldCover(cls, lk.desert)) {
      case 'wood': return GROUND_CODE.wood
      case 'scrub': return WC_SHRUB_CODE
      case 'grass': case 'wetland': return lk.desert ? WC_SHRUB_CODE : GROUND_CODE.grass
      case 'farmland': return lk.desert ? WC_SHRUB_CODE : GROUND_CODE.farmland
      case 'residential': return GROUND_CODE.residential
      case 'bare': return WC_BARE_CODE
      case 'ice': return GROUND_CODE.ice
      default: return 0
    }
  }
  const fillGround = (x: number, z: number): number => codeOf(x, z, lookAt(x, z), false)
  const farCode = (x: number, z: number): number => codeOf(x, z, lookAt(x, z), true)

  // F5: the backdrop's bands on the far colour, with the palette rows of the biomes around the point (the crown tone, the rock row, the cell's snow line)
  const DRY_BIOMES = new Set<BiomeId>(['garrigue', 'med-coast', 'meseta', 'canary-volcanic', 'lavender', 'tuscan-hills'])
  const BAND_C = { forest: new THREE.Color(), rock: new THREE.Color(), snow: SNOW } satisfies BandColours
  // The backdrop uses the same weights as the terrain directly below it.
  const applyBands = (out: THREE.Color, cell: LookCell, n: number, x: number, z: number, alt: number, ny: number) => {
    const cls = data.landcoverAt(x, z)
    BAND_C.forest.setRGB(0, 0, 0)
    BAND_C.rock.setRGB(0, 0, 0)
    let snowLine = 0
    let sum = 0
    let dry = false
    let top = 0
    let cover: FarCover = 'unknown'
    for (let i = 0; i < n; i++) {
      const id = ids[i], w = weights[i]
      const lk = pfLookOf(cell, id, season)
      const g = groundOfLook(lk, cell)
      const crown = col(lk.canopy.conifer[0] ?? '#3E6B4E')
      BAND_C.forest.r += crown.r * w
      BAND_C.forest.g += crown.g * w
      BAND_C.forest.b += crown.b * w
      const rk = g.rock ?? ROCK
      BAND_C.rock.r += rk.r * w
      BAND_C.rock.g += rk.g * w
      BAND_C.rock.b += rk.b * w
      snowLine += g.snow * w
      sum += w
      if (w > top) {
        top = w
        dry = DRY_BIOMES.has(id)
        if (cls) cover = groundOfWorldCover(cls, lk.desert) === 'wood' ? 'wood' : 'open'
      }
    }
    if (sum <= 0) return out
    const inv = 1 / sum
    BAND_C.forest.multiplyScalar(inv)
    BAND_C.rock.multiplyScalar(inv)
    paintBands(out, bandWeights({ alt, ny, treelineM: cell.info.treelineM, snowLineM: snowLine * inv, cover, dry }), BAND_C)
    return out
  }

  const review = rv.place
  const zoneAt = (lng: number, lat: number, alt: number): HouseZone => {
    if (review) return houseFamily(lng, lat, alt, { ...review, country: null })
    const b = biomeAt(lng, lat, alt)
    return houseFamily(lng, lat, alt, b.source === 'window' ? b : null)
  }
  const placeAt = (x: number, z: number, alt: number) => {
    if (review) return review
    const [lng, lat] = proj.toLngLat(x, z)
    const b = biomeAt(lng, lat, alt)
    return { region: b.region, biome: b.biome, dryness: b.dryness }
  }

  // S4: the painted biome row and the country of a point, for the facade style of a building (lib/world3d/facade-rules.ts)
  const facadeAt = (x: number, z: number) => ({ biome: mixAt(x, z).a as string, country: cellAt(x, z).info.country ?? null })

  // S7: each farmland parcel its own tone, through the biome row and the season (ground-parcels.ts)
  const parcels = engineDebug().fieldsOff
    ? null
    : createParcelPaint({ mixAt, season: () => season, cropsActive: () => cropsOn, crop: cropGround, fieldsOf: (id, x, z) => { const c = cellAt(x, z); return groundOfLook(id === 'temperate' ? tunedLookOf(LOOKS[season][c.zone], c, season) : pfLookOf(c, id, season), c).fields } })
  const handle: GroundLookHandle = {
    get season() {
      return season
    },
    setSeason: (se) => {
      if (se === season) return false
      season = se
      seasonEpoch++
      return true
    },
    stamp: () => seasonEpoch + satEpoch + data.version + pfEpoch,
    lookAt,
    climateAt: (x, z) => {
      if (!phenoOn) return null
      const c = cellAt(x, z)
      return c.info.tropical || !c.info.tempC?.length ? null : c
    },
    baseAlt,
    groundLookAt,
    fillGround,
    farCode,
    mixAt,
    forcedBiome: () => forced,
    snowLineAt: (x, z, nz) => {
      const g = groundLookAt(x, z)
      return g.snow - 250 * Math.max(0, Math.min(1, (-nz * (g.snowAspect ?? 1)) / 0.45))
    },
    colourAt: (out, alt, ny, nz, x, z, osmCode) => colourOf(out, alt, ny, nz, x, z, osmCode, false),
    farColourAt: (out, alt, ny, x, z) => colourOf(out, alt, ny, 0, x, z, 0, true),
    farBackdropAt: (out, alt, ny, x, z) => colourOf(out, alt, ny, 0, x, z, 0, true, true),
    parcels,
    env: { zoneAt, placeAt, facadeAt },
    stats: () => {
      const biomes: Record<string, number> = {}
      for (const id of BIOME_IDS) biomes[id] = 0
      for (const c of lookCells.values()) {
        const b = c.pf[season]?.wb.top[0] ?? 'temperate'
        biomes[b] = (biomes[b] ?? 0) + 1
      }
      return { cells: lookCells.size, grounds: grounds.size, satRef: !!satRef, stamp: seasonEpoch + satEpoch + data.version + pfEpoch, season, biomes }
    },
  }
  return handle
}
