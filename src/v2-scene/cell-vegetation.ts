import { hillsideCards, hillsidePatch } from './hillside'
import { churchSightlines } from '../shared/churches'
import { onTenerife } from '../shared/atmosphere'
// World v2 trees of a cell (job J11): wires the pure placement (lib/world-v2/cell-flora.ts) to the cell's data, then builds
// the meshes (cell-trees.ts). R0 cells place full instanced trees (verges, rows, woods near the roads) and cards in the
// distant part; R1 cells place cards only. Everything the J9 buildings step built is reused: the clearance index over all
// the cell's roads and the standing footprints, so a tree never stands on a house or over a carriageway.
import { biomeAt } from '../shared/biome'
import { houseZone } from '../shared/zones'
import { bareVentoux, treeRegionOf, type Species, type TreeRegion } from '../shared/trees'
import { tileFraction } from '../shared/tiles'
import { stepLabel, type Steps } from '../shared/steps'
import type { DetailGeometry } from '../shared/detail'
import type { Ring } from '../v2/cell-plan'
import type { CellId } from '../v2/cells'
import type { DistanceField } from '../v2/distance-field'
import { CellClearance, type WaterProbe } from '../v2/cell-placement'
import { grovesOff } from './groves'
import { FOREST_CARD_M, coverOf, placeTrees, type FloraProbes, type TreeSite, type VergeLine } from '../v2/cell-flora'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { NetLine } from '../v2/road-network'
import type { ProfileClass } from '../v2/road-profile'
import { sweepClearanceSteps } from '../shared-scene/clearance-sweep'
import { RASTER_PX } from '../shared-scene/mvt-decode'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import type { BuildingsReuse } from './cell-buildings'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'
import { buildCellTrees, treePainter, type CellTrees, type CellTreesInfo, type TreeMats, type TreePaint } from './cell-trees'

/** Full instanced trees, cards in the distant part of an R0 cell, and cards in an R1 cell (at the Low tier, scaled by the tier's tree density) */
export const TREES_FULL_R0 = 200
export const CARDS_R0 = 450
export const CARDS_R1 = 260
/** A candidate this close to a road edge is a full tree (metres) */
export const NEAR_ROAD_M = 160
/**
 * What one full tree and one card cost, triangles (the budget arithmetic; the real count is in the cell's info). J13b pass 3: a full
 * tree is priced at its far geometry (cell-trees LOD: 11 for a spruce, 38 for an oak), the ones within LOD_NEAR_M of the rider are
 * the world's LOD_NEAR_RESERVE_TRIS; each species counts its own far triangles against the caps (`weight`). Was 144 (J11)
 */
export const FULL_TREE_TRIS = 30
export const CARD_TRIS = 3 // a needle card is 2 triangles and a broadleaf card 4: the budget counts the mix

/** The caps that fit `allow` triangles: full trees give way first (their places become cards), then the cards thin */
export function treeCaps(full: number, cards: number, allow?: number): { full: number; cards: number } {
  if (allow === undefined || full * FULL_TREE_TRIS + cards * CARD_TRIS <= allow) return { full, cards }
  const f = Math.max(0, Math.min(full, Math.floor((allow - cards * CARD_TRIS) / FULL_TREE_TRIS)))
  const c = Math.max(0, Math.min(cards, Math.floor((allow - f * FULL_TREE_TRIS) / CARD_TRIS)))
  return { full: f, cards: c }
}

/** J13b: verge trees along the rider's road, one try every ROUTE_TREE_SPACING_M of the lines within ROUTE_TREE_M of the route,
 * a full tree per ROUTE_TREE_PER_M metres of the rider's road at most, NEAR_TREES_MAX per cell (v1 has 3-6 within 60 m of the rider).
 * Pass 3: 4 m and 1000 (trees cost their far geometry now): Annecy km 4.8 hit the 600 cap on a long lakeside run, 13 within 60 m where v1 has 26 */
export const ROUTE_TREE_M = 60
export const ROUTE_TREE_SPACING_M = 4
export const ROUTE_TREE_PER_M = 4
export const NEAR_TREES_MAX = 1000

