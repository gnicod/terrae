// World v2 extras of a cell (job J12), R0 only, in two groups that share the cell's ledger share (`mix.extras`):
//
//   the rider's road   barriers on the drop side, edge posts, snow walls, a stone portal at each end of a tunnel (the road
//                      samples within RIDER_M of the route: the world hands in `routeDist`), and zebras on the roads the
//                      pedestrian-crossing feed names. All from the cell's own road lines, so they need no feed.
//   the features       the v1 extras (walls, fences, power lines, turbines, memorials, fountains, masts...) from the tile feed
//                      (extras-data.ts) planned by extras-plan.ts (nearest the road first, split at water, costed) and built in
//                      batches by the v1 `buildExtras`; hedges by a strip builder of the cell's own. If the feed has not
//                      settled when the cell is built, the features are attached late (`lateExtras`, run by the world).
//
// Rails are cell-rails.ts. Everything that stands on the ground obeys the J9 clearance (the buildings step's index) and the J8
// water registry; the sweep over the group must find 0. Draw calls: one mesh each for the rider's road furniture, the
// features, the zebras, the cables, the blades and the rails (a cell without a thing has no mesh for it).
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import type { RouteIndex } from '../shared/route-index'
import { biomeAt } from '../shared/biome'
import { BUILDING_CODE, GROUND_CODE } from '../shared/mvt-classes'
import type { Season } from '../shared/season'
import { STRIPE_LEN, STRIPE_W, stripeOffsets } from '../shared/zebras'
import { barrierKit, buildRoadEdges, buildSnowWalls, edgePostPlan, postGeometry, postKit, snowWallHeight, SEASON_MONTH, type BarrierKit, type PostKit } from '../shared-scene/road-edge-scene'
import { addPortal, Tris } from '../shared-scene/structures-scene'
import { bladeGeometry, bladeMaterial, buildExtrasSteps, EXTRAS_DRAWN } from '../shared-scene/extras-scene'
import { buildSeaBoatsSteps, seaMotion } from '../shared-scene/sea-boats'
import type { WorldExtra } from '../shared-scene/extras-source'
import { ZEBRA } from '../shared-scene/road-mesh'
import { LIFE_UNIFORMS } from '../shared-scene/gouache'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import type { DistanceField } from '../v2/distance-field'
import type { RoadNetwork } from '../v2/road-network'
import { STEP_M } from '../v2/road-profile'
import type { TerrainSampler } from '../v2/terrain-sampler'
import { runsOf, type RoadLine, type WaterProbe } from '../v2/cell-placement'
import { batchExtras, HEDGE_KINDS, planExtras, featureCost, type PlannedExtra } from '../v2/extras-plan'
import type { CellId } from '../v2/cells'
import type { BuildCtx } from './cell-stream'
import type { CellData } from './cell-data'
import type { BuildingsReuse } from './cell-buildings'
import { CellClearance } from '../v2/cell-placement'
import { sweepClearanceSteps } from '../shared-scene/clearance-sweep'
import type { GroundLookHandle } from './ground-look'
import type { ExtrasData } from './extras-data'
import { rasterProbe, tileAffine } from './cell-vegetation'
import { buildCellRails, createRailMaterial, railDemand, type CellRailsInfo, type RailsResult } from './cell-rails'
import { hedgeStrip, HEDGE_HALF_W } from './hedge-strip'
import { emptyLinesStats, layFieldLines, linesOff, type LinesStats } from './cell-lines'
import { emptySmudgeStats, LineProbe, laySmudges, smudgesOff, type SmudgeStats } from './cell-smudges'
import { waterBlocked } from '../v2/cell-placement'
import { SMUDGE_FROM_DENSITY, type SmudgeGround } from '../v2/smudges'
import { BENCH_CODE, WC_BARE_CODE, WC_SHRUB_CODE } from '../shared-scene/world-chunk'
import { LAMP_CLASSES, LAMP_MASS_N, LAMP_MASS_R_M, packLamps, planStreetLamps, type LampSite } from '../v2/street-lamps'
import { nightOff } from './night-flag'
import { bendOutside, bollards, fieldEdges, kerbs, retainingWalls, slopeWalls, wallStone, type WallBay } from './road-walls'

type Bounds = BuildCtx['bounds']

/** A road sample is the rider's when the route passes this close to it */
export const RIDER_M = 4
/**
 * J13b: ... and this for an avenue (primary, motorway): a route drawn down the median of a dual carriageway passes 12-22 m from
 * either (Paris km 2: furniture100 1 at RIDER_M, 44 at this; Nice km 1: 32, 37), and neither carriageway was the rider's
 */
export const RIDER_WIDE_M = 24
const RIDER_WIDE_CLS = new Set<RoadLine['cls']>(['primary', 'motorway'])
/** A tunnel mouth this near the route gets its portal (Paris: the Etoile cycleway tunnel opens 5 m beside the avenue the rider is on) */
export const PORTAL_NEAR_M = 12
/** Runs of the rider's road shorter than this get no furniture (a side road's mouth within the route's reach) */
export const MIN_RUN_M = 14
/** The rider's road is walked in windows of this length (one slicer piece builds a few) */
const WINDOW_M = 300
/** J13b: the furniture is spent in this many passes along the rider's road (rails and walls, kerbs and slope walls, field edges and posts) ... */
const FURNITURE_PASSES = 3
/** ... each taking this share of what the passes before it left (the last takes all) */
const FURNITURE_PASS_SHARE = [0.6, 0.6, 1] as const
/** ... in windows of this length (the running quota's grain: a short share leaves gaps no longer than this) */
const FURNITURE_WINDOW_M = 60
/** Triangles a cell may spend on the rider's road furniture, as a share of its extras allowance */
const FURNITURE_SHARE = 0.45
/** J13b: two houses within this make a stretch built up (kerbs, bollards) where the raster has no class */
const BUILT_PAD_M = 22
/** J13b: the share of field edges walled in stone, by the wall stone (sandstone country walls its fields, the rest mostly fences) */
const stoneShareOf = (stone: readonly [number, number, number]): number => (stone[0] > 0.6 ? 0.75 : 0.45)
/** F4: the lines keep this far from the rider's road, where J13b's field-edge walls and fences stand (half + shoulder + 1.8 m + the wall) */
const J13B_ZONE_M = 7.5
const RAILS_SHARE = 0.6
const ZEBRA_SHARE = 0.25
/** A zebra: stripes across a carriageway of the usual width (2 triangles each) */
export const ZEBRA_TRIS = 14
/** The ledger's guess of the furniture of a cell with a rider's road (barriers, posts, a portal or two) */
export const FURNITURE_WANT = 600
/**
 * J13b: ... and per metre of the rider's road once its runs are known (barriers, bend rails, retaining walls, kerbs, posts: Tibidabo's
 * rider's road measured 2-4 triangles a metre where they stand), to at most FURNITURE_MAX
 */
export const FURNITURE_PER_M = 3
export const FURNITURE_MAX = 6000
/** J13b: a feature this near the route is the rider's: it is planned first and the ledger funds it ahead of the pool */
export const NEAR_FEATURE_M = 120
/** ... up to this in a cell */
export const NEAR_FEATURES_MAX = 6000
/** ... and this while the feed has not landed (a cold session builds the first cells before it does) */
export const NEAR_FEATURES_PRIOR = 2500
/** ... and of the features of a cell whose feed has not landed yet */
export const FEATURES_PRIOR = 1500
/** Allowance of a cell without a ledger */
export const DEFAULT_ALLOW = 4000
/** Crossings are matched to the road within this many metres of the stripe's middle */
const ZEBRA_SAME_M = 6


export interface ExtrasMats {
  rail: THREE.MeshLambertMaterial
  cable: THREE.LineBasicMaterial
  blade: THREE.MeshLambertMaterial
}

