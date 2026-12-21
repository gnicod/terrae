// World v2 buildings (job J9): the houses, churches, landmarks and farm set pieces of one R0 cell.
//
// Footprints come from the cell's own vector tile (CellData.mvt) and are drawn by the v1 pure builders
// (lib/world3d/buildings.ts, churches.ts, landmarks.ts, set-pieces.ts) in the region's style (zones.ts).
// What is new is where they may stand (lib/world-v2/cell-placement.ts):
//   - the clearance rule against ALL of the cell's roads (profiled lines, strip half-widths), bridge decks dropped
//   - the J8 water registry: nothing in the water or on the 6 m shore easing, nothing in a river
//   - ground heights from the DRAWN terrain (terrain-sampler.ts), not the raw DEM
//   - a cell owns the footprints whose centre lies in its tile (a neighbour never draws the same house)
// It is a step generator: no piece runs longer than PIECE_MS, and the geometry is flushed to typed arrays
// every few thousand triangles so the temporary JS arrays stay small.
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { addHouse, footprintRects, frontageRank, houseClearanceHeight, houseKind, minAreaRect, nudgeOffRoad, rectProbes, resolveStyle, TriBuilder, type Footprint, type HouseFacade, type HouseOut, type ResolvedStyle, type Rect, type Rgb } from '../shared/buildings'
import { addChurch, type Dial, churchFits, churchProbes, churchStyleFor, isChurchName, moveClear, pushChurchClear, slideNave, towerHeight } from '../shared/churches'
import { engineDebug } from '../engine/debug'
import { buildingCheck } from '../v2/building-check'
import { addLandmark, landmarkFor, type LandmarkKind } from '../shared/landmarks'
import { addGarden, GARDEN_TRIS } from '../shared/village-garden'
import { addSetPiece, farmsteadPieces, pieceSize } from '../shared/set-pieces'
import { HOUSE_STYLES, houseFamily, type HouseZone } from '../shared/zones'
import { sweepClearanceSteps } from '../shared-scene/clearance-sweep'
import { seeded } from '../shared-scene/gouache'
import type { DistanceField } from '../v2/distance-field'
import { awayPoint, CellClearance, edgeNearest, ownsPoint, Standing, waterBlocked, type RoadLine, type WaterProbe } from '../v2/cell-placement'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { CellId } from '../v2/cells'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import { windowGlow } from './gouache-air'
import { villageSurface } from './village-surface'
import { farGlass, farWinOff, farWindows, WIN_SCALE } from './far-windows'
import { coreIndex, decideFacade, emptyFacadeInfo, facadeOff, inCore, ROOF_EXTRA_CAP, ROOF_EXTRA_TRIS, type FacadeInfo } from './facade'

export const PIECE_MS = 1.5
/** Houses within this far of a road (the distance field, edge to wall) get windows, shutters, beams */
export const DETAIL_M = 70
/** Footprints within this far of a road are split into up to three rectangles (L, T, U shapes) */
export const PARTS_M = 150
/**
 * Most triangles a cell's buildings may cost BUILT. J13b: the caps apply to what is drawn (the cell's houses are drawn in sectors, so the
 * frustum drops the ones behind and beside the rider) and the ledger already prices built triangles through the live drawn / built ratio,
 * so the per-cell ask rises from 26k: Paris km 0.7 had 8.8k footprints in its nine cells and built 1.1k of them
 */
export const CELL_TRIS = 80000
/** Dense-cell rule (J11b): houses within this far of the route get windows, beyond it only the budget's first share does */
export const DETAIL_ROUTE_M = 220
/** Share of the cell's allowance that houses away from the route may spend on windows before the rest go plain */
export const DETAIL_SHARE = 0.45
/** J13: near the route the houses keep their windows only inside this share of the cell's budget; the rest of the budget is plain boxes
 * (a windowed house costs ~170 triangles, a box ~15: the windowed ones alone used up a dense cell's budget 40 houses in, leaving the street empty) */
export const DETAIL_ROUTE_SHARE = 0.6
/** A dense cell gives a church its windows and buttresses within this far of the route only (a church is one atomic piece, the dearest) */
const CHURCH_DETAIL_ROUTE_M = 90
/** How far the route is looked for from a house, metres (beyond it the house is just far) */
export const ROUTE_REACH_M = 300
/** Rectangles fitted per cell (the nearest to a road first): more cannot fit CELL_TRIS anyway */
export const RECT_MAX = 4000
/**
 * J13b: the houses this close to the route go first and are priced into the near grant (v1's near band): within WINDOWS_FACADE_M it has its windows, beyond it
 * windows while the cell's first share lasts and a plain roofed box after. A windowed block costs 130-1060 triangles, a plain one 30-75:
 * windows on all ~1200 houses within 120 m of Tibidabo's first kilometres would cost 300k on their own
 */
export const WINDOWS_ROUTE_M = 120
export const WINDOWS_FACADE_M = 40
/** The ledger's price of a plain house in the band, and the most a cell's near houses may ask */
export const NEAR_BLD_TRIS = 60
export const NEAR_BLD_MAX = 24_000
/**
 * J13b pass 3, building LOD: the rider's facades (within WINDOWS_FACADE_M of the route) are built twice, a plain roofed box in the
 * cell's mesh and the windowed house beside it. The cell's index draws the windowed one for the houses within BLD_LOD_M of the camera
 * (the last BLD_LOD_FADE_M of it a colour fade), while the world's BLD_LOD_RESERVE_TRIS lasts, and the plain box for the rest: one call per cell,
 * the cell priced at the plain cost. Tibidabo km 0.5 cut 894 of its near houses when each was priced windowed
 */
export const BLD_LOD_M = 130
/** P16: the windowed twin fades in over this band inside BLD_LOD_M (glass, door and shutters from the wall colour), no pop at the swap */
export const BLD_LOD_FADE_M = 30
/** P16: the radius the twins show within moves at most this many metres per metre ridden (the reserve cutting in or out never snaps a house) */
export const BLD_LOD_SLEW = 2
export const BLD_LOD_RESERVE_TRIS = 18_000
/** A windowed house's triangles from its footprint (measured: 10x8 m 2 levels 140, 20x14 5 levels 560, 30x20 7 levels 1060) */
export function windowedTris(ring: ReadonlyArray<readonly [number, number]>, levels: number): number {
  let per = 0
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % ring.length]
    per += Math.hypot(b[0] - a[0], b[1] - a[1])
  }
  return Math.min(1200, 40 + 1.4 * Math.min(per, 240) * Math.max(1, levels))
}