const trisMemo = new WeakMap<TreeMats, Map<string, number>>()
/** A full tree's far triangles for a species (its far geometry, non-indexed) */
export function speciesTris(mats: TreeMats, sp: Species): number {
  let m = trisMemo.get(mats)
  if (!m) trisMemo.set(mats, (m = new Map()))
  let n = m.get(sp)
  if (n === undefined) {
    const g = mats.speciesLow(sp)
    m.set(sp, (n = g.index ? g.index.count / 3 : g.attributes.position.count / 3))
  }
  return n
}

/** Full trees the rider's road would like in a cell (the ledger's near grant, in trees) */
export function nearTreesWant(riderM: number, density: number): number {
  return Math.round(Math.min(NEAR_TREES_MAX, Math.ceil(riderM / ROUTE_TREE_PER_M)) * Math.min(1, density))
}

/**
 * FR1: what a wooded stretch of the rider's road is granted on top of the J11 caps, in a cell that is a forest from end to end by the
 * route: weighted full trees (an oak's far geometry is 1.27 of FULL_TREE_TRIS) between the route pass's trees and FOREST_BAND_M, and
 * cards out to FOREST_CARD_M (a card every 14 m, nearest first). A cell whose route stretch is part forest gets the share
 */
export const FOREST_FULL_MAX = 700
export const FOREST_CARDS_MAX = 5200
/** Samples per side of the wood probe, and the count of wooded samples within FOREST_CARD_M of the route that stands for a full stretch */
const WOOD_GRID = 28
const WOOD_FULL_SAMPLES = 230

/** What a fully wooded stretch asks of the ledger, triangles (cards priced at CARD_TRIS, as the J11 caps are) */
export const FOREST_ASK_MAX = FOREST_FULL_MAX * FULL_TREE_TRIS + FOREST_CARDS_MAX * CARD_TRIS

/**
 * FR1: how much of a full forest stretch this cell has by the rider's road, 0..1: the samples of a coarse grid within FOREST_CARD_M
 * of the route that the OSM raster (or, where it lacks the wood, WorldCover) calls forest, over what a straight run through the cell
 * would see. The builder prices it in the ledger (`forestAsk`) and the placement spends it (`forest` of placeTrees)
 */
export function woodScale(a: { data: CellData; cell: CellId; ctx: BuildCtx; ground?: { data: GroundData }; routeDist: (x: number, z: number, maxR: number) => number }): number {
  const { bounds: b } = a.ctx
  const osm = rasterProbe(a.data, tileAffine(a.cell, a.ctx))
  let wooded = 0
  for (let i = 0; i < WOOD_GRID; i++) {
    for (let j = 0; j < WOOD_GRID; j++) {
      const x = b.minX + ((i + 0.5) / WOOD_GRID) * (b.maxX - b.minX)
      const z = b.minZ + ((j + 0.5) / WOOD_GRID) * (b.maxZ - b.minZ)
      if (a.routeDist(x, z, FOREST_CARD_M) > FOREST_CARD_M) continue
      if (coverOf(osm(x, z), a.ground ? a.ground.data.landcoverAt(x, z) : 0) === 'forest') wooded++
    }
  }
  return Math.min(1, wooded / WOOD_FULL_SAMPLES)
}

/** The ledger's ask for a wooded stretch (`woodScale` of a cell), triangles; 0 under 5 % so a scrap of wood by the road costs nothing */
export function forestAsk(scale: number, density: number): number {
  return scale < 0.05 ? 0 : Math.round(FOREST_ASK_MAX * scale * Math.min(1, density))
}

/** Anchor points on the road lines (candidates cluster around them) */
const ANCHORS_MAX = 400

/** The cell's tile fraction as an affine map of local x z (a z14 tile is small: the Mercator curve over it is far below a pixel) */
export function tileAffine(cell: CellId, ctx: BuildCtx): (x: number, z: number) => [number, number] {
  const { bounds: b, proj } = ctx
  const at = (x: number, z: number) => {
    const [lng, lat] = proj.toLngLat(x, z)
    const f = tileFraction(lng, lat, cell)
    return [f.u, f.v] as const
  }
  const p00 = at(b.minX, b.minZ)
  const p10 = at(b.maxX, b.minZ)
  const p01 = at(b.minX, b.maxZ)
  const dx = b.maxX - b.minX
  const dz = b.maxZ - b.minZ
  const ux = (p10[0] - p00[0]) / dx
  const uz = (p01[0] - p00[0]) / dz
  const vx = (p10[1] - p00[1]) / dx
  const vz = (p01[1] - p00[1]) / dz
  return (x, z) => [p00[0] + ux * (x - b.minX) + uz * (z - b.minZ), p00[1] + vx * (x - b.minX) + vz * (z - b.minZ)]
}