export function createExtrasMats(): ExtrasMats {
  const rail = createRailMaterial()
  const cable = new THREE.LineBasicMaterial({ color: 0x3a3d40, depthWrite: false })
  cable.userData.shared = true
  const blade = bladeMaterial(new THREE.MeshLambertMaterial({ color: 0xf2f3f4, side: THREE.DoubleSide }), LIFE_UNIFORMS.lifeTime)
  blade.userData.shared = true
  return { rail, cable, blade }
}

export function disposeExtrasMats(m: ExtrasMats): void {
  m.rail.dispose()
  m.cable.dispose()
  m.blade.dispose()
}

const geoTris = (g: THREE.BufferGeometry): number => (g.getIndex() ? g.getIndex()!.count : g.getAttribute('position').count) / 3

/** The extras triangles the cell's ledger account carries: the landscape lines (F4) are reported under info.lines and never charged, so the tree, kit and feature grants are what they are with the lines off */
export const chargedExtrasTris = (propsTris: number, lineTris: number, cableTris: number, bladeTris: number): number => Math.round(propsTris - lineTris + cableTris + bladeTris)

/** Non-indexed vertex-coloured triangles gathered from several builders into ONE geometry */
export class TriAcc {
  private readonly p: Float32Array[] = []
  private readonly c: Float32Array[] = []
  verts = 0
  get tris(): number {
    return this.verts / 3
  }
  /** Take a builder's geometry (non-indexed, with colours); its arrays are kept, the geometry is disposed */
  addGeo(g: THREE.BufferGeometry): void {
    const pos = g.getAttribute('position')
    const col = g.getAttribute('color')
    if (pos && col && !g.getIndex()) {
      this.p.push(pos.array as Float32Array)
      this.c.push(col.array as Float32Array)
      this.verts += pos.count
    }
    g.dispose()
  }
  add(p: number[], c: number[]): void {
    if (!p.length) return
    this.p.push(Float32Array.from(p))
    this.c.push(Float32Array.from(c))
    this.verts += p.length / 3
  }
  /** The bounding sphere the merged geometry will get (box centre, farthest vertex): the far smudges stay inside it so the mesh's culling is unchanged */
  sphere(): THREE.Sphere | null {
    if (!this.verts) return null
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity
    for (const a of this.p) {
      for (let i = 0; i < a.length; i += 3) {
        if (a[i] < x0) x0 = a[i]
        if (a[i] > x1) x1 = a[i]
        if (a[i + 1] < y0) y0 = a[i + 1]
        if (a[i + 1] > y1) y1 = a[i + 1]
        if (a[i + 2] < z0) z0 = a[i + 2]
        if (a[i + 2] > z1) z1 = a[i + 2]
      }
    }
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, cz = (z0 + z1) / 2
    let r2 = 0
    for (const a of this.p) {
      for (let i = 0; i < a.length; i += 3) {
        const d = (a[i] - cx) ** 2 + (a[i + 1] - cy) ** 2 + (a[i + 2] - cz) ** 2
        if (d > r2) r2 = d
      }
    }
    return new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(r2))
  }
  geometry(): THREE.BufferGeometry | null {
    if (!this.verts) return null
    const cat = (list: Float32Array[]) => {
      const out = new Float32Array(this.verts * 3)
      let o = 0
      for (const a of list) {
        out.set(a, o)
        o += a.length
      }
      return out
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(cat(this.p), 3))
    g.setAttribute('color', new THREE.BufferAttribute(cat(this.c), 3))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    return g
  }
}

export interface RiderRun {
  cls: RoadLine['cls']
  half: number
  track: Track
}

/**
 * The runs of ground (or cutting) samples of the roads that are the rider's: a sample counts when it is in the cell (grown by
 * 8 m) and the route passes within RIDER_M (an avenue RIDER_WIDE_M) of it. A run is a track of the line's own samples and profile heights
 */
export function* riderRuns(lines: ReadonlyArray<RoadLine>, routeDist: (x: number, z: number, maxR: number) => number, b: Bounds): Steps<RiderRun[]> {
  const out: RiderRun[] = []
  let mark = performance.now()
  for (const line of lines) {
    const n = Math.min(line.sx.length, line.sz.length, line.profile.y.length)
    const kinds: string[] = new Array(n)
    const reach = RIDER_WIDE_CLS.has(line.cls) ? RIDER_WIDE_M : RIDER_M
    let any = false
    for (let i = 0; i < n; i++) {
      const x = line.sx[i]
      const z = line.sz[i]
      const inside = x >= b.minX - 8 && x < b.maxX + 8 && z >= b.minZ - 8 && z < b.maxZ + 8
      const kind = line.profile.kind[i]
      if (inside && (kind === 'ground' || kind === 'cutting') && routeDist(x, z, reach + 4) <= reach) {
        kinds[i] = kind
        any = true
      } else kinds[i] = 'off'
    }
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
    if (!any) continue
    const half = STRIP_HALF_M[line.cls]
    for (const track of runsOf({ cls: line.cls, sx: line.sx, sz: line.sz, profile: { y: line.profile.y, kind: kinds } }, (k) => k === 'ground' || k === 'cutting')) {
      if (track.total >= MIN_RUN_M) out.push({ cls: line.cls, half, track })
    }
  }
  return out
}

/** The metres of ground road of the rider, for the cell's furniture estimate */
export const runMetres = (runs: ReadonlyArray<RiderRun>): number => runs.reduce((a, r) => a + r.track.total, 0)

/** Where a crossing node sits on a road: the line's heading and half width at the nearest ground sample, or null */
export interface ZebraSpot {
  x: number
  y: number
  z: number
  ux: number
  uz: number
  half: number
}

export function matchCrossing(lines: ReadonlyArray<RoadLine>, p: { x: number; z: number }): ZebraSpot | null {
  let best: (ZebraSpot & { d: number }) | null = null
  for (const l of lines) {
    if (l.cls === 'path' || l.cls === 'motorway') continue
    const half = STRIP_HALF_M[l.cls]
    const n = Math.min(l.sx.length, l.sz.length, l.profile.y.length)
    for (let i = 0; i + 1 < n; i++) {
      const ax = l.sx[i]
      const az = l.sz[i]
      if (l.profile.kind[i] !== 'ground' || l.profile.kind[i + 1] !== 'ground') continue
      const vx = l.sx[i + 1] - ax
      const vz = l.sz[i + 1] - az
      if (p.x < Math.min(ax, ax + vx) - 8 || p.x > Math.max(ax, ax + vx) + 8 || p.z < Math.min(az, az + vz) - 8 || p.z > Math.max(az, az + vz) + 8) continue
      const l2 = vx * vx + vz * vz
      if (l2 <= 1e-6) continue
      const u = Math.max(0, Math.min(1, ((p.x - ax) * vx + (p.z - az) * vz) / l2))
      const d = Math.hypot(ax + vx * u - p.x, az + vz * u - p.z)
      if (d <= half + 0.8 && (!best || d < best.d)) {
        const len = Math.sqrt(l2)
        best = { d, x: ax + vx * u, z: az + vz * u, y: l.profile.y[i] + (l.profile.y[i + 1] - l.profile.y[i]) * u, ux: vx / len, uz: vz / len, half }
      }
    }
  }
  if (!best) return null
  const { d: _d, ...spot } = best
  void _d
  return spot
}