/** The houses the rider passes, as triangles for the ledger's near grant: footprints in the cell within WINDOWS_ROUTE_M of the route (windowed within WINDOWS_FACADE_M) */
export function* nearBuildingsWant(buildings: readonly Footprint[], b: { minX: number; maxX: number; minZ: number; maxZ: number }, routeDist: (x: number, z: number, maxR: number) => number): Steps<number> {
  let n = 0
  let mark = performance.now()
  for (let i = 0; i < buildings.length; i++) {
    const p = buildings[i].ring[0]
    if (!p || p[0] < b.minX || p[0] >= b.maxX || p[1] < b.minZ || p[1] >= b.maxZ) continue
    const rd = routeDist(p[0], p[1], WINDOWS_ROUTE_M + 1)
    // Priced plain: the windowed facades near the camera come out of the world's BLD_LOD_RESERVE_TRIS
    if (rd <= WINDOWS_ROUTE_M) n += NEAR_BLD_TRIS
    if (n >= NEAR_BLD_MAX) break
    if ((i & 63) === 63 && performance.now() - mark > PIECE_MS) {
      yield
      mark = performance.now()
    }
  }
  return Math.min(NEAR_BLD_MAX, Math.round(n))
}

/** Landmarks per cell, and the gaps between them (named, nameless) */
const MAX_LANDMARKS = 3
const LANDMARK_GAPS = [400, 700] as const
/** Farm set pieces per cell */
const MAX_PIECES = 10
/** Edge distance a church must keep from the strip, metres */
const CHURCH_EDGE_M = 2
const FLUSH_TRIS = 1500

// A small session-relative seed makes the first Park-Miller draw (wall
// colour) almost identical for a whole street. Mix metre-scale geographic
// coordinates so the same house also keeps its palette on another ride.
export function houseSeed(lng: number, lat: number): number {
  const x = Math.round(lng * 1e5)
  const y = Math.round(lat * 1e5)
  let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77)
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d)
  return (h ^ (h >>> 15)) >>> 0
}

// Broaden the local limewash and tile palette for the streamed villages.
const village = HOUSE_STYLES['franche-comte']
const STYLES = Object.fromEntries(Object.entries(HOUSE_STYLES).map(([k, v]) => [k, resolveStyle(v)])) as Record<HouseZone, ResolvedStyle>
STYLES['franche-comte'] = resolveStyle({
  ...village,
  walls: ['#ffedcb', '#e4cfac', '#f9f1dc', '#e6b694', '#dacbb9', '#facf96'],
  roof: { ...village.roof, colours: ['#ac5032', '#bf663e', '#787878', '#895347', '#995037'] },
  shutters: { colours: ['#537576', '#824932', '#658367', '#3e5e79', '#9c4e40'], share: 0.8 },
})

// Weatherboarding under the gable on some of the compact Jura houses.
// Reuse the same footprint and window budget for both detail levels.
const boarded: ResolvedStyle = {
  ...STYLES['franche-comte'],
  pitch: 0.85,
  gable: [0.255, 0.091, 0.042],
  roofShapes: [{ shape: 'gable', weight: 1 }],
}

/** Where the cell's zone colours come from: Europe's tuned zones until J10 brings the climate window */
export interface BuildingsEnv {
  zoneAt?: (lng: number, lat: number, alt: number) => HouseZone
  /** Set pieces ask the place (biome, dryness) of a farm; null without a climate window */
  placeAt?: (x: number, z: number, alt: number) => { region?: string; biome: string; dryness?: number } | null
  /** S4: the painted biome row (BiomeId, 'temperate' where the classifier left it) and the country of a point; absent: no regional facades */
  facadeAt?: (x: number, z: number) => { biome: string; country: string | null }
  maxTris?: number
}

export interface CellBuildingsInfo {
  audit?: { checked: number; bad: number; examples: string[] }
  houses: number
  /** Garden walls and planting charged against the cell's landscape lines. */
  gardenTris?: number
  churches: number
  landmarks: number
  pieces: number
  tris: number
  /** Footprints looked at, and why some were not drawn */
  candidates: number
  owned: number
  dropped: { road: number; water: number; neighbour: number; budget: number }
  /** J13b: houses within WINDOWS_ROUTE_M of the route drawn (windowed within WINDOWS_FACADE_M), and cut by the budget */
  nearWindowed?: number
  nearCut?: number
  /** J13b: the triangle allowance the cell built under */
  maxTris?: number
  /** J13b pass 3: facades built twice (plain box drawn far, windowed near the camera) and the windowed triangles kept aside */
  lodHouses?: number
  lodTris?: number
  /** The sweep over the finished mesh (data-clearance reads count) */
  clearance: { checked: number; count: number; dropped: number; worst: string[] }
  zones: Record<string, number>
  /** S4: the regional facades of this cell's houses: styles by id (FACADE_ROWS), houses in a town core, roofs by kind, the extra roof triangles (absent with ?w3dfacade=off) */
  facade?: FacadeInfo
  /** Main-thread ms of the whole step, and its longest piece (set by the cell builder) */
  ms: number
  maxPieceMs: number
  maxPieceAt: string
  /** Main-thread ms by step label (set by the cell builder) */
  by: Record<string, number>
}

/** Triangles flushed to typed arrays now and then */
class Sink {
  G = new TriBuilder(true)
  tris = 0
  private readonly p: Float32Array[] = []
  private readonly n: Float32Array[] = []
  private readonly c: Float32Array[] = []
  /** P17: the facade window frame per vertex, int16 x 4 (u, v, pitch at 1/32 m; the floor/door code whole) */
  private readonly w: Int16Array[] = []
  flush(): void {
    if (!this.G.p.length) return
    this.tris += this.G.p.length / 9
    this.p.push(Float32Array.from(this.G.p))
    this.n.push(Float32Array.from(this.G.n))
    this.c.push(Float32Array.from(this.G.c))
    this.w.push(packWin(this.G.w ?? []))
    this.G = new TriBuilder(true)
  }
  get total(): number {
    return this.tris + this.G.triangles
  }
  /** Join the chunks into one geometry, a piece per ~150k floats copied (a 60k-triangle cell is 1.6M floats) */
  *geometry(extra?: Sink): Steps<THREE.BufferGeometry | null> {
    this.flush()
    extra?.flush()
    if (!this.tris && !extra?.tris) return null
    let since = 0
    const join = function* <A extends Float32Array | Int16Array>(parts: A[], make: (n: number) => A): Steps<A> {
      const out = make(parts.reduce((a, b) => a + b.length, 0))
      let o = 0
      for (const a of parts) {
        out.set(a as never, o)
        o += a.length
        since += a.length
        if (since > 150_000) {
          since = 0
          yield
        }
      }
      return out
    }
    const f32 = (n: number) => new Float32Array(n)
    const g = new THREE.BufferGeometry()
    const more = <A,>(own: A[], o: A[] | undefined) => (o ? [...own, ...o] : own)
    g.setAttribute('position', new THREE.BufferAttribute(yield* join(more(this.p, extra?.p), f32), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(yield* join(more(this.n, extra?.n), f32), 3))
    g.setAttribute('color', new THREE.BufferAttribute(yield* join(more(this.c, extra?.c), f32), 3))
    g.setAttribute('aWin', new THREE.BufferAttribute(yield* join(more(this.w, extra?.w), (n) => new Int16Array(n)), 4))
    yield
    g.computeBoundingSphere()
    return g
  }
}

/** P17: the builder's window frames (u, v, pitch, code per vertex) as int16: metres at 1/32, the code as it is */
export function packWin(w: readonly number[]): Int16Array {
  const out = new Int16Array(w.length)
  for (let i = 0; i < w.length; i += 4) {
    out[i] = Math.round(w[i] * WIN_SCALE)
    out[i + 1] = Math.round(w[i + 1] * WIN_SCALE)
    out[i + 2] = Math.round(w[i + 2] * WIN_SCALE)
    out[i + 3] = w[i + 3]
  }
  return out
}

const ringHas = (ring: Array<[number, number]>, x: number, z: number) => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

export function createHouseMaterial(): THREE.MeshLambertMaterial {
  // PF3: warm window glow at a low sun (the glass of the windowed twins, within the 130 m near pass)
  // P17: the plain boxes carry a shader window grid at every distance (?w3dfarwin=off: blank boxes beyond the twins, as before)
  const far = !farWinOff()
  const facades = !facadeOff()
  const lit = windowGlow(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), far, facades)
  const m = far ? farWindows(lit, facades) : lit
  if (facades) villageSurface(m)
  m.userData.shared = true
  // S1: facades and roofs get the sun-facing edge rim (v2-look adoptMaterial grades them)
  m.userData.gradeRim = true
  return m
}

