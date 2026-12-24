// World v2 trees (job J11), pure: where a cell's trees stand and which species they are.
//
// The species and the odds come from the ground the cell already has: the J10 WorldCover class
// (forest, shrub, grass, crop, built, bare, snow, water, wetland, mangrove, moss) over the cell's own OSM class
// raster (wood, grass, farmland, residential, ...), then the region (trees.ts: house zone, biome, altitude band)
// and the Copernicus leaf type where it knows. A tree stands only where the J9 clearance rule lets it (no crown
// over any carriageway or bridge deck of the cell, whatever the road's height) and the J8 water registry lets it
// (not in the water, not on the 6 m shore easing; willows, poplars and mangroves may keep their feet wet closer).
//
// Three kinds of tree: verge trees along every profiled road line, rows (Lombardy and Flanders poplars) and the
// woods. Each site is `full` (a real instanced tree) or a card (an impostor, 2 triangles) by distance to a road,
// under a cap per cell, so the triangle budget is a number and not a hope.
import { canopyScale, CONE_CROWNS, SPECIES, forestMix, pickSpecies, scrubMix, treeRows, type LeafType, type Species, type TreeRegion } from '../shared/trees'
import type { Rect } from '../shared/buildings'
import { STRIP_HALF_M } from './cell-terrain'
import { RIVER_MARGIN_M, type WaterProbe } from './cell-placement'
import { SHORE_EASE_M } from './water-carve'
import type { ProfileClass } from './road-profile'

/** OSM class raster codes (mvt-classes GROUND_CODE, BUILDING_CODE) */
const OSM_GRASS = 1
const OSM_FARM = 2
const OSM_WOOD = 3
const OSM_ROCK = 4
const OSM_RESIDENTIAL = 5
const OSM_SAND = 6
const OSM_ICE = 7
const OSM_WATER = 8
const OSM_BUILDING = 9

/** WorldCover classes (ground-sources landcoverAt) */
export const WC = { tree: 10, shrub: 20, grass: 30, crop: 40, built: 50, bare: 60, snow: 70, water: 80, wetland: 90, mangrove: 95, moss: 100 } as const

/** What a candidate spot is, to the trees */
export type Cover = 'forest' | 'scrub' | 'wetland' | 'mangrove' | 'open' | 'none'

/**
 * The tree cover of a spot: the OSM raster says wood where the vector tile does (the best outline), the WorldCover
 * class fills in where it does not (a wood the tile lacks, shrub, a marsh); water, buildings, rock, ice, snow and
 * bare ground take none whatever the other says
 */
export function coverOf(osm: number, wc: number): Cover {
  if (osm === OSM_WATER || osm === OSM_BUILDING || osm === OSM_ROCK || osm === OSM_ICE) return 'none'
  if (wc === WC.water || wc === WC.snow || wc === WC.bare) return 'none'
  if (osm === OSM_WOOD) return 'forest'
  if (wc === WC.mangrove) return 'mangrove'
  if (wc === WC.wetland) return 'wetland'
  if (wc === WC.tree) return osm === OSM_RESIDENTIAL ? 'open' : 'forest'
  if (wc === WC.shrub || wc === WC.moss) return 'scrub'
  if (osm === OSM_SAND && wc === 0) return 'none'
  return 'open'
}

/**
 * The chance a spot of this cover keeps a tree candidate (v1 keepOdds, over WorldCover): woods nearly full,
 * shrub and marsh sparse, grass and crops single trees, nothing on the rest. `scrubby` regions (Mediterranean,
 * dry) keep more on open grass
 */
export function keepOdds(cover: Cover, osm: number, wc: number, scrubby: boolean, osmOk: boolean): number {
  switch (cover) {
    case 'forest':
      return osm === OSM_WOOD ? 0.95 : 0.85
    case 'mangrove':
      return 0.7
    case 'wetland':
      return 0.35
    case 'scrub':
      return scrubby ? 0.5 : 0.22
    case 'open':
      if (wc === WC.built || osm === OSM_RESIDENTIAL) return 0.03
      if (wc === WC.crop || osm === OSM_FARM) return 0.03
      if (osm === OSM_GRASS || wc === WC.grass) return scrubby ? 0.14 : 0.05
      return osm === 0 && wc === 0 ? (osmOk ? (scrubby ? 0.06 : 0.015) : 0.25) : 0.02
    default:
      return 0
  }
}

/** The species of one tree at a spot, or null (nothing grows there) */
export function speciesFor(cover: Cover, region: TreeRegion, altM: number, r: number, leaf?: LeafType | ''): Species | null {
  switch (cover) {
    case 'none':
      return null
    case 'forest':
      return pickSpecies(region, altM, r, 'forest', leaf || undefined)
    case 'scrub':
      return scrubMix(region) ? pickSpecies(region, altM, r, 'scrub') : pickSpecies(region, altM, r, 'forest', leaf || undefined)
    case 'mangrove':
      return 'tropical'
    case 'wetland':
      if (region === 'rainforest' || region === 'monsoon' || region === 'savanna-tropics') return r < 0.5 ? 'palm' : 'tropical'
      return r < 0.55 ? 'willow' : 'poplar'
    default:
      return pickSpecies(region, altM, r, 'roadside')
  }
}

/** Wet feet: these stand close to the water */
export function isWetSpecies(sp: Species): boolean {
  return sp === 'willow' || sp === 'poplar' || sp === 'tropical' || sp === 'palm' || sp === 'tamarisk'
}

/** Metres from the water a tree of this species needs: the 6 m shore easing, less for the wet species */
export function shoreClearM(sp: Species): number {
  return isWetSpecies(sp) ? 1.5 : SHORE_EASE_M
}

/**
 * Does the tree stand in water or on its shore? Still water (lake, sea) at the foot or within the shore
 * clearance in four directions; a river within its half width, the margin and the crown's reach. Cheap reject
 * first (no water anywhere near)
 */