/** The OSM class raster code at a point through the affine map */
export function rasterProbe(data: CellData, uv: (x: number, z: number) => [number, number]): (x: number, z: number) => number {
  if (!data.mvtOk) return () => 0
  const raster = data.mvt.raster
  return (x, z) => {
    const [u, v] = uv(x, z)
    const px = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(u * RASTER_PX)))
    const py = Math.min(RASTER_PX - 1, Math.max(0, Math.floor(v * RASTER_PX)))
    return raster[py * RASTER_PX + px]
  }
}

/** The tree region per 2 km square (house zone, biome, altitude band), cached */
export function regionProbe(ctx: BuildCtx): (x: number, z: number) => TreeRegion {
  const cache = new Map<number, TreeRegion>()
  return (x, z) => {
    const key = (Math.floor(x / 2000) + 5000) * 10000 + (Math.floor(z / 2000) + 5000)
    let r = cache.get(key)
    if (r === undefined) {
      const [lng, lat] = ctx.proj.toLngLat(Math.floor(x / 2000) * 2000 + 1000, Math.floor(z / 2000) * 2000 + 1000)
      cache.set(key, (r = onTenerife(lng, lat) ? 'canaries' : treeRegionOf(houseZone(lng, lat, 700), biomeAt(lng, lat, 0), lat, 0)))
    }
    return r
  }
}

export interface VegetationArgs {
  data: CellData
  cell: CellId
  ring: Ring
  ctx: BuildCtx
  lines: readonly NetLine[]
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  mats: TreeMats
  geometry: DetailGeometry
  /** Triangles this R0 cell's trees may cost (the dense-cell rule, J11b): full trees give way to cards, then cards thin; no cap without it */
  allow?: number
  /** Additional silhouettes already priced in the fixed terrain budget. */
  hillCards?: number
  /** R0 reserves extra silhouettes. R1 reuses its existing card budget. */
  mountain?: number
  shoreAnchors?: readonly [number, number][]
  ground?: { look: GroundLookHandle; data: GroundData }
  /** J13b: the rider's road (the world's route distance) and the full trees granted beside it, placed before any other */
  route?: { dist: (x: number, z: number, maxR: number) => number; full: number; /** FR1: `woodScale` of the cell (0 = not a wood by the route) */ wood?: number; /** The route's own polylines where no road carries it (J13b) */ gaps?: Array<{ sx: ArrayLike<number>; sz: ArrayLike<number>; cls?: ProfileClass }> }
}

export interface VegetationResult {
  trees: CellTrees | null
  info: CellVegetationInfo
  /** The clearance index (R0): fields, life and the rest reuse it */
  cc: CellClearance | null
  paint: TreePaint | null
  sites: readonly TreeSite[]
}

export interface CellVegetationInfo extends CellTreesInfo {
  /** F3: groves laid on open ground */
  groves?: number
  verge: number
  rows: number
  /** Full trees beside the rider's road (J13b) */
  route?: number
  tries: number
  rejected: Record<string, number>
  clearance: { checked: number; count: number; dropped: number; first?: string }
  ms: number
}

const EMPTY_INFO: CellVegetationInfo = { full: 0, cards: 0, tris: 0, calls: 0, species: {}, verge: 0, rows: 0, tries: 0, rejected: {}, clearance: { checked: 0, count: 0, dropped: 0 }, ms: 0 }