export interface BuildingsArgs {
  data: CellData
  cell: CellId
  ctx: BuildCtx
  /** The cell's profiled road lines (net.linesNear) and the distance-to-road raster */
  lines: readonly RoadLine[]
  gaps?: readonly { sx: number[]; sz: number[]; cls?: RoadLine['cls'] }[]
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  material: THREE.Material
  env?: BuildingsEnv
  /** Triangles the cell's houses may cost (the dense-cell rule); CELL_TRIS without it */
  maxTris?: number
  gardenCap?: number
  /** Distance from the route (metres, Infinity beyond `maxR`): houses near it keep priority and their windows */
  routeDist?: (x: number, z: number, maxR: number) => number
}

/** A house the cell life can use (smoke from the chimney, birds on the ridge): world x, y, z */
export interface HouseSiteV2 {
  rect: Rect
  zone: HouseZone
  /** Distance from the nearest road edge, metres */
  d: number
  chimney?: [number, number, number]
  ridge?: [[number, number, number], [number, number, number]]
}

/** What the next builders (trees, fields, life; J12 extras) reuse: the cell's clearance index and the standing footprints */
export interface BuildingsReuse {
  cc: CellClearance
  standing: Standing
  houses: HouseSiteV2[]
  /** The churches placed here (their flags go up in the life step); landmarks are not churches */
  churches: Array<{ rect: Rect; dials?: Dial[] }>
}

/** Houses kept for the life: the nearest to a road first, as many as the smoke caps can use */
const SITES_MAX = 160