export function treeWaterBlocked(reg: WaterProbe, x: number, z: number, sp: Species, scale: number): boolean {
  const ease = shoreClearM(sp)
  const crown = isWetSpecies(sp) ? 0 : SPECIES[sp].crownR * scale * 0.5
  const reach = Math.max(ease, 40)
  if (!reg.anyWaterIn(x - reach, z - reach, x + reach, z + reach)) return false
  if (reg.waterAt(x, z, true)?.still) return true
  const e = ease + crown * 0.5
  for (const [dx, dz] of DIRS) if (reg.waterAt(x + dx * e, z + dz * e, true)?.still) return true
  const r = reg.riverNear(x, z, 40)
  return r !== null && r.d <= r.half + RIVER_MARGIN_M + crown
}
const DIRS: ReadonlyArray<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7]]

/** A 0..1 hash of two numbers: the same spot always draws the same, whatever order cells build in */
export function hash01(a: number, b: number): number {
  const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453
  return h - Math.floor(h)
}

/** mulberry32: a seeded 0..1 stream */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface TreeSite {
  x: number
  /** Ground height, the tree's foot sits 0.3 m below */
  y: number
  z: number
  s: number
  rot: number
  /** A second 0..1 draw (colour variation, bare crowns) */
  k: number
  sp: Species
  /** A real instanced tree (else a card) */
  full: boolean
  /** F3: the grove it stands in (ids count from 1 per cell); absent for a single tree */
  g?: number
}