/** Zebra stripes across a road at a spot: flat quads just over the crown */
export function zebraQuads(acc: { p: number[]; c: number[] }, s: ZebraSpot): number {
  let tris = 0
  const hw = STRIPE_W / 2
  const y = s.y + 0.09
  for (const o of stripeOffsets(s.half)) {
    const cx = s.x - s.uz * o
    const cz = s.z + s.ux * o
    const v = (a: number, w: number): [number, number, number] => [cx + s.ux * a * (STRIPE_LEN / 2) - s.uz * w * hw, y, cz + s.uz * a * (STRIPE_LEN / 2) + s.ux * w * hw]
    const q = [v(-1, -1), v(-1, 1), v(1, 1), v(1, -1)]
    for (const k of [0, 1, 2, 0, 2, 3]) acc.p.push(q[k][0], q[k][1], q[k][2])
    for (let k = 0; k < 6; k++) acc.c.push(ZEBRA.r, ZEBRA.g, ZEBRA.b)
    tris += 2
  }
  return tris
}

export { hedgeStrip, HEDGE_HALF_W, type HedgeOpts } from './hedge-strip'

/** A light snow pole: two bands (the v1 one has six; the pole stands every 25 m, so the triangles are what costs) */
function snowPole(kit: PostKit): THREE.BufferGeometry {
  const [a, b] = kit === 'snowpole-ch' ? ['#f08a1c', '#1d1d1b'] : kit === 'snowpole-at' ? ['#f2c230', '#1d1d1b'] : ['#d23a2e', '#f4f2ec']
  const P: number[] = []
  const C: number[] = []
  const col = new THREE.Color()
  const box = (y0: number, y1: number, hex: string) => {
    col.set(hex)
    const h = 0.04
    const v = (x: number, y: number, z: number) => [x, y, z]
    const faces = [
      [v(-h, y0, h), v(h, y0, h), v(h, y1, h), v(-h, y1, h)],
      [v(h, y0, -h), v(-h, y0, -h), v(-h, y1, -h), v(h, y1, -h)],
      [v(h, y0, h), v(h, y0, -h), v(h, y1, -h), v(h, y1, h)],
      [v(-h, y0, -h), v(-h, y0, h), v(-h, y1, h), v(-h, y1, -h)],
      [v(-h, y1, h), v(h, y1, h), v(h, y1, -h), v(-h, y1, -h)],
    ]
    for (const [p, q, r, s] of faces) {
      P.push(...p, ...q, ...r, ...p, ...r, ...s)
      for (let t = 0; t < 6; t++) C.push(col.r, col.g, col.b)
    }
  }
  box(0, 1.3, a)
  box(1.3, 2.6, b)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3))
  return g
}

/** A post kit's geometry as the cell draws it */
export const cellPostGeometry = (kit: PostKit): THREE.BufferGeometry => (kit.startsWith('snowpole') ? snowPole(kit) : postGeometry(kit))

export interface ExtrasArgs {
  detailWalls?: boolean
  data: CellData
  cell: CellId
  ctx: BuildCtx
  lines: ReadonlyArray<RoadLine>
  net: RoadNetwork
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  /** The session's feeds (extras, crossings); null: no features and no zebras */
  feed: ExtrasData | null
  /** Distance to the route (Infinity beyond maxR): without it the cell has no rider's road */
  routeDist: ((x: number, z: number, maxR: number) => number) | undefined
  /** P13a: the route's track and index (the rails' level-crossing signals) */
  route?: () => { track: Track; index: RouteIndex } | null
  houseMat: THREE.Material
  mats: ExtrasMats
  /** Phones: shorter reaches */
  lean: boolean
  /** Triangles the cell's extras (rails included) may spend: the ledger's `mix.extras` */
  allow: number
  /**
   * J13b: the part of `allow` the ledger granted ahead of the pool for the rider's road furniture and the features near the route:
   * kept for them (the rails and the far features share the rest as before)
   */
  near?: { furniture: number; features: number }
  /** The rider's runs when the builder found them already (it does, to price the furniture) */
  runs?: RiderRun[]
  look?: GroundLookHandle
  /** F4: the landscape lines' triangle cap for this cell (0: none) and the tier's terrain density (lavender from High) */
  /** F4: a host for the landscape lines when the cell has no props mesh of its own (the buildings mesh): no mesh is ever created for them */
  lineTail?: { ok: () => boolean; attach: (p: number[], c: number[], keep?: THREE.Sphere) => boolean; sphere?: () => THREE.Sphere | null }
  landLines?: { capTris: number; density: number }
}

export interface CellExtrasInfo {
  allow: number
  /** Everything drawn by this module, rails included */
  tris: number
  calls: number
  rails: CellRailsInfo
  edges: { barrierM: number; posts: number; snowM: number; portals: number; tris: number; runs: number; runM: number; wallM: number; fillM: number; kerbM: number; slopeM: number; fieldWallM: number; fenceM: number; bollards: number }
  zebras: { crossings: number; matched: number; tris: number }
  features: { state: 'none' | 'late' | 'built'; planned: number; drawn: number; skipped: number; hedgeM: number; turbines: number; tris: number; stats: Record<string, number>; demand: number; near: number }
  /** F4: the landscape lines laid (userData.lines of the cell) */
  lines: LinesStats
  /** F6: the far smudges laid (userData.smudges of the cell), in the same host as the lines */
  smudges: SmudgeStats
  clearance: number
  /** The worst few vertices the sweeps found on a carriageway (kind, place, depth): empty when clean */
  worst: string[]
  ms: number
  /** The late run of the features: its time and its longest slicer piece */
  lateMs?: number
  lateMaxMs?: number
}

/** The features attach late: the world runs this when the feed has landed */
export interface LateExtras {
  ready(): boolean
  run(): Steps<void>
}

/** Snow walls build when a season that shows them is on (so a summer cell spends no triangles on them) */
export interface SnowHandle {
  built: boolean
  mesh: THREE.Mesh | null
  show(season: Season): Steps<void>
}

export interface CellExtras {
  group: THREE.Group
  info: CellExtrasInfo
  /** The rail pieces drawn (local metres with heights): the world chains them for the trains */
  pieces: RailsResult['pieces']
  signals: RailsResult['signals']
  late: LateExtras | null
  snow: SnowHandle | null
}

const seedOf = (cell: CellId): number => (Math.abs(Math.imul(cell.x | 0, 73856093) ^ Math.imul(cell.y | 0, 19349663)) % 2147483646) + 1

/**
 * What the ledger is asked for: the rails at their full form, the furniture guess if the cell has a rider's road is not known
 * yet (it is a flat guess: the runs are found later), and the features' demand when the feed has landed, else the prior
 */
/** Remember the deepest few violations a sweep found, for the dev hook */
function noteWorst(info: CellExtrasInfo, violations: ReadonlyArray<{ kind: string; x: number; y: number; z: number; by: number; on: string; s: number }>): void {
  for (const v of [...violations].sort((p, q) => q.by - p.by).slice(0, 2)) {
    if (info.worst.length < 3) info.worst.push(`${v.kind}@${Math.round(v.x)},${Math.round(v.y)},${Math.round(v.z)}:${v.by.toFixed(2)} ${v.on}@${Math.round(v.s)}`)
  }
}

/** J13b: the furniture a cell's rider's road asks for, by its metres */
export const furnitureWant = (riderM: number): number => Math.min(FURNITURE_MAX, Math.round(riderM * FURNITURE_PER_M))

/** The distance from the route to a feature (its point, else the vertices of its line), Infinity beyond `maxR` */
function featureRouteDist(e: { point?: readonly [number, number] | null; line?: ReadonlyArray<readonly [number, number]> | null }, routeDist: (x: number, z: number, maxR: number) => number, maxR: number): number {
  if (e.point) return routeDist(e.point[0], e.point[1], maxR)
  let best = Infinity
  const line = e.line ?? []
  const step = Math.max(1, Math.floor(line.length / 24))
  for (let i = 0; i < line.length; i += step) best = Math.min(best, routeDist(line[i][0], line[i][1], maxR))
  if (line.length > 1) best = Math.min(best, routeDist(line[line.length - 1][0], line[line.length - 1][1], maxR))
  return best
}