export function* buildCellBuildings(a: BuildingsArgs): Steps<{ mesh: THREE.Mesh | null; info: CellBuildingsInfo; reuse: BuildingsReuse }> {
  const { data, cell, ctx, field, sampler, water, material } = a
  const env = a.env ?? {}
  const maxTris = a.maxTris ?? env.maxTris ?? CELL_TRIS
  const zoneAt = env.zoneAt ?? ((lng: number, lat: number, alt: number) => houseFamily(lng, lat, alt, null))
  const info: CellBuildingsInfo = {
    houses: 0,
    churches: 0,
    landmarks: 0,
    pieces: 0,
    tris: 0,
    candidates: 0,
    owned: 0,
    dropped: { road: 0, water: 0, neighbour: 0, budget: 0 },
    maxTris,
    clearance: { checked: 0, count: 0, dropped: 0, worst: [] },
    zones: {},
    ms: 0,
    maxPieceMs: 0,
    maxPieceAt: '',
    by: {},
  }
  const audit = engineDebug().hooks ? { checked: 0, bad: 0, examples: [] as string[] } : null
  if (audit) info.audit = audit
  const inspect = (mesh: TriBuilder, start: number, ground: number[], lng: number, lat: number) => {
    if (!audit) return
    audit.checked++
    const issue = buildingCheck(mesh.p, start, ground)
    if (!issue) return
    audit.bad++
    if (audit.examples.length < 3) audit.examples.push(issue + ' ' + lat.toFixed(5) + ',' + lng.toFixed(5))
  }
  const t00 = performance.now()
  let mark = performance.now()
  const tired = () => performance.now() - mark > PIECE_MS
  let label = 'buildings'
  const rested = () => {
    stepLabel.now = label
    mark = performance.now()
  }
  const { bounds, proj } = ctx
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const edge = (x: number, z: number) => (field ? field.at(x, z) : Infinity)

  // The clearance rule over every road of the cell, indexed in pieces
  stepLabel.now = label = 'buildings clearance'
  const grow = 30
  const cc = new CellClearance({ minX: bounds.minX - grow, maxX: bounds.maxX + grow, minZ: bounds.minZ - grow, maxZ: bounds.maxZ + grow })
  // An unmatched GPX segment is drawn as a surface road too. Give it
  // the same exclusion corridor as mapped streets, including eaves.
  for (const gap of a.gaps ?? []) {
    const y = gap.sx.map((x, i) => ground(x, gap.sz[i]))
    cc.addLine({ cls: gap.cls ?? 'path', sx: gap.sx, sz: gap.sz, profile: { y, kind: y.map(() => 'ground') } })
  }
  for (let i = 0; i < a.lines.length; i++) {
    cc.addLine(a.lines[i])
    if (tired()) {
      yield
      rested()
    }
  }
  yield
  rested()

  const sink = new Sink()
  // The windowed twins of the rider's facades (building LOD): [x, z, plain from, plain to, windowed from, windowed to] in triangles
  const dsink = new Sink()
  const twins: number[][] = []
  const fades: Array<TwinFade | null> = []
  const standing = new Standing()
  const blocked = (r: Rect) => cc.footBlocked(r, ground) || (water !== null && waterBlocked(water, r))
  const houseTops: Array<{ x: number; z: number; top: number }> = []
  const houseSites: HouseSiteV2[] = []
  const farmSites: Array<{ rect: Rect; zone: HouseZone }> = []
  const churchFeet = new Set<Footprint>()
  const churchRects: Array<{ dials: Dial[]; rect: Rect }> = []
  const buildings = data.mvtOk ? data.mvt.buildings : []

  // ---------- footprints as rectangles that this cell owns ----------
  stepLabel.now = label = 'buildings rects'
  const cand: Array<{ b: Footprint; rect: Rect; d: number; rd: number; rank: number; split: boolean }> = []
  // Only the nearest ones to a road can fit the triangle budget (houses go nearest first): sort by a cheap
  // first-vertex distance and fit rectangles for the first RECT_MAX in this cell's reach
  const near: Array<{ b: Footprint; d0: number }> = []
  // The route question is asked per house (the world's answer is instant while the route is far). J13b: in every cell, not only a
  // budgeted one: Paris km 0.7 at CELL_TRIS dropped the houses the rider passes by the road-first order (35k cut, none windowed)
  const routeNear = a.routeDist !== undefined
  const budgeted = routeNear && maxTris < CELL_TRIS
  for (let i = 0; i < buildings.length; i++) {
    if (i % 50 === 49 && tired()) {
      yield
      rested()
    }
    const b = buildings[i]
    info.candidates++
    const p0 = b.ring[0]
    // Far outside the cell (a neighbour's, from the tile buffer): no need to fit a rectangle
    if (!p0 || p0[0] < bounds.minX - 150 || p0[0] > bounds.maxX + 150 || p0[1] < bounds.minZ - 150 || p0[1] > bounds.maxZ + 150) {
      info.dropped.neighbour++
      continue
    }
    // In a budgeted cell the RECT_MAX cut keeps the houses the rider passes first: in a dense town every house is a few metres
    // from some road, so "nearest a road" alone cuts at random and left the km 2.0 stretch of the Paris route without buildings
    const rd0 = routeNear ? a.routeDist!(p0[0], p0[1], ROUTE_REACH_M) : Infinity
    near.push({ b, d0: rd0 <= ROUTE_REACH_M ? rd0 : ROUTE_REACH_M + edge(p0[0], p0[1]) })
  }
  yield
  rested()
  stepLabel.now = label = 'buildings rects sort'
  near.sort((p, q) => p.d0 - q.d0)
  yield
  rested()
  stepLabel.now = label = 'buildings rects fit'
  if (near.length > RECT_MAX) {
    info.dropped.budget += near.length - RECT_MAX
    near.length = RECT_MAX
  }
  const blocks = new Map<number, (typeof cand)[number]>()
  for (let i = 0; i < near.length; i++) {
    if (tired()) {
      yield
      rested()
    }
    const b = near[i].b
    const rect = minAreaRect(b.ring)
    if (!rect) continue
    if (rect.cx < bounds.minX - 1 || rect.cx > bounds.maxX + 1 || rect.cz < bounds.minZ - 1 || rect.cz > bounds.maxZ + 1) {
      info.dropped.neighbour++
      continue
    }
    const [lng, lat] = proj.toLngLat(rect.cx, rect.cz)
    if (!ownsPoint(lng, lat, cell)) {
      info.dropped.neighbour++
      continue
    }
    info.owned++
    const d = edge(rect.cx, rect.cz)
    const rd = routeNear ? a.routeDist!(rect.cx, rect.cz, ROUTE_REACH_M) : Infinity
    // An L, T or U footprint becomes up to three rectangles when its turn comes (the houses loop): the cut search is the dearest
    // step per footprint, and a dense cell only draws a tenth of its candidates
    const rank = frontageRank(rect, rd)
    const entry = { b, rect, d, rd, rank, split: d < PARTS_M }
    if (budgeted && rd < WINDOWS_ROUTE_M) {
      // Give each stretch of street a chance before filling in a second
      // row on a block that's already well represented.
      const k = Math.floor((rect.cx - bounds.minX) / 48) * 1024 + Math.floor((rect.cz - bounds.minZ) / 48)
      const best = blocks.get(k)
      if (!best || rank < best.rank || (rank === best.rank && d < best.d)) blocks.set(k, entry)
    }
    cand.push(entry)
  }
  // Nearest the route first (a house the rider passes is worth more than one nearer some side street); the cells the
  // route does not reach keep the J9 order, nearest a road first
  stepLabel.now = label = 'buildings rects order'
  for (const c of blocks.values()) c.rank = Math.max(0, c.rank - 14)
  const geoWindows = farWinOff()
  cand.sort((p, q) => p.rank - q.rank || p.rd - q.rd || p.d - q.d)

  // ---------- churches and landmarks first: each takes its footprint ----------
  stepLabel.now = label = 'buildings churches'
  const sites: Array<{ x: number; z: number; foot: Footprint | null; landmark: LandmarkKind | null }> = []
  const landmarkAt: Array<{ x: number; z: number }> = []
  if (data.mvtOk) {
    const named = data.mvt.churches.filter((c) => c.name)
    const nameless = data.mvt.churches.filter((c) => !c.name).sort((p, q) => edge(p.x, p.z) - edge(q.x, q.z))
    // The footprints near a church by first vertex, on an 80 m grid: a dense tile holds thousands, and each church used to walk them all in one piece
    const grid = new Map<number, Footprint[]>()
    const gk = (gx: number, gz: number) => gx * 100_003 + gz
    for (const b of buildings) {
      const k = gk(Math.floor(b.ring[0][0] / 80), Math.floor(b.ring[0][1] / 80))
      const bucket = grid.get(k)
      if (bucket) bucket.push(b)
      else grid.set(k, [b])
    }
    yield
    rested()
    for (const ch of [...named, ...nameless]) {
      if (tired()) {
        yield
        rested()
      }
      const [lng, lat] = proj.toLngLat(ch.x, ch.z)
      const ownsSite = ownsPoint(lng, lat, cell)
      const zone = zoneAt(lng, lat, ground(ch.x, ch.z))
      const decided = churchFits(zone) ? (isChurchName(ch.name) ? 'church' : null) : landmarkFor(zone, ch.name)
      if (!decided) continue
      const asLandmark = decided !== 'church' || !churchFits(zone)
      if (asLandmark) {
        const gap = ch.name ? LANDMARK_GAPS[0] : LANDMARK_GAPS[1]
        if (landmarkAt.length >= MAX_LANDMARKS || landmarkAt.some((p) => Math.hypot(p.x - ch.x, p.z - ch.z) < gap)) continue
      }
      let foot: Footprint | null = null
      let best = 30
      const gx = Math.floor(ch.x / 80)
      const gz = Math.floor(ch.z / 80)
      const around: Footprint[] = []
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) around.push(...(grid.get(gk(gx + i, gz + j)) ?? []))
      for (const b of around) {
        const [bx, bz] = b.ring[0]
        if (Math.abs(bx - ch.x) > 80 || Math.abs(bz - ch.z) > 80) continue
        if (ringHas(b.ring, ch.x, ch.z)) {
          foot = b
          break
        }
        let cx = 0
        let cz = 0
        for (const [x, z] of b.ring) {
          cx += x
          cz += z
        }
        const dd = Math.hypot(cx / b.ring.length - ch.x, cz / b.ring.length - ch.z)
        if (dd < best) {
          best = dd
          foot = b
        }
      }
      // POI and footprint centre may fall in different cells. Only the POI
      // owner draws the church, but neither tile should draw it as a house.
      if (!ownsSite) {
        if (foot && ringHas(foot.ring, ch.x, ch.z)) churchFeet.add(foot)
        continue
      }
      if (foot && churchFeet.has(foot)) continue
      if (foot) churchFeet.add(foot)
      if (asLandmark) landmarkAt.push({ x: ch.x, z: ch.z })
      sites.push({ x: ch.x, z: ch.z, foot, landmark: decided === 'church' ? null : decided })
    }
  }

  // Reserve surveyed sites before house fitting. A buffered duplicate or a
  // neighbouring house nudged off the road must yield to the landmark.
  // Unmatched points still have to fit around the existing houses.
  const reserved: Array<{ rect: Rect; towerEnd: -1 | 1; landmark: LandmarkKind | null }> = []
  const reserve = (site: (typeof sites)[number]) => {
    const placed = placeChurchHere(site.foot?.ring ?? null, site.x, site.z, edge)
    if (!placed) return
    const from = awayPoint(edge, placed.rect.cx, placed.rect.cz)
    const pushed = pushChurchClear(placed.rect, blocked, from)
    if (!pushed) {
      info.dropped.road++
      return
    }
    const rect = standing.clear(pushed)
    if (!rect || (rect !== pushed && blocked(rect))) {
      info.dropped.neighbour++
      return
    }
    standing.add(rect)
    reserved.push({ rect, towerEnd: placed.towerEnd, landmark: site.landmark })
  }
  const fallback: typeof sites = []
  for (const site of sites) {
    if (tired()) {
      yield
      rested()
    }
    if (site.foot && ringHas(site.foot.ring, site.x, site.z)) reserve(site)
    else fallback.push(site)
  }
  // ---------- houses ----------
  stepLabel.now = label = 'buildings houses'
  // S4: the region's facade and roof of each house, chosen once here and handed to the box and to the twin alike (?w3dfacade=off: none)
  const facadeAt = facadeOff() ? undefined : env.facadeAt
  const coreOf = facadeAt ? coreIndex(buildings) : null
  const places = data.mvtOk ? (data.mvt.places ?? []) : []
  const fxInfo = emptyFacadeInfo()
  if (facadeAt) info.facade = fxInfo
  for (let ci = 0; ci < cand.length; ci++) {
    const c = cand[ci]
    // J13b: the near band comes first (route order) and is priced plain past the facades (nearBuildingsWant), so it fits the grant
    if (sink.total >= maxTris) {
      info.dropped.budget++
      if (c.rd < WINDOWS_ROUTE_M) info.nearCut = (info.nearCut ?? 0) + 1
      continue
    }
    if (churchFeet.has(c.b)) continue
    if (tired()) {
      yield
      rested()
    }
    if (c.split) {
      c.split = false
      const parts = footprintRects(c.b.ring, 3, c.rect)
      if (parts.length > 1) {
        c.rect = parts[0]
        // The other wings follow at once, in the same place of the order
        cand.splice(ci + 1, 0, ...parts.slice(1).map((rect) => ({ b: c.b, rect, d: c.d, rd: c.rd, rank: c.rank, split: false })))
      }
    }
    // A house in a street narrower than the drawn road is nudged off it, dropped when that is not enough
    const nudged = nudgeOffRoad(c.rect, rectProbes, edgeNearest(edge), 0.6, 3)
    if (!nudged) {
      info.dropped.road++
      continue
    }
    const clear = standing.clear(nudged)
    if (!clear) {
      info.dropped.neighbour++
      continue
    }
    if (cc.footBlocked(clear, ground, undefined, houseClearanceHeight(c.b, clear.d))) {
      info.dropped.road++
      continue
    }
    if (water && waterBlocked(water, clear)) {
      info.dropped.water++
      continue
    }
    const gnd = rectProbes(clear).slice(0, 5).map(([x, z]) => ground(x, z))
    const kind = houseKind(clear, c.b.levels)
    const [lng, lat] = proj.toLngLat(clear.cx, clear.cz)
    const zone = zoneAt(lng, lat, gnd[4])
    const out: HouseOut = {}
    // The distant twin has the same roof and a continuous wall on each
    // side. Its packed bay coordinates draw every storey in the shader.
    // In a dense tile spend the second mesh only on street-facing homes.
    const inStreet = c.rd < WINDOWS_ROUTE_M
    const near = !inStreet && c.d < DETAIL_M && (sink.total < maxTris * (c.rd < DETAIL_ROUTE_M ? DETAIL_ROUTE_SHARE : DETAIL_SHARE) || maxTris >= CELL_TRIS)
    const plain = !near && maxTris < CELL_TRIS && (inStreet || sink.total >= maxTris * DETAIL_SHARE)
    const seed = houseSeed(lng, lat)
    const style = zone === 'franche-comte' && kind === 'house' && c.b.levels <= 2 && seed % 3 === 0
      ? boarded : STYLES[zone]
    let fx: HouseFacade | undefined
    if (facadeAt && coreOf) {
      const at = facadeAt(clear.cx, clear.cz)
      fx = decideFacade({ biome: at.biome, country: at.country, core: inCore(coreOf, places, clear.cx, clear.cz), levels: c.b.levels, kind })
      if (fx.roof && fxInfo.roofTris + ROOF_EXTRA_TRIS[fx.roof.kind] > ROOF_EXTRA_CAP) fx = { ...fx, roof: undefined }
    }
    // A tall block can cost a thousand extra triangles of glass alone.
    // In a dense area keep that second mesh for the kerbside row. Beyond
    // it the facade shader already draws the windows, shutters and sills.
    const reach = fx && kind === 'block' ? 18 : WINDOWS_FACADE_M
    const twin = inStreet && (!budgeted || frontageRank(clear, c.rd) < reach || geoWindows)
    const p0 = sink.total
    if (addHouse(sink.G, style, { roads: cc.rc, rect: clear, levels: c.b.levels, kind, ground: gnd, height: c.b.height, rnd: seeded(seed), details: near, lod: plain, out: twin ? {} : out, facade: fx, streetGround: ground, streetDist: !routeNear && near && c.d < 55 ? edge : undefined })) {
      if (fx) {
        fxInfo.styles[fx.style]++
        if (fx.core) fxInfo.core++
        if (fx.roof) {
          fxInfo.roofs[fx.roof.kind]++
          fxInfo.roofTris += ROOF_EXTRA_TRIS[fx.roof.kind]
        }
      }
      if (twin) {
        const p1 = sink.total
        const d0 = dsink.total
        addHouse(dsink.G, style, { roads: cc.rc, rect: clear, levels: c.b.levels, kind, ground: gnd, height: c.b.height, rnd: seeded(seed), details: true, lod: false, out, facade: fx, streetGround: ground, streetDist: c.rd < 55 ? edge : undefined })
        twins.push([clear.cx, clear.cz, p0, p1, d0, dsink.total])
        fades.push(detailFade(sink.G, p0 - sink.tris, dsink.G, d0 - dsink.tris, style))
        if (dsink.G.triangles > FLUSH_TRIS) dsink.flush()
      }
      if (audit) inspect(sink.G, (p0 - sink.tris) * 9, gnd, lng, lat)
      info.houses++
      if (c.rd < WINDOWS_ROUTE_M) info.nearWindowed = (info.nearWindowed ?? 0) + 1
      info.zones[zone] = (info.zones[zone] ?? 0) + 1
      houseTops.push({ x: clear.cx, z: clear.cz, top: c.b.levels * 2.8 + 5 })
      standing.add(clear)
      if (houseSites.length < SITES_MAX && c.d < 220) houseSites.push({ rect: clear, zone, d: c.d, chimney: out.chimney, ridge: out.ridge })
      if (c.d < 350) farmSites.push({ rect: clear, zone })
      if (sink.G.triangles > FLUSH_TRIS) sink.flush()
    }
  }

  // ---------- churches and landmarks ----------
  stepLabel.now = label = 'buildings churches'
  for (const site of fallback) {
    if (tired()) {
      yield
      rested()
    }
    reserve(site)
  }
  for (const { rect, towerEnd, landmark } of reserved) {
    if (tired()) {
      yield
      rested()
    }
    const gnd = rectProbes(rect).slice(0, 5).map(([x, z]) => ground(x, z))
    const [lng, lat] = proj.toLngLat(rect.cx, rect.cz)
    const zone = zoneAt(lng, lat, gnd[4])
    const rnd = seeded(Math.round(rect.cx * 13 + rect.cz))
    const first = sink.G.p.length
    if (landmark) {
      addLandmark(sink.G, landmark, { rect, ground: gnd, rnd })
      info.landmarks++
    } else {
      let around = 0
      for (const h of houseTops) if (Math.abs(h.x - rect.cx) < 150 && Math.abs(h.z - rect.cz) < 150) around = Math.max(around, h.top)
      // A dense cell's churches keep their windows and buttresses near the route only: a Paris church is some of the dearest single pieces
      const detailed = !budgeted || a.routeDist!(rect.cx, rect.cz, ROUTE_REACH_M) < CHURCH_DETAIL_ROUTE_M
      const dials: Dial[] = []
      addChurch(sink.G, churchStyleFor(zone, lng, lat), { rect, ground: gnd, towerH: towerHeight(around, rect.w * rect.d), rnd, details: detailed, towerEnd, dials })
      info.churches++
      churchRects.push({ rect, dials })
    }
    if (audit) inspect(sink.G, first, gnd, lng, lat)
    if (sink.G.triangles > FLUSH_TRIS) sink.flush()
  }

  // ---------- farm set pieces behind lone farmhouses (zones with farms; none in Europe's tuned zones) ----------
  stepLabel.now = label = 'buildings pieces'
  for (const h of farmSites) {
    if (info.pieces >= MAX_PIECES) break
    if (tired()) {
      yield
      rested()
    }
    const fam = h.zone
    if (fam !== 'outback' && fam !== 'africa-farm' && fam !== 'cape-dutch' && fam !== 'na-clapboard' && fam !== 'central-asia') continue
    const lone = standing.near({ ...h.rect, w: 140, d: 140 }).every((o) => o === h.rect || Math.hypot(o.cx - h.rect.cx, o.cz - h.rect.cz) >= 70)
    if (!lone) continue
    const rnd = seeded(Math.round(h.rect.cx * 7 + h.rect.cz * 13) + 4049)
    const gy = ground(h.rect.cx, h.rect.cz)
    const kinds = farmsteadPieces(fam, env.placeAt ? env.placeAt(h.rect.cx, h.rect.cz, gy) : null, rnd)
    if (!kinds.length) continue
    // Behind the house, away from the nearest road, then along its axis for each next piece
    const from = awayPoint(edge, h.rect.cx, h.rect.cz)
    let ax = h.rect.cx - from.x
    let az = h.rect.cz - from.z
    const L = Math.hypot(ax, az) || 1
    ax /= L
    az /= L
    let along = -14
    for (const kind of kinds) {
      const [pw, pd] = pieceSize(kind)
      const back = Math.max(h.rect.w, h.rect.d) / 2 + pd / 2 + 6 + rnd() * 8
      const x = h.rect.cx + ax * back - az * along
      const z = h.rect.cz + az * back + ax * along
      along += pw + 4
      const rect: Rect = { cx: x, cz: z, w: pw, d: pd, ux: h.rect.ux, uz: h.rect.uz }
      if (standing.clear(rect) !== rect || blocked(rect) || edge(x, z) < Math.max(pw, pd) / 2 + 2) continue
      const ys = rectProbes(rect).slice(0, 5).map(([px, pz]) => ground(px, pz))
      addSetPiece(sink.G, kind, { x, z, ux: h.rect.ux, uz: h.rect.uz, y0: Math.min(...ys), y1: Math.max(...ys), rnd })
      info.pieces++
      standing.add(rect)
    }
  }
  yield
  rested()

  // Use a share of the wall and hedge allowance after all the mapped
  // structures. No footprint loses its place and the mesh stays stable.
  const start = sink.total
  // Rank by the garden space available between the wall and the kerb.
  // A centre 12 m away with a 10 m frontage beats a shed on the pavement.
  const room = (site: HouseSiteV2) => Math.abs(site.d - site.rect.d / 2 - 5)
  const plots = a.gardenCap ? houseSites.filter(h => h.d <= 32 && h.rect.d >= 6.5 && h.rect.w <= 25) : []
  plots.sort((a, b) => room(a) - room(b))
  for (const site of plots) {
    if (sink.total - start + GARDEN_TRIS > (a.gardenCap ?? 0)) break
    if (a.routeDist && a.routeDist(site.rect.cx, site.rect.cz, 60) > 48) continue
    if (tired()) {
      yield
      rested()
    }
    const plot = addGarden(sink.G, site, {
      ground, edge, roads: cc.rc, near: r => standing.near(r),
      allowed: (x, z) => x > bounds.minX && x < bounds.maxX && z > bounds.minZ && z < bounds.maxZ && !water?.waterAt(x, z),
    })
    if (plot) standing.add(plot)
  }
  info.gardenTris = sink.total - start

  // ---------- the mesh, then the clearance sweep over it (the net under the placement rules) ----------
  stepLabel.now = label = 'buildings mesh'
  const g = yield* sink.geometry(dsink)
  rested()
  info.tris = sink.tris
  if (twins.length) {
    info.lodHouses = twins.length
    info.lodTris = dsink.tris
  }
  let mesh: THREE.Mesh | null = null
  if (g) {
    mesh = new THREE.Mesh(g, material)
    mesh.matrixAutoUpdate = false
    mesh.userData.kind = 'buildings'
    mesh.userData.sideSlack = 0.8
    yield
    rested()
    stepLabel.now = label = 'buildings sweep'
    const res = yield* sweepClearanceSteps(mesh, cc.rc)
    info.clearance = { checked: res.checked, count: res.count, dropped: res.dropped, worst: res.violations.slice(0, 5).map((v) => `${v.kind} @${v.x.toFixed(0)},${v.y.toFixed(1)},${v.z.toFixed(0)} by ${v.by.toFixed(2)}`) }
    // After the sweep (it collapses the non-indexed triangles in place): the index that picks plain or windowed per twin
    if (twins.length) {
      yield
      rested()
      stepLabel.now = label = 'buildings index'
      mesh.userData.bldLod = buildingLod(g, sink.tris, twins, fades)
      mesh.userData.bldLodArgs = { mainTris: sink.tris, twins, fades }
    }
  }
  info.ms = performance.now() - t00
  return { mesh, info, reuse: { cc, standing, houses: houseSites, churches: churchRects } }
}