/** Place and build a cell's trees (R0: full and cards; R1: cards) */
export function* buildCellVegetation(a: VegetationArgs): Steps<VegetationResult> {
  const t00 = performance.now()
  const { data, cell, ring, ctx, field, sampler, water, geometry } = a
  const { bounds } = ctx
  const uv = tileAffine(cell, ctx)
  const osmCode = rasterProbe(data, uv)
  const region = regionProbe(ctx)
  const ground = a.ground
  // The clearance index: the buildings step built it (R0); else here, over all the cell's roads
  let cc = a.reuse?.cc ?? null
  if (ring === 0 && !cc) {
    stepLabel.now = 'trees clearance'
    const grow = 30
    cc = new CellClearance({ minX: bounds.minX - grow, maxX: bounds.maxX + grow, minZ: bounds.minZ - grow, maxZ: bounds.maxZ + grow })
    for (let i = 0; i < a.lines.length; i++) {
      cc.addLine(a.lines[i])
      if (i % 40 === 39) yield
    }
    yield
  }
  const standing = a.reuse?.standing ?? null
  const edge = (x: number, z: number) => (field ? field.at(x, z) : Infinity)

  // Candidates cluster around the roads: anchor points along the profiled lines
  const anchors: Array<readonly [number, number]> = []
  const every = Math.max(1, Math.ceil(a.lines.reduce((n, l) => n + l.sx.length, 0) / ANCHORS_MAX))
  for (const l of a.lines) for (let i = 0; i < l.sx.length; i += every) anchors.push([l.sx[i], l.sz[i]])

  const rc = cc?.rc ?? null
  const probes: FloraProbes = {
    bounds,
    region,
    osmCode,
    wcAt: ground ? (x, z) => ground.data.landcoverAt(x, z) : () => 0,
    leafAt: ground ? (x, z) => ground.data.leafAt(x, z) ?? '' : () => '',
    osmOk: data.mvtOk,
    groundY: (x, z) => sampler.heightAt(x, z),
    roadDist: edge,
    bareSummit: (x, z, y) => bareVentoux(...ctx.proj.toLngLat(x, z), y),
    keepLow: churchSightlines(data.mvtOk ? data.mvt.churches : []),
    // R1 has no clearance index: the 5 m distance raster keeps the crowns off the painted roads
    hit: rc ? (x, y0, y1, z, r) => rc.hitR(x, y0, y1, z, r) !== null : (x, _y0, _y1, z, r) => edge(x, z) < r + 2.5,
    water,
    owns: (x, z) => {
      const [u, v] = uv(x, z)
      return u >= 0 && u < 1 && v >= 0 && v < 1
    },
    treeShare: ground ? (x, z) => ground.look.lookAt(x, z).treeShare ?? 1 : undefined,
    blocked: standing
      ? (x, z, r) => {
          for (const h of standing.near({ cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 } as never, 0)) {
            const dx = x - h.cx
            const dz = z - h.cz
            const lx = Math.abs(dx * h.ux + dz * h.uz) - h.w / 2
            const lz = Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2
            if (Math.max(lx, lz) < r * 0.6 + 1) return true
          }
          return false
        }
      : undefined,
    anchors,
  }
  const verge: VergeLine[] =
    ring === 0
      ? a.lines.map((l) => ({ id: l.wayId, cls: l.cls, sx: l.sx, sz: l.sz, kind: l.profile.kind }))
      : []
  if (ring === 0 && a.route?.gaps) {
    let id = 7000
    for (const g of a.route.gaps) verge.push({ id: id++, cls: g.cls ?? 'path', sx: g.sx, sz: g.sz, kind: Array.from({ length: g.sx.length }, () => 'ground'), gap: true })
  }
  const d = geometry.treeDensity
  const seed = Math.imul(cell.x, 73856093) ^ Math.imul(cell.y, 19349663) ^ 0x51ed
  stepLabel.now = 'trees place'
  // The rider's verge trees come off the top of the allowance; the J11b caps share the rest
  const routeFull = ring === 0 && a.route ? Math.max(0, a.route.full) : 0
  const rest = ring === 0 && a.allow !== undefined ? Math.max(0, a.allow - routeFull * FULL_TREE_TRIS) : undefined
  // FR1: a wood by the rider's road asks the fill on top of the J11 caps; the allowance cuts the cards first when it is short
  const wood = ring === 0 && a.route ? (a.route.wood ?? 0) : 0
  const askFull = wood >= 0.05 ? Math.round(FOREST_FULL_MAX * wood * Math.min(1, d)) : 0
  const askCards = wood >= 0.05 ? Math.round(FOREST_CARDS_MAX * wood * Math.min(1, d)) : 0
  // The fill comes off the allowance before the J11 caps (the trunks first, then the cards); a short allowance leaves the J11 caps the rest
  let fillFull = askFull
  let fillCards = askCards
  let baseRest = rest
  if (rest !== undefined && askFull + askCards > 0) {
    fillFull = Math.min(askFull, Math.floor((rest * 0.6) / FULL_TREE_TRIS))
    fillCards = Math.min(askCards, Math.floor(((rest - fillFull * FULL_TREE_TRIS) * 0.8) / CARD_TRIS))
    baseRest = Math.max(0, rest - fillFull * FULL_TREE_TRIS - fillCards * CARD_TRIS)
  }
  const caps = treeCaps(ring === 0 ? Math.max(0, Math.round(TREES_FULL_R0 * d) - routeFull) : 0, Math.round((ring === 0 ? CARDS_R0 : CARDS_R1) * d), baseRest)
  caps.full += fillFull
  caps.cards += fillCards
  const routeDist = a.route?.dist
  const placed = yield* placeTrees(probes, verge, {
    fullCap: caps.full + routeFull,
    cardCap: caps.cards + (a.hillCards ?? 0) + (ring === 0 ? a.mountain ?? 0 : 0),
    mountain: !!a.mountain,
    shoreAnchors: a.shoreAnchors,
    nearM: NEAR_ROAD_M,
    density: d,
    seed,
    groves: !grovesOff(),
    gardens: a.hillCards && a.reuse ? { houses: a.reuse.houses, cap: Math.floor(a.hillCards / 5) } : undefined,
    // Continue the groves into the outer ring from its existing card
    // budget. Reserve most sites there for mapped woodland.
    hillside: a.hillCards || a.mountain ? hillsidePatch
      : ring === 1 && data.mvtOk && hillsideCards(d) ? hillsidePatch : undefined,
    pieceMs: 5,
    // J13b pass 3: the caps were set in FULL_TREE_TRIS a tree; each species counts its own far triangles (a spruce 11, an oak 38)
    weight: (sp) => speciesTris(a.mats, sp) / FULL_TREE_TRIS,
    forest: routeDist && fillFull + fillCards > 0 ? { dist: (x, z) => routeDist(x, z, FOREST_CARD_M + 1), full: fillFull, cards: fillCards } : undefined,
    route: routeDist && routeFull > 0 ? { dist: (x, z) => routeDist(x, z, ROUTE_TREE_M + 1), maxM: ROUTE_TREE_M, spacingM: ROUTE_TREE_SPACING_M, cap: routeFull } : undefined,
  })
  yield
  if (!placed.sites.length) return { trees: null, info: { ...EMPTY_INFO, ...placed.stats, ms: performance.now() - t00 }, cc, paint: null, sites: [] }

  const trees = yield* buildCellTrees(placed.sites, a.mats)
  const paint: TreePaint | null = ground ? treePainter(ground.look) : null
  stepLabel.now = 'trees paint'
  if (paint) yield* trees.repaint(paint)
  // The net under the placement: every vertex of every tree against the clearance index
  let clearance: CellVegetationInfo['clearance'] = { checked: 0, count: 0, dropped: 0 }
  if (rc) {
    stepLabel.now = 'trees sweep'
    trees.sweepBegin()
    const res = yield* sweepClearanceSteps(trees.group, rc)
    trees.sweepEnd()
    clearance = { checked: res.checked, count: res.count, dropped: res.dropped, first: res.violations.slice(0, 2).map((v) => `${v.kind}@${v.x.toFixed(0)},${v.z.toFixed(0)} by ${v.by.toFixed(1)} on ${v.on}`).join('; ') }
  }
  const info: CellVegetationInfo = { ...trees.info, groves: placed.stats.groves ?? 0, verge: placed.stats.verge, rows: placed.stats.rows, route: placed.stats.route ?? 0, tries: placed.stats.tries, rejected: placed.stats.rejected, clearance, ms: performance.now() - t00 }
  return { trees, info, cc, paint, sites: placed.sites }
}