/** J13b: what the features within NEAR_FEATURE_M of the route cost (the prior while the feed has not settled there) */
export function nearFeaturesWant(feed: ExtrasData | null, bounds: Bounds, routeDist: ((x: number, z: number, maxR: number) => number) | undefined): number {
  if (!feed || !routeDist) return 0
  if (!feed.settledNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) return NEAR_FEATURES_PRIOR
  let sum = 0
  for (const e of feed.extrasIn(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) {
    if (!(EXTRAS_DRAWN.includes(e.kind) || HEDGE_KINDS.has(e.kind))) continue
    if (featureRouteDist(e, routeDist, NEAR_FEATURE_M) <= NEAR_FEATURE_M) sum += featureCost(e)
    if (sum >= NEAR_FEATURES_MAX) return NEAR_FEATURES_MAX
  }
  return Math.round(sum)
}

/** `riderM`: the metres of the rider's road in the cell when known (J13b), else the flat guess for a cell the route crosses */
export function extrasWant(data: CellData, feed: ExtrasData | null, bounds: Bounds, hasRoute: boolean, riderM?: number, sleeperDist?: (x: number, z: number, maxR: number) => number): number {
  const rails = data.mvtOk ? railDemand(data.mvt.rails, bounds, sleeperDist) : 0
  let features = 0
  if (feed) {
    if (feed.settledNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) {
      for (const e of feed.extrasIn(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ)) features += featureCost(e)
      features = Math.min(features, 3000)
    } else features = FEATURES_PRIOR
  }
  return Math.round(rails + features + (riderM !== undefined ? furnitureWant(riderM) : hasRoute ? FURNITURE_WANT : 0))
}

export function* buildCellExtras(a: ExtrasArgs): Steps<CellExtras> {
  const t00 = performance.now()
  const { data, cell, ctx, sampler, field, water, reuse, feed, net } = a
  const b = ctx.bounds
  const allow = Number.isFinite(a.allow) ? a.allow : DEFAULT_ALLOW
  // J13b: the near grant is kept for the rider's road and the features by the route; the rails and the rest share what is left
  const nearFurniture = Math.max(0, Math.min(allow, a.near?.furniture ?? 0))
  const nearFeatures = Math.max(0, Math.min(allow - nearFurniture, a.near?.features ?? 0))
  const base = allow - nearFurniture - nearFeatures
  const group = new THREE.Group()
  group.name = 'extras'
  const info: CellExtrasInfo = {
    allow: Math.round(allow),
    tris: 0,
    calls: 0,
    rails: { lines: 0, metres: 0, bridges: 0, panels: 0, sleepers: 0, signals: 0, tris: 0, skipped: 0, form: 'none', ms: 0 },
    edges: { barrierM: 0, posts: 0, snowM: 0, portals: 0, tris: 0, runs: 0, runM: 0, wallM: 0, fillM: 0, kerbM: 0, slopeM: 0, fieldWallM: 0, fenceM: 0, bollards: 0 },
    zebras: { crossings: 0, matched: 0, tris: 0 },
    features: { state: feed ? 'late' : 'none', planned: 0, drawn: 0, skipped: 0, hedgeM: 0, turbines: 0, tris: 0, stats: {}, demand: 0, near: 0 },
    lines: emptyLinesStats(),
    smudges: emptySmudgeStats(),
    clearance: 0,
    worst: [],
    ms: 0,
  }
  const owns = (x: number, z: number) => x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ
  const groundY = (x: number, z: number) => sampler.heightAt(x, z)
  // The clearance rule over all the cell's roads: the buildings step's index, else one of our own
  let cc = reuse?.cc ?? null
  if (!cc) {
    stepLabel.now = 'extras clearance'
    const grow = 30
    cc = new CellClearance({ minX: b.minX - grow, maxX: b.maxX + grow, minZ: b.minZ - grow, maxZ: b.maxZ + grow })
    let mark = performance.now()
    for (const l of a.lines) {
      cc.addLine(l)
      if (performance.now() - mark > 4) {
        yield
        mark = performance.now()
      }
    }
  }
  const rc = cc.rc
  const uv = tileAffine(cell, ctx)
  const codeAt = rasterProbe(data, uv)
  const urban = (x: number, z: number) => {
    const c = codeAt(x, z)
    return c === BUILDING_CODE || c === GROUND_CODE.residential
  }
  const country = (x: number, z: number, alt: number): string | null => {
    const [lng, lat] = ctx.proj.toLngLat(x, z)
    return biomeAt(lng, lat, alt).country
  }
  const standing = reuse?.standing ?? null
  const inHouse = (x: number, z: number, pad: number) => standing?.blocksPoint(x, z, pad, 'footprint') ?? false
  const builtUp = (x: number, z: number) => urban(x, z) || !!standing?.blocksPoint(x, z, BUILT_PAD_M, 'settlement')
  let spent = 0
  const addMesh = (m: THREE.Object3D) => {
    group.add(m)
    info.calls++
  }

  // ---- rails (cell-rails.ts): the first claim on the allowance
  let railPieces: RailsResult['pieces'] = []
  let railSignals: RailsResult['signals'] = []
  if (data.mvtOk && data.mvt.rails.length) {
    stepLabel.now = 'rails'
    const demand = railDemand(data.mvt.rails, b, a.lean ? undefined : a.routeDist)
    const r = yield* buildCellRails({ rails: data.mvt.rails, bounds: b, sampler, net, field, water, material: a.mats.rail, allow: Math.min(demand, base * RAILS_SHARE), routeDist: a.routeDist, lean: a.lean, route: a.route })
    info.rails = r.info
    railPieces = r.pieces
    railSignals = r.signals
    if (r.mesh) {
      addMesh(r.mesh)
      spent += r.info.tris
    }
  }
  yield

  // ---- the rider's road: runs, portals, barriers, posts
  const routeDist = a.routeDist
  const runs = a.runs ?? (routeDist ? yield* riderRuns(a.lines, routeDist, b) : [])
  info.edges.runs = runs.length
  info.edges.runM = Math.round(runMetres(runs))
  const edge = new TriAcc()
  // The features by the route keep their grant: the furniture and the zebras stop short of it
  const furnitureCap = Math.max(0, Math.min(base * FURNITURE_SHARE + nearFurniture, allow - spent - nearFeatures))
  let furnitureSpent = 0

  // Portals: one at each end of a tunnel stretch of the rider's road or beside it, where the stretch really ends (the cell owns the end,
  // the route passes within PORTAL_NEAR_M, and no tunnel way goes on past it)
  if (routeDist) {
    stepLabel.now = 'portals'
    const T = new Tris()
    let mark = performance.now()
    for (const line of a.lines) {
      // J13b: a tunnel that dives under flat ground (Profile.dive) has no mouth in a hillside to frame: an arch there stood on the lawn
      if (line.profile.dive) continue
      const n = Math.min(line.sx.length, line.sz.length, line.profile.y.length)
      let any = false
      for (let i = 0; i < n; i++) if (line.profile.kind[i] === 'tunnel') any = true
      if (!any) continue
      const half = STRIP_HALF_M[line.cls]
      for (const run of runsOf(line, (k) => k === 'tunnel')) {
        if (run.total < 8) continue
        for (const [s, out] of [[0, -1], [run.total, 1]] as const) {
          const p = trackAt(run, s)
          if (!owns(p.x, p.z) || routeDist(p.x, p.z, PORTAL_NEAR_M + 4) > PORTAL_NEAR_M) continue
          const [tx, tz] = tangentAt(run, s)
          // Past the mouth by more than half a sample step: the road kind is read from the nearest sample, and a dive starts mid-way
          const bx = p.x + tx * out * (STEP_M / 2 + 1)
          const bz = p.z + tz * out * (STEP_M / 2 + 1)
          const beyond = net.roadAt(bx, bz, 1.5)
          if (beyond && beyond.kind === 'tunnel') continue
          const before = T.p.length
          addPortal(T, run, s, out, half + 1.4, 6.0, (x, y, z) => rc.hitR(x, y - 0.5, y + 1.5, z, 0.3) !== null)
          if (T.p.length > before) info.edges.portals++
        }
      }
      if (performance.now() - mark > 4) {
        yield
        mark = performance.now()
      }
    }
    if (T.p.length) {
      edge.add(T.p, T.c)
      spent += T.p.length / 9
    }
  }
  yield

  // Barriers and posts, window by window along each run, until the furniture's share is spent
  const kitCache = new Map<string, { bar: BarrierKit; post: ReturnType<typeof postKit> }>()
  const kitFor = (ri: number, track: Track, s: number) => {
    const key = `${ri}:${Math.floor(s / 500)}`
    let k = kitCache.get(key)
    if (!k) {
      const c = trackAt(track, s)
      const co = country(c.x, c.z, c.y)
      k = { bar: barrierKit(co, c.y), post: postKit(co, c.y) }
      kitCache.set(key, k)
    }
    return k
  }
  const postGeo = new Map<PostKit, THREE.BufferGeometry>()
  const m4 = new THREE.Matrix4()
  const v3 = new THREE.Vector3()
  stepLabel.now = 'barriers'
  let barrierMetres = 0
  // J13b: walls and kerbs (road-walls.ts) go into the same mesh; the stone follows the country of the run's start
  const bays: WallBay[] | undefined = a.detailWalls ? [] : undefined
  const wallAcc = { bays, masonry: [] as number[], p: [] as number[], c: [] as number[] }
  const stoneOf = new Map<number, ReturnType<typeof wallStone>>()
  const ownsAt = (track: Track, s: number) => {
    const c = trackAt(track, s)
    return owns(c.x, c.z)
  }
  // J13b: the share is spent along the runs pro rata (a running quota by the metres walked so far, unspent metres carry on): the first
  // runs no longer eat the whole share and leave a later stretch of the rider's road bare (Alpe km 9 had 0 furniture by the rider)
  // J13b: ... and in passes by need (FURNITURE_PASSES): the rails and walls of the whole road first, then the kerbs, bollards and slope
  // walls, then the field edges and posts. One pass for all left a short share as 300 m of everything then 300 m of nothing (Alpe
  // km 9: 4.3k triangles in the rider cell, none in the 100 m by the rider)
  const runTotal = Math.max(1, runMetres(runs))
  const house = (x: number, z: number) => inHouse(x, z, 0.6)
  const takenAt = new Map<string, Set<number>>()
  for (let pass = 0; pass < FURNITURE_PASSES; pass++) {
    let walkedM = 0
    const passStart = furnitureSpent
    const passCap = passStart + (furnitureCap - passStart) * FURNITURE_PASS_SHARE[pass]
    runLoop: for (let ri = 0; ri < runs.length; ri++) {
      const { track, half, cls } = { ...runs[ri] }
      // J13b: a path (a cycle track along an avenue) gets its kerbs and bollards in town, nothing else
      const path = cls === 'path'
      for (let s0 = 0; s0 < track.total; s0 += FURNITURE_WINDOW_M) {
        if (furnitureSpent >= furnitureCap) break runLoop
        const s1 = Math.min(track.total, s0 + FURNITURE_WINDOW_M)
        walkedM += s1 - s0
        const quota = passStart + (passCap - passStart) * Math.min(1, walkedM / runTotal)
        const e = pass !== 0 || path || furnitureSpent >= quota ? { geometry: null, metres: 0 } : buildRoadEdges({
          track, s0, s1, groundY, half,
          skip: (s) => {
            const c = trackAt(track, s)
            return !owns(c.x, c.z)
          },
          kitAt: (s) => kitFor(ri, track, s).bar,
          clearance: rc,
          // J13b: the outside of a tight bend out of town has its rail whatever the drop
          force: (s, side) => {
            if (bendOutside(track, s) !== side) return false
            const c = trackAt(track, s)
            return !builtUp(c.x, c.z)
          },
        })
        if (e.geometry) {
          const t = geoTris(e.geometry)
          edge.addGeo(e.geometry)
          furnitureSpent += t
          spent += t
          barrierMetres += e.metres
        }
        if (e.geometry) yield
        // J13b: retaining walls past v1's cut/fill threshold, kerbs in a built-up stretch
        if (furnitureSpent < quota) {
          let stone = stoneOf.get(ri)
          if (!stone) {
            const c = trackAt(track, 0)
            stoneOf.set(ri, (stone = wallStone(country(c.x, c.z, c.y))))
          }
          const w = pass !== 0 || path ? { tris: 0, cutM: 0, fillM: 0 } : retainingWalls(wallAcc, {
            clearance: rc,
            track, s0, s1, half, groundY, stone,
            skip: (s) => !ownsAt(track, s),
            blocked: (x, y0, y1, z) => rc.hitR(x, y0, y1, z, 0.3, true) !== null,
          })
          const k = pass !== 1 ? { tris: 0, metres: 0 } : kerbs(wallAcc, {
            clearance: rc,
            track, s0, s1, half, groundY, urban: builtUp,
            skip: (s) => !ownsAt(track, s),
            blocked: (x, y, z) => rc.hitR(x, y - 0.5, y + 0.5, z, 0) !== null,
          })
          info.edges.wallM += w.cutM
          info.edges.fillM += w.fillM
          info.edges.kerbM += k.metres
          furnitureSpent += w.tris + k.tris
          spent += w.tris + k.tris
          // J13b verge kit (road-walls.ts): slope walls, field edges, bollards
          const sw = pass !== 1 || path || furnitureSpent >= quota ? { tris: 0, metres: 0, taken: new Set<number>() } : slopeWalls(wallAcc, {
            clearance: rc,
            track, s0, s1, half, groundY, stone, house,
            skip: (s) => !ownsAt(track, s),
            blocked: (x, y0, y1, z) => rc.hitR(x, y0, y1, z, 0.3, true) !== null,
          })
          if (sw.taken.size) takenAt.set(`${ri}:${s0}`, sw.taken)
          const fe = pass !== 2 || path || furnitureSpent >= quota ? { tris: 0, wallM: 0, fenceM: 0 } : fieldEdges(wallAcc, {
            clearance: rc,
            track, s0, s1, half, groundY, stone, house, taken: takenAt.get(`${ri}:${s0}`) ?? new Set<number>(),
            stoneShare: stoneShareOf(stone),
            seed: seedOf(cell) + ri * 131,
            field: (x, z) => {
              const c = codeAt(x, z)
              return (c === GROUND_CODE.farmland || c === GROUND_CODE.grass) && !builtUp(x, z)
            },
            skip: (s) => !ownsAt(track, s),
            blocked: (x, y0, y1, z) => rc.hitR(x, y0, y1, z, 0.3, true) !== null,
          })
          const bo = pass !== 1 ? { tris: 0, count: 0 } : bollards(wallAcc, {
            track, s0, s1, half, urban: builtUp, house,
            skip: (s) => !ownsAt(track, s),
            blocked: (x, y, z) => rc.hitR(x, y - 0.5, y + 0.5, z, 0.2) !== null,
          })
          info.edges.slopeM += sw.metres
          info.edges.fieldWallM += fe.wallM
          info.edges.fenceM += fe.fenceM
          info.edges.bollards += bo.count
          furnitureSpent += sw.tris + fe.tris + bo.tris
          spent += sw.tris + fe.tris + bo.tris
        }
        // Posts: not in a built-up stretch, none in a carriageway's way
        const plan = edgePostPlan({
          track, s0, s1, half, clearance: rc,
          skip: (s) => {
            const c = trackAt(track, s)
            return pass !== 2 || path || furnitureSpent >= quota || !owns(c.x, c.z) || builtUp(c.x, c.z)
          },
          kitAt: (s) => kitFor(ri, track, s).post,
        })
        for (const [kit, mats] of plan) {
          if (!mats.length) continue
          let g = postGeo.get(kit)
          if (!g) postGeo.set(kit, (g = cellPostGeometry(kit)))
          const pos = g.getAttribute('position')
          const col = g.getAttribute('color')
          const P: number[] = []
          const C: number[] = []
          for (const m of mats) {
            for (let i = 0; i < pos.count; i++) {
              v3.fromBufferAttribute(pos, i).applyMatrix4(m)
              P.push(v3.x, v3.y, v3.z)
              C.push(col.getX(i), col.getY(i), col.getZ(i))
            }
            info.edges.posts++
          }
          edge.add(P, C)
          const t = (pos.count / 3) * mats.length
          furnitureSpent += t
          spent += t
        }
        void m4
        yield
      }
    }
  }
  for (const g of postGeo.values()) g.dispose()
  if (bays?.length) group.userData.wallBays = bays
  const wallStart = edge.verts
  edge.add(wallAcc.p, wallAcc.c)
  // S5: the street lamps of the night, by rule along the rider's road in a village mass; the world draws them (street-lamp-layer.ts), only at night
  if (!nightOff() && standing) {
    const sites: LampSite[] = []
    for (let ri = 0; ri < runs.length; ri++) {
      const r = runs[ri]
      if (!LAMP_CLASSES.has(r.cls)) continue
      sites.push(...planStreetLamps({
        track: r.track, half: r.half, cls: r.cls, seed: seedOf(cell) + ri * 17, groundY,
        ok: (x, z, y) => owns(x, z) && builtUp(x, z) && !inHouse(x, z, 1.2) && standing.near({ cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 }, LAMP_MASS_R_M).length >= LAMP_MASS_N && rc.hitR(x, y - 0.6, y + 1.2, z, 0.3, true) === null,
      }))
      yield
    }
    if (sites.length) group.userData.lamps = packLamps(sites)
  }
  info.edges.barrierM = Math.round(barrierMetres)
  info.edges.tris = Math.round(edge.tris)
  const edgeGeo = edge.geometry()
  if (edgeGeo) {
    // Reuse the house material's packed frame on the existing merged mesh.
    // 256 m is a whole number of courses and fits the signed 1/32 m format.
    const marks = wallAcc.masonry
    if (marks.length) {
      const frame = new Int16Array(edge.verts * 4)
      for (let i = 0; i < marks.length; i += 4) {
        const j = (wallStart + marks[i]) * 4
        frame[j] = Math.round(marks[i + 1] * 32)
        frame[j + 1] = Math.round(marks[i + 2] * 32)
        frame[j + 2] = marks[i + 3] * 32
        // Negative w is reserved for the backing of a detailed stone wall.
        if (a.detailWalls) frame[j + 3] = -1
      }
      edgeGeo.setAttribute('aWin', new THREE.BufferAttribute(frame, 4))
    }
    const m = new THREE.Mesh(edgeGeo, a.houseMat)
    m.matrixAutoUpdate = false
    m.userData.kind = 'road furniture'
    // Standing at the road's edge by design: only the asphalt counts for the clearance sweep
    m.userData.edge = true
    addMesh(m)
  }
  yield

  // ---- snow walls: built when a season that shows them is on (see SnowHandle)
  const snow: SnowHandle | null = runs.length
    ? {
        built: false,
        mesh: null,
        *show(season: Season): Steps<void> {
          const wanted = season === 'spring' || season === 'winter'
          if (wanted && !this.built) {
            this.built = true
            stepLabel.now = 'snow walls'
            const acc = new TriAcc()
            const cap = Math.max(2500, allow * FURNITURE_SHARE - furnitureSpent)
            let metres = 0
            const bins = new Map<string, number>()
            snowRuns: for (let ri = 0; ri < runs.length; ri++) {
              const { track, half, cls } = runs[ri]
              if (cls === 'path') continue
              const heightAt = (s: number): number => {
                const key = `${ri}:${Math.floor(s / 200)}`
                let h = bins.get(key)
                if (h === undefined) {
                  const c = trackAt(track, Math.min(track.total, Math.floor(s / 200) * 200 + 100))
                  const [lng, lat] = ctx.proj.toLngLat(c.x, c.z)
                  h = snowWallHeight(c.y, biomeAt(lng, lat, c.y).snowLineM[SEASON_MONTH[season === 'winter' ? 'winter' : 'spring']])
                  bins.set(key, h)
                }
                return h
              }
              for (let s0 = 0; s0 < track.total; s0 += WINDOW_M) {
                if (acc.tris >= cap) break snowRuns
                const s1 = Math.min(track.total, s0 + WINDOW_M)
                const w = buildSnowWalls({
                  track, s0, s1, groundY, half, seed: seedOf(cell) + ri * 31 + s0,
                  heightAt,
                  skip: (s) => {
                    const c = trackAt(track, s)
                    return !owns(c.x, c.z)
                  },
                  clearance: rc,
                })
                if (w.geometry) {
                  acc.addGeo(w.geometry)
                  metres += w.metres
                }
                yield
              }
            }
            const g = acc.geometry()
            if (g) {
              const m = new THREE.Mesh(g, a.houseMat)
              m.matrixAutoUpdate = false
              m.userData.kind = 'snow walls'
              m.userData.edge = true
              group.add(m)
              info.calls++
              this.mesh = m
              info.edges.snowM = Math.round(metres)
              info.edges.tris += Math.round(acc.tris)
              info.tris += Math.round(acc.tris)
              const res = yield* sweepClearanceSteps(m, rc)
              info.clearance += res.count
              noteWorst(info, res.violations)
            }
          }
          if (this.mesh) this.mesh.visible = wanted
        },
      }
    : null

  // ---- zebras
  if (feed) {
    stepLabel.now = 'zebras'
    const spots = feed.crossingsIn(b.minX, b.minZ, b.maxX, b.maxZ)
    info.zebras.crossings = spots.length
    const cap = Math.max(0, Math.min(Math.round(base * ZEBRA_SHARE / ZEBRA_TRIS) * ZEBRA_TRIS, allow - spent - nearFeatures))
    const zp = { p: [] as number[], c: [] as number[] }
    const kept: ZebraSpot[] = []
    let mark = performance.now()
    let zt = 0
    for (const sp of spots) {
      if (zt + ZEBRA_TRIS > cap) break
      const m = matchCrossing(a.lines, sp)
      if (performance.now() - mark > 4) {
        yield
        mark = performance.now()
      }
      if (!m) continue
      if (kept.some((o) => Math.hypot(o.x - m.x, o.z - m.z) < ZEBRA_SAME_M)) continue
      if (water && water.waterAt(m.x, m.z)) continue
      kept.push(m)
      zt += zebraQuads(zp, m)
    }
    info.zebras.matched = kept.length
    info.zebras.tris = zt
    if (zp.p.length) {
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(zp.p, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(zp.c, 3))
      g.computeVertexNormals()
      g.computeBoundingSphere()
      const m = new THREE.Mesh(g, a.mats.rail)
      m.matrixAutoUpdate = false
      m.userData.kind = 'zebras'
      // Painted on the asphalt by design
      m.userData.roadOk = true
      addMesh(m)
      spent += zt
    }
  }
  yield

  // Open-sea sailboats and motor boats (synchronous, independent of OSM extras feed)
  if (water && water.anyWaterIn(b.minX, b.minZ, b.maxX, b.maxZ)) {
    stepLabel.now = 'coastal boats'
    const seaBoats = yield* buildSeaBoatsSteps({
      bounds: b,
      owns,
      roadDist: (x, z) => (field ? field.at(x, z) : 200),
      coast: {
        bounds: b,
        features: feed?.extrasIn(b.minX - 160, b.minZ - 160, b.maxX + 160, b.maxZ + 160) ?? [],
        toLngLat: (x, z) => ctx.proj.toLngLat(x, z),
        waterAt: (x, z) => {
          const w = water.waterAt(x, z)
          return w?.sea && groundY(x, z) <= w.level - .18 && !inHouse(x, z, 10) ? w.level : null
        },
      },
      openSeaLevelAt: (x, z) => {
        const w = water.waterAt(x, z)
        if (!w?.sea) return null
        for (let q = 0; q < 8; q++) {
          const ang = (q * Math.PI) / 4
          if (!water.waterAt(x + Math.cos(ang) * 55, z + Math.sin(ang) * 55)?.sea) return null
        }
        if (groundY(x, z) > w.level - 0.3 || inHouse(x, z, 15)) return null
        return w.level
      },
      blockedAt: (x, y, z) => rc.hitR(x, y - 2, y + 18, z, 10) !== null,
      lean: a.lean,
      seed: 31337,
    })
    if (seaBoats.geometry) {
      const m = new THREE.Mesh(seaBoats.geometry, a.houseMat)
      m.matrixAutoUpdate = false
      m.userData.kind = 'sea boats'
      seaMotion(m)
      m.userData.caster = true
      addMesh(m)
    }
  }

  // The clearance net over what the rider's road drew (0 expected: the builders keep clear on their own)
  if (edgeGeo) {
    stepLabel.now = 'extras sweep'
    const res = yield* sweepClearanceSteps(group, rc)
    info.clearance += res.count
    noteWorst(info, res.violations)
  }

  // ---- the features (tile feed): now if it has landed, else late
  const featureState = { spent: 0 }
  const features = function* (): Steps<void> {
    if (!feed) return
    const fcap = Math.max(0, allow - spent)
    const list = feed.extrasIn(b.minX, b.minZ, b.maxX, b.maxZ).filter((e) => EXTRAS_DRAWN.includes(e.kind) || HEDGE_KINDS.has(e.kind))
    stepLabel.now = 'extras plan'
    const items: PlannedExtra[] = []
    let demand = 0
    const wet = water ? (x: number, z: number) => water.waterAt(x, z) !== null : undefined
    const roadDist = (x: number, z: number) => (field ? field.at(x, z) : Infinity)
    let mark = performance.now()
    for (let i = 0; i < list.length; i += 120) {
      const plan = planExtras({ features: list.slice(i, i + 120), box: b, roadDist, lean: a.lean, wet })
      for (const it of plan.items) {
        // A spot on a house is not drawn
        if ((it.e.point || !HEDGE_KINDS.has(it.e.kind)) && it.e.point && inHouse(it.e.point[0], it.e.point[1], 1.5)) continue
        items.push(it)
        demand += it.cost
      }
      if (performance.now() - mark > 4) {
        yield
        mark = performance.now()
      }
    }
    // J13b: the features by the route first (the rider passes them), then nearest the road as before
    const nearOf = new Map<PlannedExtra, boolean>()
    if (routeDist) for (const it of items) nearOf.set(it, featureRouteDist(it.e, routeDist, NEAR_FEATURE_M) <= NEAR_FEATURE_M)
    items.sort((p, q) => Number(!!nearOf.get(q)) - Number(!!nearOf.get(p)) || p.rank - q.rank)
    info.features.near = [...nearOf.values()].filter(Boolean).length
    info.features.planned = items.length
    info.features.demand = Math.round(demand)
    const { batches, hedges, skipped } = batchExtras(items, fcap)
    info.features.skipped = skipped
    yield
    const props = new TriAcc()
    // F4: line triangles in the props mesh, reported under info.lines and kept out of the ledger's accounts (tris/spent), like the F2 banks
    let lineTrisInProps = 0
    let smudgeTrisInProps = 0
    let keepSphere: THREE.Sphere | null = null
    // F6: the lines laid and the OSM ones, for the smudges to keep off
    const lineProbe = new LineProbe()
    const laidRuns: Array<{ pts: ReadonlyArray<readonly [number, number]>; hedge: boolean }> = []
    const cableParts: Float32Array[] = []
    const turbines: Array<{ x: number; y: number; z: number; yaw: number; r: number }> = []
    const stats: Record<string, number> = {}
    stepLabel.now = 'extras build'
    const blocked = (x: number, y: number, z: number) => rc.hit(x, y, z) !== null
    const seed = seedOf(cell)
    let drawn = 0
    const limit = fcap * 1.1
    const offBuilding = (x: number, z: number, r = 0.6) => !inHouse(x, z, r) && !(water && water.waterAt(x, z))
    const allMarinas = feed.extrasIn(b.minX - 250, b.minZ - 250, b.maxX + 250, b.maxZ + 250).filter((e) => e.kind === 'marina')
    const allPiers = feed.extrasIn(b.minX - 100, b.minZ - 100, b.maxX + 100, b.maxZ + 100).filter((e) => e.kind === 'pier')
    const waterLevelAt = water ? (x: number, z: number) => water.waterAt(x, z)?.level ?? null : undefined
    const placedBoats: Array<[number, number]> = []
    const plannedMarinas: WorldExtra[] = []
    for (const batch of batches) {
      if (props.tris >= limit) break
      const rest: WorldExtra[] = []
      for (const e of batch) {
        if (e.kind === 'marina') plannedMarinas.push(e)
        else rest.push(e)
      }
      if (!rest.length) {
        drawn += batch.length
        yield
        continue
      }
      const ex = yield* buildExtrasSteps({ extras: rest, toLngLat: (x, z) => ctx.proj.toLngLat(x, z), groundY, owns, roadDist, lean: a.lean, seed, countryAt: (x, z) => country(x, z, 0), urban, waterLevelAt, marinas: allMarinas, contextPiers: allPiers, placedBoats, blockedAt: blocked, offBuilding })
      if (ex.props) props.addGeo(ex.props)
      if (ex.cables) {
        cableParts.push(ex.cables.getAttribute('position').array as Float32Array)
        ex.cables.dispose()
      }
      turbines.push(...ex.turbines)
      for (const [k, v] of Object.entries(ex.stats)) stats[k] = (stats[k] ?? 0) + v
      drawn += batch.length
      yield
    }
    if (plannedMarinas.length && props.tris < limit) {
      const ex = yield* buildExtrasSteps({ extras: plannedMarinas, groundY, owns, roadDist, lean: a.lean, seed, countryAt: (x, z) => country(x, z, 0), urban, waterLevelAt, marinas: allMarinas, placedBoats, blockedAt: blocked, offBuilding })
      if (ex.props) props.addGeo(ex.props)
      if (ex.cables) {
        cableParts.push(ex.cables.getAttribute('position').array as Float32Array)
        ex.cables.dispose()
      }
      for (const [k, v] of Object.entries(ex.stats)) stats[k] = (stats[k] ?? 0) + v
      drawn += plannedMarinas.length
      yield
    }
    // Hedges: strips along the line, clear of roads, houses and water
    let hedgeM = 0
    const hp = { p: [] as number[], c: [] as number[] }
    // J13b: the strip is HEDGE_HALF_W wide either side of its line, the test clears that and a margin (0.3 m let Annecy's sides touch)
    const hedgeOk = (x: number, y: number, z: number) => rc.hitR(x, y - 0.2, y + 1.6, z, HEDGE_HALF_W + 0.15) === null && !inHouse(x, z, 0.5) && !(water && water.waterAt(x, z))
    for (const batch of hedges) {
      if (props.tris + hp.p.length / 9 >= limit) break
      for (const e of batch) {
        if (!e.line) continue
        const t = hedgeStrip(hp, e.line, groundY, hedgeOk, owns, seed)
        if (t) hedgeM += e.line.length ? Math.round(t / 4) : 0
      }
      drawn += batch.length
      yield
    }
    if (hp.p.length) props.add(hp.p, hp.c)
    info.features.hedgeM = hedgeM
    // F4: the edges of the landuse polygons within 300 m of a road (hedgerows, walls, fences, lavender rows), by biome, into the same props mesh
    const lineHost: 'props' | 'buildings' | 'none' = props.tris > 0 ? 'props' : a.lineTail?.ok() ? 'buildings' : 'none'
    if (a.landLines && a.landLines.capTris > 0 && data.mvtOk && field && !linesOff() && lineHost !== 'none') {
      const lp = { p: [] as number[], c: [] as number[] }
      const routeDist = a.routeDist
      const season = a.look?.season ?? 'summer'
      const existing = list.filter((e) => e.line && e.line.length > 1).map((e) => e.line as ReadonlyArray<readonly [number, number]>)
      const stats = yield* layFieldLines({
        polys: [...data.mvt.fields, ...data.mvt.meadows],
        fields: data.mvt.fields,
        bounds: b,
        roadDist,
        biomeAt: (x, z) => (a.look ? a.look.mixAt(x, z).a : 'temperate'),
        season,
        // The rider's road keeps its J13b walls and fences: nothing of ours within their reach of it
        pointOk: (x, z) => !(routeDist && routeDist(x, z, J13B_ZONE_M) < J13B_ZONE_M) && !builtUp(x, z) && !(water && water.waterAt(x, z)) && !inHouse(x, z, 2.5),
        groundY,
        ok: hedgeOk,
        roads: rc,
        owns,
        existing,
        capTris: a.landLines!.capTris,
        density: a.landLines!.density,
        lean: a.lean,
        acc: lp,
        laidRuns,
      })
      Object.assign(info.lines, stats)
      info.lines.into = lineHost
      if (lp.p.length) {
        if (lineHost === 'props') {
          props.add(lp.p, lp.c)
          lineTrisInProps = lp.p.length / 9
        }
        else if (!a.lineTail!.attach(lp.p, lp.c)) Object.assign(info.lines, emptyLinesStats())
      }
    }
    // F6: far smudges, flat strokes 140-300 m off the road, into the same host as the lines (0 calls, not charged to the ledger)
    if (a.landLines && a.landLines.density >= SMUDGE_FROM_DENSITY && data.mvtOk && field && a.look && a.routeDist && !smudgesOff() && lineHost !== 'none') {
      const look = a.look
      for (const l of list) if (l.line && l.line.length > 1) lineProbe.addLine(l.line, HEDGE_KINDS.has(l.kind))
      for (const r of laidRuns) lineProbe.addLine(r.pts, r.hedge)
      const wcGround = (x: number, z: number): SmudgeGround => {
        let c = codeAt(x, z)
        if (c === 0) c = look.farCode(x, z)
        if (c === BUILDING_CODE || c === GROUND_CODE.water || c === GROUND_CODE.ice || c === GROUND_CODE.rock || c === GROUND_CODE.sand || c === GROUND_CODE.residential || c === WC_BARE_CODE || c === BENCH_CODE) return 'none'
        if (c === GROUND_CODE.wood) return 'wood'
        if (c === WC_SHRUB_CODE) return 'scrub'
        if (c === GROUND_CODE.farmland) return 'farm'
        return 'open'
      }
      const sphere = lineHost === 'props' ? props.sphere() : a.lineTail?.sphere?.() ?? null
      const sp = { p: [] as number[], c: [] as number[] }
      keepSphere = sphere ? sphere.clone() : null
      const stats = yield* laySmudges({
        bounds: b,
        roadDist,
        routeDist: a.routeDist,
        groundAt: wcGround,
        biomeAt: (x, z) => look.mixAt(x, z).a,
        heightAt: groundY,
        clear: (x, z, pad) => !builtUp(x, z) && !inHouse(x, z, pad) && !(water && waterBlocked(water, { cx: x, cz: z, w: pad * 2, d: pad * 2, ux: 1, uz: 0 })),
        snowLineAt: (x, z) => look.groundLookAt(x, z).snow,
        lineNear: (x, z, r) => lineProbe.near(x, z, r),
        density: a.landLines.density,
        lean: a.lean,
        groundY,
        season: look.season,
        paintAt: (x, z, out) => {
          const gl = look.groundLookAt(x, z)
          return out.copy(gl.low).lerp(gl.high, Math.max(0, Math.min(1, (groundY(x, z) - 800) / 1200)))
        },
        acc: sp,
        sphere,
      })
      Object.assign(info.smudges, stats)
      info.smudges.into = lineHost
      if (sp.p.length) {
        if (lineHost === 'props') {
          props.add(sp.p, sp.c)
          smudgeTrisInProps = sp.p.length / 9
        } else if (!a.lineTail!.attach(sp.p, sp.c, keepSphere ?? undefined)) Object.assign(info.smudges, emptySmudgeStats())
      }
    }
    const g = props.geometry()
    // The strokes sit inside the sphere the mesh had without them: keep exactly it, so the culling is today's
    if (g && keepSphere && smudgeTrisInProps && lineHost === 'props') g.boundingSphere = keepSphere
    if (g) {
      const m = new THREE.Mesh(g, a.houseMat)
      m.matrixAutoUpdate = false
      m.userData.kind = 'extras'
      m.userData.caster = true
      addMesh(m)
    }
    let cableTris = 0
    if (cableParts.length) {
      let n = 0
      for (const p of cableParts) n += p.length
      const all = new Float32Array(n)
      let o = 0
      for (const p of cableParts) {
        all.set(p, o)
        o += p.length
      }
      const cg = new THREE.BufferGeometry()
      cg.setAttribute('position', new THREE.BufferAttribute(all, 3))
      cg.computeBoundingSphere()
      const lines = new THREE.LineSegments(cg, a.mats.cable)
      lines.matrixAutoUpdate = false
      // Cables don't write depth. Keep them ahead of the late sky in
      // the picture even when their backdrop is empty.
      lines.renderOrder = 0.5
      lines.userData.kind = 'cables'
      addMesh(lines)
      cableTris = 0
    }
    let bladeTris = 0
    if (turbines.length) {
      const bg = bladeGeometry()
      const blades = new THREE.InstancedMesh(bg, a.mats.blade, turbines.length)
      const Q = new THREE.Quaternion()
      const UP = new THREE.Vector3(0, 1, 0)
      turbines.forEach((t, i) => blades.setMatrixAt(i, m4.compose(v3.set(t.x, t.y, t.z), Q.setFromAxisAngle(UP, Math.PI / 2 - t.yaw), new THREE.Vector3(t.r, t.r, t.r))))
      blades.instanceMatrix.needsUpdate = true
      blades.computeBoundingSphere()
      blades.frustumCulled = false
      blades.userData.kind = 'turbine blades'
      blades.userData.caster = false
      addMesh(blades)
      bladeTris = geoTris(bg) * turbines.length
    }
    const tris = chargedExtrasTris(props.tris, lineTrisInProps + smudgeTrisInProps, cableTris, bladeTris)
    featureState.spent = tris
    info.features = { ...info.features, state: 'built', drawn, hedgeM, turbines: turbines.length, tris, stats }
    info.tris += tris
    yield
    stepLabel.now = 'extras sweep'
    const res = yield* sweepClearanceSteps(group, rc)
    info.clearance += res.count
    noteWorst(info, res.violations)
  }

  // What the first part drew
  info.tris = Math.round(spent)
  const ready = () => !!feed && feed.settledNear(b.minX, b.minZ, b.maxX, b.maxZ)
  let late: LateExtras | null = feed ? { ready, run: features } : null
  // The feed has landed already (a revisited cell, a warm session): the features are built in this build
  if (late && ready()) {
    yield* features()
    late = null
  }
  info.ms = performance.now() - t00
  return { group, info, pieces: railPieces, signals: railSignals, late, snow }
}