/** The triangles of a windowed twin that fade in: their index inside the twin, the colour they have, and the wall colour they fade from */
export interface TwinFade {
  at: number[]
  from: number[]
  wall: Rgb
  /** P17: the colour each one fades in from: the box's shader pane for the glass (farGlass of the wall), the wall for the door and shutters */
  start: number[]
}

/**
 * Which triangles of the windowed house (from tri `d0` of `dG`) are detail the plain box lacks and have the glass, door or shutter
 * colour, and the wall colour of the plain box (from tri `p0` of `pG`) they fade from. Null: nothing to fade
 */
export function detailFade(pG: TriBuilder, p0: number, dG: TriBuilder, d0: number, style: ResolvedStyle): TwinFade | null {
  let wall: Rgb | null = null
  for (let k = p0; k < pG.triangles; k++) {
    if (Math.abs(pG.n[k * 9 + 1]) < 0.3) {
      wall = [pG.c[k * 9], pG.c[k * 9 + 1], pG.c[k * 9 + 2]]
      break
    }
  }
  wall ??= style.walls[0]
  const fading = [style.glass, style.door, ...style.shutters]
  const at: number[] = []
  const from: number[] = []
  const start: number[] = []
  const pane = farGlass(wall)
  for (let k = d0; k < dG.triangles; k++) {
    const r = dG.c[k * 9]
    const g = dG.c[k * 9 + 1]
    const b = dG.c[k * 9 + 2]
    if (fading.some((c) => c[0] === r && c[1] === g && c[2] === b)) {
      at.push(k - d0)
      from.push(r, g, b)
      // The facade panes leave the box's shader pane; the attic pane in a gable end (tagged -2) and the rest leave the wall
      const isGlass = r === style.glass[0] && g === style.glass[1] && b === style.glass[2] && !(dG.w && dG.w[k * 12 + 2] < -1.5)
      start.push(...(isGlass ? pane : wall))
    }
  }
  return at.length ? { at, from, wall, start } : null
}