export interface Bounds {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** What the placement reads of the world (the builder wires these to the cell's data) */
export interface FloraProbes {
  bounds: Bounds
  /** The tree region at a point (cached per 2 km by the caller) */
  region(x: number, z: number): TreeRegion
  /** The cell's OSM class raster code, 0 where unknown */
  osmCode(x: number, z: number): number
  /** The J10 WorldCover class, 0 before the grids land */
  wcAt(x: number, z: number): number
  leafAt(x: number, z: number): LeafType | ''
  osmOk: boolean
  groundY(x: number, z: number): number
  /** Distance to the nearest road edge, metres (negative on the road); Infinity when the cell has no roads */
  roadDist(x: number, z: number): number
  /** The J9 rule: does a crown (x z, height range, radius) reach any carriageway or deck */
  hit(x: number, yLow: number, yHigh: number, z: number, r: number): boolean
  water: WaterProbe | null
  /** The point belongs to this cell (a tile's own) */
  owns(x: number, z: number): boolean
  /** The look's tree share at a point (biome desert / prairie), 1 = all */
  treeShare?(x: number, z: number): number
  /** Preserve views of landmarks from the road while retaining low planting. */
  bareSummit?(x: number, z: number, alt: number): boolean
  keepLow?(x: number, z: number, roadM: number): boolean
  /** House footprints already standing: true = blocked */
  blocked?(x: number, z: number, r: number): boolean
  /** Points on the road lines, to bias the candidates towards where the eye is */
  anchors: ReadonlyArray<readonly [number, number]>
}

/** A profiled road line as the verge placer reads it */
export interface VergeLine {
  id: number
  cls: ProfileClass
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  kind: ArrayLike<string>
  /** J13b: the route itself over a stretch with no road (a path across a hill): only the rider's verge pass reads it */
  gap?: boolean
}

export interface FloraOptions {
  /** Full instanced trees per cell, cards per cell */
  fullCap: number
  cardCap: number
  /** A candidate this close to a road (edge) is a full tree, within MID_M it is one with odds, beyond a card */
  nearM: number
  /** Share of the verge / row caps (the detail tier's tree density) */
  density: number
  seed: number
  /** Time per piece (ms) and the clock */
  pieceMs?: number
  now?: () => number
  /**
   * J13b: verge trees along the rider's road first, ahead of every other full tree: the stretches of the lines within
   * `maxM` of the route try a tree roughly every `spacingM` with gaps between groups, up to `cap` of the full trees
   */
  route?: { dist: (x: number, z: number) => number; maxM: number; spacingM: number; cap: number }
  /**
   * J13b pass 3: what one full tree of a species counts against `fullCap` and `route.cap`, in full trees (its triangles over the
   * flat price the caps were set with): a 34-triangle spruce is not a 220-triangle oak. Default 1
   */
  weight?: (sp: Species) => number
  /**
   * FR1: the rider's road runs through a wood. `dist` is the metres to the route; `full` (weighted like fullCap, and counted inside it)
   * and `cards` (inside cardCap) are the fill the stretch is granted: full trees from the verge band out to FOREST_BAND_M, then cards out
   * to FOREST_CARD_M, a card standing as near as FOREST_CARD_MIN_ROAD_M to a road, so the trunks close ranks and the canopy closes behind them
   */
  forest?: { dist: (x: number, z: number) => number; full: number; cards: number }
  /** Small gardens by standing houses. Only the inner ring has footprint clearance. */
  gardens?: { houses: readonly { rect: Rect }[]; cap: number }
  /** Coherent meadow patches shared with terrain paint. Only detailed cells have full clearance data. */
  hillside?: (x: number, z: number) => number
  /** Group distant silhouettes into stands across mountainous cells. */
  mountain?: boolean
  shoreAnchors?: readonly [number, number][]
  /** F3: open-ground trees stand in groves (default on); false = today's lone trees (?w3dgroves=off) */
  groves?: boolean
}

/** F3: share of the accepted open-ground candidates that stay a lone tree */
export const GROVE_SINGLE_SHARE = 1 / 6
/** F3: a grove spreads its trees over a radius of 7-15 m from its centre (15-30 m across) */
export const GROVE_RADIUS_M: readonly [number, number] = [7, 15]
/** F3: trees of one grove stand at least this far apart (metres) */
export const GROVE_MIN_GAP_M = 3.2

/** Trees per grove by region: spruce groves in the Alps are the biggest, dehesa and umbrella-pine dots the smallest and most often alone */
export function groveProfile(region: TreeRegion): { size: readonly [number, number]; single: number } {
  switch (region) {
    case 'alps':
    case 'jura':
      return { size: [5, 9], single: GROVE_SINGLE_SHARE }
    case 'spain':
      return { size: [3, 5], single: 0.4 }
    case 'med':
    case 'med-world':
      return { size: [3, 5], single: 0.3 }
    default:
      return { size: [3, 7], single: GROVE_SINGLE_SHARE }
  }
}

/** The second species of a grove: one more roll of the same family (needles or broad leaf), else the first again */
function neighbourSpecies(sp: Species, roll: () => Species | null): Species {
  for (let i = 0; i < 4; i++) {
    const o = roll()
    if (o && o !== sp && SPECIES[o].needles === SPECIES[sp].needles) return o
  }
  return sp
}

const MID_M = 400
/** Share of the rider's verge spots that try a tree (J13b) */
const ROUTE_KEEP = 0.9
/** FR1: share of the wood fill's grid spots that keep a full tree */
const FOREST_KEEP = 0.92
/** A lowland wood of the Jura with no OSM leaf type is the Forêt de Chaux kind: oak, beech, hornbeam (no spruce stands in it) */
const woodLeaf = (p: { region: (x: number, z: number) => TreeRegion; leafAt: (x: number, z: number) => LeafType | '' }, x: number, z: number, y: number): LeafType | '' => p.leafAt(x, z) || (p.region(x, z) === 'jura' && y < 500 ? 'broadleaved' : '')
/** A route verge spot that finds its first offset taken (road, house, wall) tries these further out, metres */
const ROUTE_TREE_EXTRA_M = [0, 3.5, 7, 11]
/** A card (a flat silhouette) never stands nearer than this to a road edge: beside the road it reads as a pyramid (J13) */
export const CARD_MIN_ROAD_M = 28
/** FR1: in a wood a card may stand this near a road edge (full trees stand in front of it) */
export const FOREST_CARD_MIN_ROAD_M = 10
/** FR1: the fill band of full trees off the route, metres (the route pass fills the first ~20 m) */
export const FOREST_BAND_M = 52
/** FR1: the fill starts this far beyond the road strip's edge (the route pass's own trees stand before it) */
export const FOREST_INNER_M = 12
/** FR1: grid spacing of the full fill and of the cards, metres */
export const FOREST_STEP_M = 7
export const FOREST_CARD_STEP_M = 11
/** FR1: cards close the canopy out to this far from the route (the first 300 m matter most) */
export const FOREST_CARD_M = 300
/** FR1: cards start this far from the route (the full band stands before it) */
const FOREST_CARD_FROM_M = 26
/** Highest a tree stands (v1: alt > 2100 - rand * 150) */
const TREE_LINE_M = 2100
/** Verges and rows stop here (v1 1900) */
const VERGE_LINE_M = 1900
/** The least slope normal.y a tree takes (v1 0.78) */
const MIN_NY = 0.78

export interface FloraStats {
  gardens?: number
  /** F3: groves laid on open ground */
  groves?: number
  full: number
  cards: number
  verge: number
  rows: number
  tries: number
  rejected: Record<string, number>
  /** Full trees the rider's road pass placed (J13b) */
  route?: number
  /** FR1: full trees and cards the wood fill placed */
  fill?: number
  fillCards?: number
}

const ALT_JITTER = 150

/** Tall trees can arch over a road only if their lowest branches clear it. */
export function clearR(sp: Species, scale: number): number {
  const h = SPECIES[sp].height * scale
  return !CONE_CROWNS.has(sp) && h * 0.4 > 4.4 ? 0.4 : SPECIES[sp].crownR * scale
}

function slopeOk(p: FloraProbes, x: number, z: number): boolean {
  const e = 3
  const dx = (p.groundY(x + e, z) - p.groundY(x - e, z)) / (2 * e)
  const dz = (p.groundY(x, z + e) - p.groundY(x, z - e)) / (2 * e)
  return 1 / Math.hypot(dx, 1, dz) >= MIN_NY
}

/** Everything a tree of this species and size needs of a spot, after the cover is decided */
function standOk(p: FloraProbes, x: number, y: number, z: number, sp: Species, sc: number, rej: Record<string, number>, card = false): boolean {
  const info = SPECIES[sp]
  // A card spreads its base (the whole crown width) over the ground: the trunk-only radius of a tall tree does not hold
  const r = card ? Math.max(clearR(sp, sc), info.crownR * sc * 1.2) : clearR(sp, sc)
  const roadM = p.roadDist(x, z)
  if (y > 1600 && info.height * sc > 2.5 && p.bareSummit?.(x, z, y)) return no(rej, 'summit')
  if (info.height * sc > 2.5 && p.keepLow?.(x, z, roadM)) return no(rej, 'church')
  if (roadM < info.crownR * sc * 0.6) return no(rej, 'road')
  if (p.hit(x, y - 0.3, y + Math.min(info.height * sc, 4), z, r + 0.3)) return no(rej, 'clear')
  // A crown reaches over a road on the slope above (a hairpin): the upper part against the same corridors
  const top = info.height * sc
  if (top > 4.5 && p.hit(x, y + 3.5, y + top, z, info.crownR * sc + 0.3)) return no(rej, 'clear')
  if (p.water && treeWaterBlocked(p.water, x, z, sp, sc)) return no(rej, 'water')
  if (p.blocked?.(x, z, info.crownR * sc)) return no(rej, 'house')
  return true
}
function no(rej: Record<string, number>, why: string): false {
  rej[why] = (rej[why] ?? 0) + 1
  return false
}

/**
 * Place a cell's trees in pieces: verge trees along the road lines first (the lane the eye follows), then rows,
 * then the woods and open-ground singles biased towards the roads. `lines` is empty for an R1 cell (no full trees
 * there: fullCap 0)
 */
export function* placeTrees(p: FloraProbes, lines: readonly VergeLine[], o: FloraOptions): Generator<void, { sites: TreeSite[]; stats: FloraStats }> {
  const now = o.now ?? (() => performance.now())
  const pieceMs = o.pieceMs ?? 5
  const rand = rng(o.seed)
  const sites: TreeSite[] = []
  const stats: FloraStats = { full: 0, cards: 0, verge: 0, rows: 0, tries: 0, rejected: {} }
  const rej = stats.rejected
  let mark = now()
  const slice = function* (): Generator<void> {
    if (now() - mark > pieceMs) {
      yield
      mark = now()
    }
  }
  const { bounds: b } = p
  const inside = (x: number, z: number) => x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ && p.owns(x, z)
  // The caps count weighted full trees (o.weight); stats.full stays the count
  let fullW = 0
  let routeW = 0
  const add = (x: number, y: number, z: number, sp: Species, s: number, rot: number, k: number, full: boolean, g?: number) => {
    sites.push(g === undefined ? { x, y, z, s, rot, k, sp, full } : { x, y, z, s, rot, k, sp, full, g })
    if (full) {
      stats.full++
      const w = o.weight ? o.weight(sp) : 1
      fullW += w
      return w
    }
    stats.cards++
    return 0
  }
  const cover = (x: number, z: number) => {
    const osm = p.osmCode(x, z)
    const wc = p.wcAt(x, z)
    return { osm, wc, cover: coverOf(osm, wc) }
  }
  const thinned = (x: number, z: number) => {
    const share = p.treeShare?.(x, z) ?? 1
    return share < 1 && hash01(x * 0.1731, z * 0.2917) > share
  }

  // ---------- J13b: the rider's road first, so the trees the rider passes never lose to a side street's ----------
  const route = o.route
  const onRoute = route ? (x: number, z: number) => route.dist(x, z) <= route.maxM : () => false
  if (route && o.fullCap > 0 && route.cap > 0) {
    stats.route = 0
    const rr: Record<string, number> = {}
    const cap = Math.min(route.cap, o.fullCap)
    // The spots first, then nearest the route first: the route's own line before the side streets that touch it
    const spots: Array<{ x: number; z: number; ux: number; uz: number; half: number; h: number; side: number; d: number }> = []
    for (const ln of lines) {
      if (ln.cls === 'path' && !ln.gap) continue
      const n = Math.min(ln.sx.length, ln.sz.length)
      if (n < 2) continue
      const half = STRIP_HALF_M[ln.cls]
      const phase = 6 + Math.abs(ln.id % 5) * 4
      let acc = phase
      for (let i = 1; i < n; i++) {
        const ax = ln.sx[i - 1]
        const az = ln.sz[i - 1]
        const dx = ln.sx[i] - ax
        const dz = ln.sz[i] - az
        const seg = Math.hypot(dx, dz)
        if (seg < 1e-6) continue
        if (ln.kind[i] !== 'ground' || ln.kind[i - 1] !== 'ground') {
          acc = phase
          continue
        }
        while (acc < seg) {
          const t = acc / seg
          const qx = ax + dx * t
          const qz = az + dz * t
          // Keep the walk independent of cell bounds and placement rejections. Loose
          // groups and clearings replace the regular avenue along a dense ride.
          acc += route.spacingM * (0.72 + 0.6 * hash01(qx + 17, qz))
          if (!inside(qx, qz)) continue
          const grove = hash01(Math.floor(qx / 39), Math.floor(qz / 39) + 0.5)
          const keep = route.spacingM < 10 && grove < 0.29 ? 0.22 : ROUTE_KEEP
          if (hash01(qx, qz + 11) > keep) continue
          const h = hash01(qx + 3, qz - 7)
          const d = route.dist(qx, qz)
          if (d > route.maxM) continue
          // The order: 15 m bands off the route, shuffled inside a band so a cap cut thins the whole road evenly, not its far end
          spots.push({ x: qx, z: qz, ux: dx / seg, uz: dz / seg, half, h, side: hash01(qz, qx) < 0.5 ? 1 : -1, d: Math.floor(d / 15) + hash01(qx * 0.37, qz * 0.71) })
        }
        acc -= seg
        yield* slice()
      }
    }
    spots.sort((p1, p2) => p1.d - p2.d)
    for (const q of spots) {
      if (routeW >= cap || fullW >= o.fullCap) break
      yield* slice()
      const { h } = q
      const sp = pickSpecies(p.region(q.x, q.z), p.groundY(q.x, q.z), h, 'roadside')
      const sc = 0.72 + hash01(q.z + 31, q.x) * 0.56
      const setback = hash01(q.x, q.z - 13)
      const off = q.half + SPECIES[sp].crownR * sc + 0.8 + setback * setback * 12
      // Its side first, the other when that one is a house, a side road or a wall; each side tries further out when the first spot is
      // on a sidewalk, a cycleway or the other carriageway of a boulevard (J13b pass 2: Paris km 0.7 lost every tree to 'road')
      let placedHere = false
      for (const extra of ROUTE_TREE_EXTRA_M) {
        for (const side of [q.side, -q.side]) {
          stats.tries++
          const o2 = off + extra
          const x = q.x - q.uz * o2 * side
          const z = q.z + q.ux * o2 * side
          if (!inside(x, z) || thinned(x, z)) {
            no(rr, 'thin')
            continue
          }
          if (cover(x, z).cover === 'none') {
            no(rr, 'cover')
            continue
          }
          const y = p.groundY(x, z)
          if (y > VERGE_LINE_M || !slopeOk(p, x, z)) {
            no(rr, 'slope')
            continue
          }
          if (!standOk(p, x, y, z, sp, sc, rr)) continue
          routeW += add(x, y, z, sp, sc, hash01(z, x) * 6.28, hash01(x, z), true)
          stats.route++
          placedHere = true
          break
        }
        if (placedHere) break
      }
    }
    for (const [k, v] of Object.entries(rr)) rej[`route.${k}`] = v
    yield* slice()
  }

  // ---------- FR1: a wooded stretch of the rider's road reads as a forest: full trunks past the verge band, cards to close the canopy ----------
  const forest = o.forest
  if (forest && forest.full > 0 && o.fullCap > 0) {
    stats.fill = 0
    const fr: Record<string, number> = {}
    const cands: Array<{ x: number; z: number; key: number; h: number }> = []
    for (const ln of lines) {
      if (ln.cls === 'path' && !ln.gap) continue
      const n = Math.min(ln.sx.length, ln.sz.length)
      if (n < 2) continue
      const half = STRIP_HALF_M[ln.cls]
      const phase = Math.abs(ln.id % 5) * 1.7
      let acc = phase
      for (let i = 1; i < n; i++) {
        const ax = ln.sx[i - 1]
        const az = ln.sz[i - 1]
        const dx = ln.sx[i] - ax
        const dz = ln.sz[i] - az
        const seg = Math.hypot(dx, dz)
        if (seg < 1e-6) continue
        if (ln.kind[i] !== 'ground' || ln.kind[i - 1] !== 'ground') {
          acc = phase
          continue
        }
        const ux = dx / seg
        const uz = dz / seg
        while (acc < seg) {
          const qx = ax + ux * acc
          const qz = az + uz * acc
          acc += FOREST_STEP_M
          if (forest.dist(qx, qz) > FOREST_BAND_M + half) continue
          for (const side of [1, -1]) {
            for (let off = half + FOREST_INNER_M; off <= FOREST_BAND_M + half; off += FOREST_STEP_M) {
              const h = hash01(qx * 0.73 + off, qz * 0.41 + side)
              const o2 = off + (h - 0.5) * FOREST_STEP_M * 0.9
              const al = (hash01(qz * 1.3 + off, qx * 0.59 + side) - 0.5) * FOREST_STEP_M * 0.9
              const x = qx - uz * o2 * side + ux * al
              const z = qz + ux * o2 * side + uz * al
              if (!inside(x, z)) continue
              const d = forest.dist(x, z)
              if (d > FOREST_BAND_M) continue
              // Nearest first, shuffled inside a 12 m band, so a cap cut thins the far end of the band and not a stretch of the road
              cands.push({ x, z, key: Math.floor(d / 12) + hash01(x * 0.37, z * 0.71), h })
            }
          }
        }
        acc -= seg
        yield* slice()
      }
    }
    cands.sort((c1, c2) => c1.key - c2.key)
    let fw = 0
    for (const c of cands) {
      if (fw >= forest.full || fullW >= o.fullCap) break
      yield* slice()
      stats.tries++
      if (c.h > FOREST_KEEP || thinned(c.x, c.z)) continue
      const cv = cover(c.x, c.z)
      if (cv.cover !== 'forest') {
        no(fr, 'cover')
        continue
      }
      const y = p.groundY(c.x, c.z)
      if (y > VERGE_LINE_M || !slopeOk(p, c.x, c.z)) {
        no(fr, 'slope')
        continue
      }
      const sp = speciesFor('forest', p.region(c.x, c.z), y, hash01(c.x * 1.7, c.z * 2.3), woodLeaf(p, c.x, c.z, y))
      if (!sp) continue
      const sc = canopyScale(c.x, c.z) * (0.8 + hash01(c.z * 0.91, c.x * 1.13) * 0.6)
      if (!standOk(p, c.x, y, c.z, sp, sc, fr)) continue
      fw += add(c.x, y, c.z, sp, sc, hash01(c.x, c.z) * 6.28, hash01(c.x + 1, c.z), true)
      stats.fill++
    }
    for (const [k, v] of Object.entries(fr)) rej[`fill.${k}`] = v
    yield* slice()
  }
  // The cards behind the band: a jittered grid out to FOREST_CARD_M, nearest first (the cap thins the far end)
  if (forest && forest.cards > 0 && o.cardCap > 0) {
    stats.fillCards = 0
    const fr: Record<string, number> = {}
    const cands: Array<{ x: number; z: number; key: number }> = []
    const step = FOREST_CARD_STEP_M
    for (let gx = Math.ceil(b.minX / step); gx * step < b.maxX; gx++) {
      for (let gz = Math.ceil(b.minZ / step); gz * step < b.maxZ; gz++) {
        const x = gx * step + (hash01(gx * 3.1, gz * 1.7) - 0.5) * step * 0.9
        const z = gz * step + (hash01(gx * 1.3, gz * 4.9) - 0.5) * step * 0.9
        if (!inside(x, z)) continue
        const d = forest.dist(x, z)
        if (d < FOREST_CARD_FROM_M || d > FOREST_CARD_M) continue
        cands.push({ x, z, key: Math.floor(d / 20) + hash01(x * 0.29, z * 0.83) })
      }
      if (gx % 8 === 0) yield* slice()
    }
    cands.sort((c1, c2) => c1.key - c2.key)
    for (const c of cands) {
      if (stats.fillCards >= forest.cards || stats.cards >= o.cardCap) break
      yield* slice()
      stats.tries++
      if (thinned(c.x, c.z)) continue
      const cv = cover(c.x, c.z)
      if (cv.cover !== 'forest') {
        no(fr, 'cover')
        continue
      }
      if (p.roadDist(c.x, c.z) < FOREST_CARD_MIN_ROAD_M) {
        no(fr, 'road')
        continue
      }
      const y = p.groundY(c.x, c.z)
      if (y > TREE_LINE_M || !slopeOk(p, c.x, c.z)) {
        no(fr, 'slope')
        continue
      }
      const sp = speciesFor('forest', p.region(c.x, c.z), y, hash01(c.x * 2.1, c.z * 1.9), woodLeaf(p, c.x, c.z, y))
      if (!sp) continue
      const sc = canopyScale(c.x, c.z) * (0.8 + hash01(c.z * 0.77, c.x * 1.21) * 0.6)
      if (!standOk(p, c.x, y, c.z, sp, sc, fr, true)) continue
      add(c.x, y, c.z, sp, sc, hash01(c.z, c.x) * 6.28, hash01(c.x + 2, c.z), false)
      stats.fillCards++
    }
    for (const [k, v] of Object.entries(fr)) rej[`fillCards.${k}`] = v
    yield* slice()
  }

  // ---------- verge trees: single trees along the side roads and the main road (not paths, not bridges or tunnels) ----------
  const vergeCap = Math.round(220 * o.density)
  if (o.fullCap > 0) {
    for (const ln of lines) {
      if (stats.verge >= vergeCap || fullW >= o.fullCap) break
      if (ln.cls === 'path') continue
      const n = Math.min(ln.sx.length, ln.sz.length)
      if (n < 2) continue
      const half = STRIP_HALF_M[ln.cls]
      const phase = 12 + Math.abs(ln.id % 7) * 5
      let acc = phase
      for (let i = 1; i < n && stats.verge < vergeCap && fullW < o.fullCap; i++) {
        const ax = ln.sx[i - 1]
        const az = ln.sz[i - 1]
        const dx = ln.sx[i] - ax
        const dz = ln.sz[i] - az
        const seg = Math.hypot(dx, dz)
        if (seg < 1e-6) continue
        if (ln.kind[i] === 'bridge' || ln.kind[i] === 'tunnel' || ln.kind[i - 1] === 'bridge' || ln.kind[i - 1] === 'tunnel') {
          acc = phase
          continue
        }
        while (acc < seg) {
          const u = acc
          acc += 38
          const t = u / seg
          const h = hash01(ln.id * 131 + (ln.sx[i] | 0), (ln.sz[i] | 0) + u)
          if (h > 0.45) continue
          const h2 = hash01(ln.id * 71 + u, ln.sz[i])
          const side = h2 < 0.5 ? -1 : 1
          const qx = ax + dx * t
          const qz = az + dz * t
          stats.tries++
          if (!inside(qx, qz) || (stats.route !== undefined && onRoute(qx, qz))) continue
          const reg = p.region(qx, qz)
          const alt = p.groundY(qx, qz)
          const sp = pickSpecies(reg, alt, h2, 'roadside')
          const sc = 0.9 + h * 0.6
          const off = half + SPECIES[sp].crownR * sc + 0.8 + h2 * 5
          const x = qx - (dz / seg) * off * side
          const z = qz + (dx / seg) * off * side
          if (!inside(x, z) || thinned(x, z)) continue
          const c = cover(x, z)
          if (c.cover === 'none' || c.osm === OSM_WOOD) continue
          const y = p.groundY(x, z)
          if (y > VERGE_LINE_M) continue
          if (!standOk(p, x, y, z, sp, sc, rej)) continue
          add(x, y, z, sp, sc, h * 6.28, h2, true)
          stats.verge++
        }
        acc -= seg
        yield* slice()
      }
    }
    yield* slice()
    // ---------- rows along the road: Lombardy and Flanders poplars, Flemish pollarded willows ----------
    const rowCap = Math.round(160 * o.density)
    for (const ln of lines) {
      if (stats.rows >= rowCap || fullW >= o.fullCap) break
      if (ln.cls === 'path' || ln.cls === 'residential') continue
      const n = Math.min(ln.sx.length, ln.sz.length)
      if (n < 2) continue
      const rows = treeRows(p.region(ln.sx[0], ln.sz[0]))
      if (!rows.length || hash01(ln.id, 3.7) > 0.4) continue
      const row = rows[Math.floor(hash01(ln.id, 9.1) * rows.length)]
      const side = hash01(ln.id, 5.3) < 0.5 ? -1 : 1
      const sc = 0.9 + hash01(ln.id, 1.9) * 0.2
      const half = STRIP_HALF_M[ln.cls]
      const off = half + SPECIES[row.species].crownR * sc + 1 + hash01(ln.id, 2.2) * 3
      let acc = 0
      for (let i = 1; i < n && stats.rows < rowCap && fullW < o.fullCap; i++) {
        const ax = ln.sx[i - 1]
        const az = ln.sz[i - 1]
        const dx = ln.sx[i] - ax
        const dz = ln.sz[i] - az
        const seg = Math.hypot(dx, dz)
        if (seg < 1e-6) continue
        while (acc < seg) {
          const t = acc / seg
          acc += row.spacingM
          const x = ax + dx * t - (dz / seg) * off * side
          const z = az + dz * t + (dx / seg) * off * side
          if (!inside(x, z) || ln.kind[i] !== 'ground') continue
          const c = cover(x, z)
          if (c.cover === 'none' || c.osm === OSM_WOOD) continue
          const y = p.groundY(x, z)
          if (y > VERGE_LINE_M || thinned(x, z)) continue
          const s = sc * (0.95 + hash01(x, z) * 0.1)
          if (!standOk(p, x, y, z, row.species, s, rej)) continue
          add(x, y, z, row.species, s, hash01(z, x) * 6.28, hash01(x + 1, z), true)
          stats.rows++
        }
        acc -= seg
        yield* slice()
      }
    }
    yield* slice()
  }

  // ---------- the woods and single trees on open ground ----------
  const area = (b.maxX - b.minX) * (b.maxZ - b.minZ)
  const maxTries = Math.min(9000, Math.round(area / 300))
  const anchors = p.anchors
  // F3: grove draws come off their own stream, so ?w3dgroves=off keeps today's stream untouched
  const groves = o.groves !== false
  const gr = rng((o.seed ^ 0x9e3779b1) >>> 0)
  let groveId = 0
  // Most homes away from the route see no verge trees. Try an occasional
  // shade tree beside a small plot, leaving the middle of each face open.
  // Never spend the route or woodland reservation on a garden.
  if (groves && o.gardens && p.blocked && o.density > 0) {
    const roll = rng(o.seed ^ 0x21c53a)
    stats.gardens = 0
    const nearby: Array<[number, number]> = []
    for (const { rect: r } of o.gardens.houses) {
      if (stats.gardens >= o.gardens.cap || (fullW >= o.fullCap && stats.cards >= o.cardCap)) break
      if (r.w > 24 || r.w < 6 || r.d < 5 || roll() > .78) continue
      yield* slice()
      const start = Math.floor(roll() * 4)
      for (let k = 0; k < 4; k++) {
        const corner = (start + k) % 4
        const u = (corner & 1 ? 1 : -1) * (r.w * .5 + 2.5 + roll() * 5)
        const v = (corner & 2 ? 1 : -1) * (r.d * .5 + 2 + roll() * 4)
        const x = r.cx + r.ux * u - r.uz * v
        const z = r.cz + r.uz * u + r.ux * v
        stats.tries++
        if (!inside(x, z) || thinned(x, z)) continue
        const { osm, wc } = cover(x, z)
        if (osm !== OSM_RESIDENTIAL && osm !== OSM_GRASS) continue
        if (wc !== 0 && wc !== WC.grass && wc !== WC.tree && wc !== WC.shrub) continue
        const rd = p.roadDist(x, z)
        if (rd < 6 || nearby.some(([a, b]) => (x - a) ** 2 + (z - b) ** 2 < 64)) continue
        const y = p.groundY(x, z)
        if (!Number.isFinite(y) || y > VERGE_LINE_M || !slopeOk(p, x, z)) continue
        const sp = pickSpecies(p.region(x, z), y, roll(), 'roadside', p.leafAt(x, z) || undefined)
        const scale = .58 + roll() * .34
        const full = rd < FOREST_CARD_MIN_ROAD_M || (route ? route.dist(x, z) < 55 : rd < CARD_MIN_ROAD_M)
        if (full ? fullW + (o.weight?.(sp) ?? 1) > o.fullCap : stats.cards >= o.cardCap) continue
        if (p.blocked(x, z, SPECIES[sp].crownR * scale * 2) || !standOk(p, x, y, z, sp, scale, rej, !full)) continue
        add(x, y, z, sp, scale, roll() * 6.28, roll(), full)
        nearby.push([x, z])
        stats.gardens++
        break
      }
    }
  }
  // Spread some of the cell's remaining budget beyond the roadside, as in V1.
  // Keep the existing verge and forest passes first and their random streams intact.
  if (groves && o.hillside && o.density > 0) {
    const roll = rng(o.seed ^ 0x6d4f32b1)
    const fullLimit = fullW + Math.max(0, o.fullCap - fullW) * .45
    const share = o.mountain ? .82 : o.fullCap ? .8 : .38
    const cardLimit = stats.cards + Math.floor(Math.max(0, o.cardCap - stats.cards) * share)
    const attempts = Math.min(o.fullCap ? 1600 : 520, Math.round(area * Math.min(2, o.density) / 2400))
    const natural = (x: number, z: number) => {
      const { osm, wc, cover: kind } = cover(x, z)
      if (o.mountain && kind === 'forest' && (osm === 0 || osm === OSM_WOOD || osm === OSM_GRASS)) {
        return wc === 0 || wc === WC.tree || wc === WC.grass || wc === WC.shrub
      }
      if (osm !== OSM_GRASS && osm !== 0) return false
      if (wc !== 0 && wc !== WC.grass && wc !== WC.shrub) return false
      return (osm !== 0 || wc !== 0 || p.osmOk) && (kind === 'open' || kind === 'scrub')
    }
    for (let i = 0; i < attempts; i++) {
      if (fullW >= fullLimit && stats.cards >= cardLimit) break
      if (i % 12 === 0) yield* slice()
      // Try a third of mountain stands near the lake. The same ground,
      // water and clearance tests still apply to every candidate.
      const bank = o.mountain && i % 3 === 0 && o.shoreAnchors?.length
        ? o.shoreAnchors[Math.floor(roll() * o.shoreAnchors.length)] : null
      const anchor = bank ?? (i % 2 && anchors.length ? anchors[Math.floor(roll() * anchors.length)] : null)
      const radius = bank ? 18 + roll() * 62 : anchor ? 45 + roll() ** 1.6 * 655 : 0
      const bearing = roll() * Math.PI * 2
      const x = anchor ? anchor[0] + radius * Math.cos(bearing) : b.minX + roll() * (b.maxX - b.minX)
      const z = anchor ? anchor[1] + radius * Math.sin(bearing) : b.minZ + roll() * (b.maxZ - b.minZ)
      if (!inside(x, z) || !natural(x, z) || thinned(x, z)) continue
      const d = p.roadDist(x, z)
      if (d < 26 || (!o.mountain && d > 700 && o.fullCap > 0)) continue
      const patch = o.hillside(x, z)
      const mapped = p.osmCode(x, z) || p.wcAt(x, z)
      if (roll() > patch * (mapped ? 1 : .65)) continue
      const reg = p.region(x, z)
      const setting = scrubMix(reg) ? 'scrub' : 'forest'
      const family = roll()
      // Larger, ragged stands at distance, with gaps between the groups.
      const stand = o.mountain && d > 120
      const n = stand ? 14 + Math.floor(roll() * 21) : 5 + Math.floor(roll() * 9)
      const angle = roll() * Math.PI
      const dx = Math.cos(angle)
      const dz = Math.sin(angle)
      let group = 0
      for (let j = 0; j < n; j++) {
        // Uneven lines of related trees, with lower crowns at the ends.
        const along = (j - (n - 1) / 2) * (stand ? 3.8 : 4.8)
        const across = (roll() - .5) * (stand ? 38 : 17)
        const gx = x + dx * along - dz * across
        const gz = z + dz * along + dx * across
        stats.tries++
        if (!inside(gx, gz) || !natural(gx, gz) || thinned(gx, gz)) continue
        const rd = p.roadDist(gx, gz)
        if (rd < CARD_MIN_ROAD_M) continue
        const full = rd < o.nearM && fullW < fullLimit
        if (!full && (rd < 45 || stats.cards >= cardLimit)) continue
        const y = p.groundY(gx, gz)
        if (y > TREE_LINE_M - roll() * ALT_JITTER || !slopeOk(p, gx, gz)) continue
        const sp = pickSpecies(reg, y, j % 4 === 3 ? roll() : family, setting, p.leafAt(gx, gz) || undefined)
        const sc = stand ? (1.1 + roll() * .85) * (1 - Math.abs(along) * .005) : (.94 + roll() * .53) * (1 - Math.abs(along) * .011)
        if (full && fullW + (o.weight?.(sp) ?? 1) > fullLimit) continue
        if (!standOk(p, gx, y, gz, sp, sc, rej, !full)) continue
        if (!group) stats.groves = group = ++groveId
        add(gx, y, gz, sp, sc, roll() * 6.28, roll(), full, group)
      }
    }
  }
  for (let tries = 0; tries < maxTries; tries++) {
    if (fullW >= o.fullCap && stats.cards >= o.cardCap) break
    if (tries % 24 === 0) yield* slice()
    stats.tries++
    let x: number
    let z: number
    // Most candidates beside the roads (full trees live there), the rest anywhere (the cards)
    if (anchors.length && rand() < 0.6) {
      const a = anchors[Math.floor(rand() * anchors.length)]
      const ang = rand() * 6.2832
      const off = 8 + Math.pow(rand(), 1.4) * 240
      x = a[0] + Math.cos(ang) * off
      z = a[1] + Math.sin(ang) * off
    } else {
      x = b.minX + rand() * (b.maxX - b.minX)
      z = b.minZ + rand() * (b.maxZ - b.minZ)
    }
    if (!inside(x, z)) continue
    const c = cover(x, z)
    if (c.cover === 'none') continue
    const reg = p.region(x, z)
    const scrubby = scrubMix(reg) !== null
    if (rand() > keepOdds(c.cover, c.osm, c.wc, scrubby, p.osmOk)) continue
    if (c.cover !== 'forest' && thinned(x, z)) continue
    const rd = p.roadDist(x, z)
    const wantFull = o.fullCap > 0 && fullW < o.fullCap && (rd < o.nearM || (rd < MID_M && rand() < 0.35))
    if (!wantFull && (stats.cards >= o.cardCap || rd < (c.cover === 'forest' ? FOREST_CARD_MIN_ROAD_M : CARD_MIN_ROAD_M))) continue
    const y = p.groundY(x, z)
    if (y > TREE_LINE_M - rand() * ALT_JITTER) continue
    if (!slopeOk(p, x, z)) continue
    const sp = speciesFor(c.cover, reg, y, rand(), c.cover === 'forest' ? woodLeaf(p, x, z, y) : p.leafAt(x, z))
    if (!sp) continue
    // ---------- F3: an accepted open-ground candidate is a grove centre, not a lone tree ----------
    // A grove of n trees is taken with odds 1/n, so the expected tree count is today's; 1 candidate in 6 (more in the dehesa) stays a single
    if (groves && (c.cover === 'open' || c.cover === 'scrub')) {
      const prof = groveProfile(reg)
      if (gr() >= prof.single) {
        const n = prof.size[0] + Math.floor(gr() * (prof.size[1] - prof.size[0] + 1))
        if (gr() >= 1 / n) continue
        const gid = ++groveId
        stats.groves = groveId
        const family = sp
        const second = gr() < 0.7 ? neighbourSpecies(family, () => speciesFor(c.cover, reg, y, gr(), p.leafAt(x, z))) : family
        const R = GROVE_RADIUS_M[0] + gr() * (GROVE_RADIUS_M[1] - GROVE_RADIUS_M[0])
        const a0 = gr() * 6.2832
        const placedAt: Array<[number, number]> = []
        for (let i = 0; i < n; i++) {
          if (fullW >= o.fullCap && stats.cards >= o.cardCap) break
          // Spread round the centre (an even angle step, jittered; the radius leans outward so a grove is a ring of crowns, not a pile)
          // A spot too near a grove mate is drawn again (up to 4 times) so the grove keeps its count
          let gx = x
          let gz = z
          for (let t = 0; t < 4; t++) {
            const ang = a0 + (i / n) * 6.2832 + (gr() - 0.5) * (1.1 + t)
            const rr = R * (0.25 + 0.75 * Math.sqrt(gr()))
            gx = x + Math.cos(ang) * rr
            gz = z + Math.sin(ang) * rr
            if (!placedAt.some((q) => Math.hypot(q[0] - gx, q[1] - gz) < GROVE_MIN_GAP_M)) break
          }
          stats.tries++
          if (!inside(gx, gz) || thinned(gx, gz)) continue
          if (placedAt.some((q) => Math.hypot(q[0] - gx, q[1] - gz) < GROVE_MIN_GAP_M)) continue
          const gc = cover(gx, gz)
          if (gc.cover !== 'open' && gc.cover !== 'scrub') continue
          const grd = p.roadDist(gx, gz)
          const gFull = o.fullCap > 0 && fullW < o.fullCap && (grd < o.nearM || (grd < MID_M && gr() < 0.35))
          if (!gFull && (stats.cards >= o.cardCap || grd < CARD_MIN_ROAD_M)) continue
          const gy = p.groundY(gx, gz)
          if (gy > TREE_LINE_M - gr() * ALT_JITTER || !slopeOk(p, gx, gz)) continue
          const gsp = i % 4 === 3 ? second : family
          const gs = 0.75 + gr() * 0.6
          if (!standOk(p, gx, gy, gz, gsp, gs, rej, !gFull)) continue
          add(gx, gy, gz, gsp, gs, gr() * 6.28, gr(), gFull, gid)
          placedAt.push([gx, gz])
        }
        continue
      }
    }
    const sc = (0.75 + rand() * 0.6) * (c.cover === 'forest' ? canopyScale(x, z) : 1)
    const rot = rand() * 6.28
    const k = rand()
    if (!standOk(p, x, y, z, sp, sc, rej, !wantFull)) continue
    add(x, y, z, sp, sc, rot, k, wantFull)
  }
  return { sites, stats }
}

/** Dense species mix of a forest cell at an altitude, for the cards' colour palette (one entry per distinct species) */
export function mixSpecies(region: TreeRegion, altM: number): Species[] {
  return forestMix(region, altM).map((m) => m.species)
}