/**
 * The building LOD over a cell mesh of `mainTris` triangles followed by the windowed twins: an index drawing every main triangle
 * except the plain boxes whose twin is on, then those twins. `lod(x, z, budget)` shows the twins within a radius of (x, z), nearest
 * first, while their extra triangles fit `budget`, rewrites the index when the set changed, and returns the extra spent.
 * P16: no pop. The radius is BLD_LOD_M, cut to the distance of the first twin that does not fit the budget, and it moves at most
 * BLD_LOD_SLEW m per metre the rider moved (snapping past 60 m). A twin enters at the radius with its glass, door and shutters in the
 * wall colour and takes its own colours over the BLD_LOD_FADE_M inside (`fades`, one per twin, from detailFade; vertex colours only)
 */
export function buildingLod(g: THREE.BufferGeometry, mainTris: number, twins: readonly number[][], fades: ReadonlyArray<TwinFade | null> = [], tailFrom = -1): (x: number, z: number, budget: number) => number {
  const total = g.getAttribute('position').count / 3
  // F4: triangles appended after the twins (landscape lines) are always drawn
  const tail = tailFrom >= 0 && tailFrom < total ? tailFrom : total
  const arr = total * 3 < 65536 ? new Uint16Array(total * 3) : new Uint32Array(total * 3)
  const index = new THREE.BufferAttribute(arr, 1)
  index.setUsage(THREE.DynamicDrawUsage)
  g.setIndex(index)
  const colour = g.getAttribute('color') as THREE.BufferAttribute
  const col = colour.array as Float32Array
  const on = new Uint8Array(twins.length)
  const blank = farWinOff()
  // The fade last written per twin, in 1/16: the geometry is built at 1
  const cur = new Uint8Array(twins.length).fill(16)
  const write = () => {
    let n = 0
    const copy = (a: number, b: number) => {
      for (let v = a * 3; v < b * 3; v++) arr[n++] = v
    }
    let cursor = 0
    for (let j = 0; j < twins.length; j++) {
      copy(cursor, twins[j][2])
      if (!on[j]) copy(twins[j][2], twins[j][3])
      cursor = twins[j][3]
    }
    copy(cursor, mainTris)
    for (let j = 0; j < twins.length; j++) if (on[j]) copy(mainTris + twins[j][4], mainTris + twins[j][5])
    copy(tail, total)
    g.setDrawRange(0, n)
    index.needsUpdate = true
  }
  write()
  const dist = new Float64Array(twins.length)
  const order: number[] = []
  let rad = 0
  let lastBudget = NaN
  let lastExtra = 0
  let lastX = NaN
  let lastZ = NaN
  return (x, z, budget) => {
    const moved = Number.isNaN(lastX) ? Infinity : Math.hypot(x - lastX, z - lastZ)
    if (moved === 0 && budget === lastBudget) return lastExtra
    lastBudget = budget
    lastX = x
    lastZ = z
    order.length = 0
    for (let j = 0; j < twins.length; j++) {
      const dx = twins[j][0] - x, dz = twins[j][1] - z
      const d2 = dx * dx + dz * dz
      if (d2 >= (BLD_LOD_M + BLD_LOD_FADE_M) ** 2) {
        dist[j] = Infinity
        continue
      }
      dist[j] = Math.sqrt(d2)
      order.push(j)
    }
    order.sort((p, q) => dist[p] - dist[q])
    // The radius the budget allows: the first twin that does not fit (nearest first) ends it
    let target = BLD_LOD_M
    let spent = 0
    for (const j of order) {
      if (dist[j] >= target) break
      const more = twins[j][5] - twins[j][4] - (twins[j][3] - twins[j][2])
      if (spent + more > budget) {
        target = dist[j]
        break
      }
      spent += more
    }
    if (moved > 60) rad = target
    else rad += Math.max(-BLD_LOD_SLEW * moved, Math.min(BLD_LOD_SLEW * moved, target - rad))
    let flipped = false
    let lo = Infinity
    let hi = 0
    let extra = 0
    for (let j = 0; j < twins.length; j++) {
      const q = Math.round(Math.max(0, Math.min(1, (rad - dist[j]) / BLD_LOD_FADE_M)) * 16)
      const want = q > 0 ? 1 : 0
      if (want !== on[j]) {
        on[j] = want
        flipped = true
      }
      if (!want) continue
      extra += twins[j][5] - twins[j][4] - (twins[j][3] - twins[j][2])
      const f = fades[j]
      if (!f || q === cur[j]) continue
      cur[j] = q
      const k = q / 16
      const base = (mainTris + twins[j][4]) * 9
      // P17: the glass leaves the box's shader pane, not the bare wall (?w3dfarwin=off: the wall, as before)
      const s = blank ? f.wall : null
      for (let i = 0; i < f.at.length; i++) {
        const o = base + f.at[i] * 9
        const s0 = s ? s[0] : f.start[i * 3]
        const s1 = s ? s[1] : f.start[i * 3 + 1]
        const s2 = s ? s[2] : f.start[i * 3 + 2]
        for (let v = 0; v < 3; v++) {
          col[o + v * 3] = s0 + (f.from[i * 3] - s0) * k
          col[o + v * 3 + 1] = s1 + (f.from[i * 3 + 1] - s1) * k
          col[o + v * 3 + 2] = s2 + (f.from[i * 3 + 2] - s2) * k
        }
      }
      lo = Math.min(lo, base)
      hi = Math.max(hi, (mainTris + twins[j][5]) * 9)
    }
    // A twin that went off is rebuilt from the wall colour when it comes back
    for (let j = 0; j < twins.length; j++) if (!on[j] && cur[j] !== 0 && fades[j]) cur[j] = 0
    if (hi > lo) {
      colour.clearUpdateRanges()
      colour.addUpdateRange(lo, hi - lo)
      colour.needsUpdate = true
    }
    if (flipped) write()
    lastExtra = extra
    return extra
  }
}

/**
 * Where a church stands: with its footprint it stays there (the nave slides inside it, away from the
 * road, then moves the least that clears the strip); without one a village-sized church is laid along
 * the nearest road and pushed off it. The tower goes at the end away from the road. Null: no room
 */
function placeChurchHere(foot: Array<[number, number]> | null, x: number, z: number, edge: (x: number, z: number) => number): { rect: Rect; towerEnd: -1 | 1 } | null {
  let rect: Rect | null = foot ? minAreaRect(foot) : null
  if (foot && (!rect || rect.w > 90)) return null
  if (!rect) {
    const n = awayPoint(edge, x, z)
    let tx = -(z - n.z)
    let tz = x - n.x
    const l = Math.hypot(tx, tz)
    if (l < 1e-6) {
      tx = 1
      tz = 0
    } else {
      tx /= l
      tz /= l
    }
    rect = { cx: x, cz: z, w: 20, d: 10, ux: tx, uz: tz }
  }
  if (rect.w < 10 || rect.d < 6) rect = { ...rect, w: Math.max(rect.w, 14), d: Math.max(rect.d, 8) }
  const full = rect
  if (foot) rect = { ...rect, w: Math.min(rect.w, 30), d: Math.min(rect.d, 13, Math.max(8, rect.w * 0.45)) }
  const dPlus = edge(rect.cx + rect.ux * rect.w, rect.cz + rect.uz * rect.w)
  const dMinus = edge(rect.cx - rect.ux * rect.w, rect.cz - rect.uz * rect.w)
  const towerEnd: -1 | 1 = dPlus > dMinus ? 1 : -1
  if (foot) {
    let best: { rect: Rect; towerEnd: -1 | 1 } | null = null
    let bestMove = Infinity
    for (const te of [towerEnd, -towerEnd as -1 | 1]) {
      const probesOf = (r: Rect) => churchProbes(r, te)
      const slid = slideNave(full, rect, probesOf, edge, CHURCH_EDGE_M)
      const moved = moveClear(slid, probesOf, edge, CHURCH_EDGE_M, 9)
      if (!moved) continue
      const move = Math.hypot(moved.cx - full.cx, moved.cz - full.cz)
      if (move < bestMove - 0.5) {
        best = { rect: moved, towerEnd: te }
        bestMove = move
      }
    }
    return best
  }
  const probesOf = (r: Rect) => churchProbes(r, towerEnd)
  const bad = (r: Rect) => probesOf(r).some(([px, pz]) => edge(px, pz) < CHURCH_EDGE_M)
  for (let tries = 0; tries < 8 && bad(rect); tries++) {
    const n = awayPoint(edge, rect.cx, rect.cz)
    const ax: number = rect.cx - n.x
    const az: number = rect.cz - n.z
    const len: number = Math.hypot(ax, az) || 1
    rect = { ...rect, cx: rect.cx + (ax / len) * 4, cz: rect.cz + (az / len) * 4 }
  }
  return bad(rect) ? null : { rect, towerEnd }
}

/**
 * F4: vertex-coloured triangles (flat normals, no window frame) appended to the cell's buildings mesh, so a cell with no props mesh
 * of its own draws its landscape lines with no extra draw call. The geometry is replaced (typed arrays cannot grow); with a building
 * LOD index the LOD is made again over the longer geometry and the new closure is returned (the caller re-publishes it)
 */
export function appendToBuildings(mesh: THREE.Mesh, p: readonly number[], c: readonly number[]): ((x: number, z: number, budget: number) => number) | null {
  const g = mesh.geometry
  const pos = g.getAttribute('position') as THREE.BufferAttribute
  const nor = g.getAttribute('normal') as THREE.BufferAttribute
  const col = g.getAttribute('color') as THREE.BufferAttribute
  const win = g.getAttribute('aWin') as THREE.BufferAttribute | undefined
  const n0 = pos.count
  const add = p.length / 3
  const cat = <A extends Float32Array | Int16Array>(old: A, extra: ArrayLike<number>, make: (n: number) => A): A => {
    const out = make(old.length + extra.length)
    out.set(old as never)
    out.set(extra as never, old.length)
    return out
  }
  const f32 = (n: number) => new Float32Array(n)
  const nn = new Float32Array(p.length)
  for (let t = 0; t < add; t += 3) {
    const o = t * 3
    const ux = p[o + 3] - p[o]
    const uy = p[o + 4] - p[o + 1]
    const uz = p[o + 5] - p[o + 2]
    const vx = p[o + 6] - p[o]
    const vy = p[o + 7] - p[o + 1]
    const vz = p[o + 8] - p[o + 2]
    let x = uy * vz - uz * vy
    let y = uz * vx - ux * vz
    let z = ux * vy - uy * vx
    const l = Math.hypot(x, y, z) || 1
    x /= l
    y /= l
    z /= l
    for (let k = 0; k < 3; k++) {
      nn[o + k * 3] = x
      nn[o + k * 3 + 1] = y
      nn[o + k * 3 + 2] = z
    }
  }
  const g2 = new THREE.BufferGeometry()
  g2.setAttribute('position', new THREE.BufferAttribute(cat(pos.array as Float32Array, p, f32), 3))
  g2.setAttribute('normal', new THREE.BufferAttribute(cat(nor.array as Float32Array, nn, f32), 3))
  g2.setAttribute('color', new THREE.BufferAttribute(cat(col.array as Float32Array, c, f32), 3))
  g2.setAttribute('aWin', new THREE.BufferAttribute(cat((win ? win.array : new Int16Array(n0 * 4)) as Int16Array, new Int16Array(add * 4), (n) => new Int16Array(n)), 4))
  g2.computeBoundingSphere()
  mesh.geometry = g2
  g.dispose()
  const args = mesh.userData.bldLodArgs as { mainTris: number; twins: readonly number[][]; fades: ReadonlyArray<TwinFade | null> } | undefined
  if (!args) return null
  // The tail starts where the first append started: a second append (F6 smudges after the F4 lines) keeps the first one drawn
  const tailFrom = (mesh.userData.bldTailFrom as number | undefined) ?? n0 / 3
  mesh.userData.bldTailFrom = tailFrom
  const lod = buildingLod(g2, args.mainTris, args.twins, args.fades, tailFrom)
  mesh.userData.bldLod = lod
  return lod
}
