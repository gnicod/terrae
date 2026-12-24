// World v2 road network (job J4): the session-wide merge of every cell's graph slice, one height profile
// per way (cached), one NodeHeights, a nearest-road query and the road distance field.
//
//   addWays(ways)               merge a cell's slice (deduplicated by way id)
//   ensureProfilesSteps(input)  profile the slice's ways from the cell's DEM, then solve the junction nodes
//                               that lie inside the cell and ease their ways (Steps: yields about every SLICE_MS)
//   heightAt(wayId, t)          the eased road height `t` metres along a way
//   nearest(x, z, maxM)         the closest road centre line {wayId, t, d}
//   distanceField(cell, bounds) distance to the nearest road EDGE on a 10 m raster (worker job `field`)
//
// Partial DEM: a cell only holds the Terrarium tiles around it, so a way that leaves them has NaN samples
// (tryDemAt). Those are filled from later cells' DEM; until then the way's profile is provisional (gaps
// interpolated) and it is rebuilt when coverage grows. A junction is only SOLVED when every incident way
// has DEM all around it (RELIABLE_M each side), so a provisional profile never fixes a node height.
// First solve wins, whichever cell gets there first (NodeHeights).

import { BUCKET_M, bucketKey, candidatesAt, type MatchWindow } from './match-window'
import { runSync, type Steps } from '../shared/steps'
import { buildProfile, CLASS_WEIGHT, MOUTH_BLEND_M, MOUTH_MIN_FLAT_M, profileAt, profileClass, sampleWay, SMOOTH_M, type Profile, type ProfileClass, type ProfileKind, type WaySamples } from './road-profile'
import { NodeHeights, SAG_REACH_M, sagDeck, type IncidentWay, type Shoulder } from './node-heights'
import { smoothWay } from './way-smooth'
import { approachRun, previewCap, refineSharedCuts, repairGrades, roundJunctionRamps } from './junction-ramps'
import { fitSolved } from './solved-fit'
import { TUBE_MIN_M } from './tube'
import { bestOfThree, p95Of } from './best-of-three'
import { MEDIAN_CLASSES, MEDIAN_MAX_M, MEDIAN_WALL_MAX_M } from './medians'
import { buildDistanceField, FIELD_CELL_M, HALF_WIDTH_M, type DistanceFieldData, type FieldBounds, type FieldInput, type FieldLine } from './distance-field'
import { STRIP_HALF_M } from './cell-terrain'
import { switchbackWidths, widthAt, type RoadWidths } from './road-width'

/** What the network reads of a way (a J3 SliceWay fits) */
export interface NetWay {
  id: number
  k: string
  br?: 1
  tu?: 1
  layer?: number
  surface?: string
  /** junction=roundabout */
  roundabout?: boolean
  name?: string
  ref?: string
  /** For a bike: 1 forward only, -1 backward only, 0 both */
  ow?: number
  osm: ArrayLike<number>
  x: ArrayLike<number>
  z: ArrayLike<number>
}

/** What ensureProfiles reads of a cell (a J3 CellData plus its bounds fits) */
export interface NetCell {
  dem: { tryDemAt(x: number, z: number): number }
  graph: { ways: readonly NetWay[] }
  bounds: FieldBounds
}

export interface Nearest {
  wayId: number
  /** Metres along the way */
  t: number
  /** Metres from the centre line */
  d: number
}

/** A road near a point: where on the way, how far from its centre line and which way the line runs there */
export interface Candidate extends Nearest {
  /** OSM endpoint when the nearest projection stops at the end of the way */
  endNode?: number
  /** Unit direction of the way's segment (x, z) in the way's own order */
  dx: number
  dz: number
}

export interface NetworkStats {
  waysKnown: number
  waysProfiled: number
  nodesSolved: number
  /** Per way profile cost (profile + ease), ms, over the last PROFILE_WINDOW builds */
  profileMs: { p50: number; p95: number; max: number; /** Smallest p95 of three consecutive runs of the window */ best: number }
  /** Last distance field: compute ms (worker) and wall ms (request to result) */
  fieldMs: number
  fieldWallMs: number
  fields: number
}

/** A way as the terrain and road builders read it (J5): its geometry, samples, class and eased profile */
export interface NetLine {
  widths?: RoadWidths
  wayId: number
  cls: ProfileClass
  /** The way's vertices */
  x: ArrayLike<number>
  z: ArrayLike<number>
  /** Profile samples (same indexing as profile.y / kind) */
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  /** 1 where the raw DEM stands 3 m or more off the road */
  bench: Uint8Array
  profile: Profile
  way: NetWay
}

/** The nearest road with its height and kind at that point */
export interface RoadHit {
  wayId: number
  y: number
  kind: ProfileKind
  cls: ProfileClass
  /** Metres from the centre line */
  d: number
  t: number
  /** The way is a dived tunnel (Profile.dive) */
  dive?: boolean
}

/** What a bake solved for one way (J14) */
export interface SolvedWay {
  /** The DEM under each profile sample, NaN where none was held */
  raw: ArrayLike<number>
  /** The eased profile before the session's filter */
  y: Float32Array
  kind: ArrayLike<number>
  straight: boolean
  dive: boolean
}

/** ProfileKind by its code in a blob */
export const KIND_CODES: readonly ProfileKind[] = ['ground', 'bridge', 'tunnel', 'cutting']

export type FieldRunner = (input: FieldInput) => Promise<{ field: DistanceFieldData; ms: number }>

interface Entry {
  way: NetWay
  /** The way as it was first added, before the smoothing (J14: a bake writes this geometry in every cell's blob, so the first cell loaded cannot change the samples) */
  given: NetWay
  cls: ProfileClass
  samples: WaySamples
  /** DEM per sample, NaN = not held yet */
  raw: Float64Array
  gaps: number
  base: Profile | null
  /** base eased to the solved junction heights, before the profile filter */
  pre: Profile | null
  /** Original solved samples for round-tripping a bake without applying the curve twice */
  unrounded?: Profile
  cuts?: ReturnType<typeof refineSharedCuts>
  ridden?: Profile
  /** pre after the profile filter */
  filt: Profile | null
  /** filt with its ends laid on the bridge decks they meet (matchDeck): what everything reads */
  eased: Profile | null
  /** The filter version `eased` was made at */
  filterV: number
  /** Solved nodes this entry was eased to */
  easedTo: number
  /** Cumulative length at each vertex (for nearest) */
  cum: Float64Array
  /** Divided carriageways (J13b): per sample the foot on the opposite carriageway (x, z; NaN = none), null = not a candidate */
  pair?: Float64Array | null
  /** A path beside a carriageway (J13b): per sample the carriageway's foot and its opposite foot (x, z, x, z; NaN = none), null = none */
  side?: Float64Array | null
}

interface NodeRef {
  entry: Entry
  /** Index in the way's node list */
  i: number
}

/** sideFeet: a path beside a carriageway, edges at most this far apart, bearings within SIDE_DEG, levels within SIDE_MAX_DH_M by the DEM */
export const SIDE_REACH_M = 4
export const SIDE_DEG = 20
export const SIDE_MAX_DH_M = 3
const PROFILE_WINDOW = 400
const SLICE_MS = 1.5
/** Ground smoothing reads a running median of five, so it needs two
 * samples past the smoothing radius. Keep the larger structure margin. */
const MEDIAN_RADIUS = 2
const STRUCTURE_MARGIN_M = 50
/** matchDeck: a way's end is level with the deck it meets for this long (past the mouth cut of an acute arm), then blends back over MOUTH_BLEND_M */
export const DECK_FLAT_M = 12
/** A deck within this of the height the way has at the node is left alone */
export const DECK_MATCH_MIN_M = 0.005
/** A way piece shorter than this between two junctions, ending at one of them, joins them into one knot (one height): below it the
 *  two mouth flats (MOUTH_MIN_FLAT_M each, the mouth cut of an acute arm reaches 11 m) and a blend between them do not fit */
export const KNOT_M = 2 * MOUTH_MIN_FLAT_M + MOUTH_BLEND_M
/** A knot reaches no farther than this from the node it is solved from */
export const KNOT_SPAN_M = 60
// Keep short, flat connectors level. Once a street has room for a
// junction mouth, absorbing its climb into a chain of level crossings
// can put several metres of rise into the next few metres of road.
export const KNOT_EDGE_RISE_M = 0.6
export const KNOT_EDGE_MAX_GRADE = 0.2
/** How far the field gathers lines beyond its bounds. A cell reads the roads within 48 m and rejects by its field past 56 m, so the
 *  field must know every road that close (J13b seams: at 40 m a cell rejected a road 44 m past its border that its neighbour
 *  saw, and the border vertex the two share took two heights, 10 m apart at Alpe) */
const FIELD_GROW_M = 60

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

export class RoadNetwork {
  readonly nodes = new NodeHeights()
  private readonly entries = new Map<number, Entry>()
  private readonly nodeWays = new Map<number, NodeRef[]>()
  private readonly buckets = new Map<number, Array<{ entry: Entry; seg: number }>>()
  private readonly costs: number[] = []
  private readonly runField: FieldRunner
  private fieldMs = 0
  private fieldWallMs = 0
  private fields = 0
  private profiled = 0
  private filter: ((x: ArrayLike<number>, z: ArrayLike<number>, p: Profile) => Profile) | null = null
  private filterVersion: () => number = () => 0
  /** J14: the profiles and node heights were solved by a bake (loadSolved): nothing is profiled, solved or eased here */
  private frozen = false

  /** Bumps whenever a way's profile is set: anything built on the profiles can tell it may be stale */
  version = 0

  /** Round the bends of the ways when they are added (J13); the tests and the ?w3dsmooth=off dev switch turn it off */
  smooth = true

  /**
   * GS1: what loadSolved does with a way whose baked profile has another sample count than the way here. A bake samples in the
   * frame of the route it baked (its start is the projection's origin): a session with another origin sees each way a few tenths
   * of a percent longer or shorter, and a long way gets a sample more or less. false: a hybrid ride rebuilds the mismatched way locally. Strict readers throw.
   * true (the plane, which never shares the bake's origin): the profile is carried onto this way's samples (solved-fit.ts), and a
   * way it cannot be carried onto is left unsolved (loadSolved returns its id) and profiled here
   */
  misfitLocal = false
  /** A hybrid session can profile just a mismatched way using the cell DEM.
   * Strict bake readers must still reject an incompatible profile. */
  protected readonly rebuildMisfits: boolean = false
  /** GS1: baked ways whose profile was carried onto another sample count (fitSolved) */
  refitted = 0

  constructor(runField?: FieldRunner) {
    this.runField = runField ?? (async (input) => {
      const t0 = performance.now()
      return { field: buildDistanceField(input), ms: performance.now() - t0 }
    })
  }

  /**
   * J14: a way's profile as a bake solved it (cell-blob.ts): the DEM under each sample, the eased profile before the session's filter
   * and the node heights. `kind` is the ProfileKind index of each sample (KIND_CODES)
   */
  loadSolved(ways: readonly NetWay[], solved: ReadonlyMap<number, SolvedWay>, nodes: Iterable<readonly [number, number]>): number[] {
    return runSync(this.loadSolvedSteps(ways, solved, nodes))
  }

  *loadSolvedSteps(ways: readonly NetWay[], solved: ReadonlyMap<number, SolvedWay>, nodes: Iterable<readonly [number, number]>): Generator<void, number[]> {
    const misfits: number[] = []
    // One bake frame a blob: the stretch that fitted one way starts the next way's search
    const hint = { r: 1 }
    for (let i = 0; i < ways.length; i += 32) {
      this.addWays(ways.slice(i, i + 32))
      yield
    }
    let count = 0
    // A neighbouring bake can have solved the same junction against
    // different terrain. Honour the first shared datum in either order.
    const rejoin = new Set<Entry>()
    for (const [id, h] of nodes) {
      if (++count % 512 === 0) yield
      const fresh = !this.nodes.has(id)
      this.nodes.load(id, h)
      if (fresh) for (const { entry, i } of this.nodeWays.get(id) ?? []) {
        const profile = entry.pre
        if (profile && !profile.straight && !profile.dive && Math.abs(profile.y[profile.nodeAt[i]] - h) > .015) rejoin.add(entry)
      }
    }
    for (const given of ways) {
      if (++count % 32 === 0) yield
      const e = this.entries.get(given.id)
      let sol = solved.get(given.id)
      if (!e || !sol || e.base) continue
      const n = e.samples.s.length
      if (this.misfitLocal && (sol.y.length !== n || sol.raw.length !== n || sol.kind.length !== n)) {
        // GS1: a bake in another frame (solved-fit.ts): its profile read at this way's samples, else the way is profiled here
        const fit = fitSolved(e.way.x, e.way.z, e.samples, sol, hint)
        if (!fit) {
          misfits.push(given.id)
          continue
        }
        sol = fit
        this.refitted++
      }
      if (sol.y.length !== n || sol.raw.length !== n || sol.kind.length !== n) {
        if (!this.rebuildMisfits) throw new Error(`way ${given.id}: the blob holds ${sol.y.length} profile samples, the way has ${n}`)
        misfits.push(given.id)
        continue
      }
      for (let i = 0; i < n; i++) e.raw[i] = sol.raw[i]
      e.gaps = 0
      const kind: ProfileKind[] = new Array(n)
      for (let i = 0; i < n; i++) kind[i] = KIND_CODES[sol.kind[i]] ?? 'ground'
      const p: Profile = { s: Float32Array.from(e.samples.s), y: sol.y, kind, nodeAt: e.samples.nodeAt, cls: e.cls, straight: sol.straight, ...(sol.dive ? { dive: true } : {}) }
      e.base = p
      this.profiled++
      this.settle(e, p)
      if (!p.straight && !p.dive) for (let i = 0; i < e.way.osm.length; i++) {
        const height = this.nodes.get(e.way.osm[i])
        if (height !== undefined && Math.abs(p.y[p.nodeAt[i]] - height) > .015) {
          rejoin.add(e)
          break
        }
      }
      let k = 0
      for (let i = 0; i < e.way.osm.length; i++) if (this.nodes.has(e.way.osm[i])) k++
      e.easedTo = k
    }
    for (const entry of rejoin) {
      this.reease(entry, true)
      if (++count % 8 === 0) yield
    }
    this.frozen = true
    return misfits
  }

  /** Merge ways (already known ids are skipped) */
  addWays(ways: readonly NetWay[]): void {
    for (const given of ways) {
      if (this.entries.has(given.id) || given.x.length < 2) continue
      const way = this.smooth ? smoothWay(given) : given
      const samples = sampleWay(way.x, way.z)
      const raw = new Float64Array(samples.s.length).fill(NaN)
      const cum = new Float64Array(way.x.length)
      for (let i = 1; i < cum.length; i++) cum[i] = cum[i - 1] + Math.hypot(way.x[i] - way.x[i - 1], way.z[i] - way.z[i - 1])
      const entry: Entry = { way, given, cls: profileClass(way.k), samples, raw, gaps: raw.length, base: null, pre: null, filt: null, eased: null, filterV: -1, easedTo: 0, cum }
      this.entries.set(way.id, entry)
      if (way.roundabout) this.nodes.joinRing(way.osm)
      for (let i = 0; i < way.osm.length; i++) {
        const id = way.osm[i]
        if (!id) continue
        let list = this.nodeWays.get(id)
        if (!list) this.nodeWays.set(id, (list = []))
        list.push({ entry, i })
      }
      for (let i = 0; i + 1 < way.x.length; i++) {
        const x0 = Math.floor(Math.min(way.x[i], way.x[i + 1]) / BUCKET_M)
        const x1 = Math.floor(Math.max(way.x[i], way.x[i + 1]) / BUCKET_M)
        const z0 = Math.floor(Math.min(way.z[i], way.z[i + 1]) / BUCKET_M)
        const z1 = Math.floor(Math.max(way.z[i], way.z[i + 1]) / BUCKET_M)
        for (let bx = x0; bx <= x1; bx++) {
          for (let bz = z0; bz <= z1; bz++) {
            const k = bucketKey(bx, bz)
            let b = this.buckets.get(k)
            if (!b) this.buckets.set(k, (b = []))
            b.push({ entry, seg: i })
          }
        }
      }
    }
  }

  /**
   * J13b (Nice km 3.5): the two carriageways of a divided road, 12 to 30 m apart, read the DEM (a surface model: trees, kiosks,
   * buildings) at two spots and came out 2 to 3 m apart where both are really flat. The island between them got retaining walls and
   * the ground between the two levels stood over the lower carriageway. Each carriageway now reads the mean of the DEM under it and
   * under the opposite carriageway (the same pair rule as medians.ts: one-way, same name or ref, opposite directions, centre lines
   * within MEDIAN_MAX_M), so both take one height across the pair. Two levels further apart than MEDIAN_WALL_MAX_M stay apart
   */
  private *pairFeet(e: Entry): Steps<Float64Array | null> {
    const w = e.way
    if (!w.ow || w.br || w.tu || !MEDIAN_CLASSES.has(e.cls) || (!w.name && !w.ref)) return null
    const { x, z } = e.samples
    const n = x.length
    const out = new Float64Array(2 * n).fill(NaN)
    let any = false
    let mark = performance.now()
    for (let i = 0; i < n; i++) {
      if ((i & 31) === 31 && performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
      const i0 = Math.max(0, i - 1)
      const i1 = Math.min(n - 1, i + 1)
      const f = this.oppositeFoot(e, x[i], z[i], (x[i1] - x[i0]) * w.ow, (z[i1] - z[i0]) * w.ow)
      if (!f) continue
      out[2 * i] = f[0]
      out[2 * i + 1] = f[1]
      any = true
    }
    return any ? out : null
  }

  /** The foot on the opposite carriageway of a divided road (pairFeet's rule) of the point (px, pz) of `e` travelling (dax, daz) */
  private oppositeFoot(e: Entry, px: number, pz: number, dax: number, daz: number): [number, number] | null {
    const w = e.way
    if (!w.ow || w.br || w.tu || !MEDIAN_CLASSES.has(e.cls) || (!w.name && !w.ref)) return null
    const dal = Math.hypot(dax, daz)
    if (dal < 1e-6) return null
    let best = MEDIAN_MAX_M
    let out: [number, number] | null = null
    const bx0 = Math.floor((px - MEDIAN_MAX_M) / BUCKET_M)
    const bx1 = Math.floor((px + MEDIAN_MAX_M) / BUCKET_M)
    const bz0 = Math.floor((pz - MEDIAN_MAX_M) / BUCKET_M)
    const bz1 = Math.floor((pz + MEDIAN_MAX_M) / BUCKET_M)
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let bz = bz0; bz <= bz1; bz++) {
        for (const { entry: b, seg } of this.buckets.get(bucketKey(bx, bz)) ?? []) {
          const v = b.way
          if (b === e || !v.ow || v.br || v.tu || !MEDIAN_CLASSES.has(b.cls)) continue
          if (!((w.name && w.name === v.name) || (w.ref && w.ref === v.ref))) continue
          const ax = v.x[seg]
          const az = v.z[seg]
          const dx = v.x[seg + 1] - ax
          const dz = v.z[seg + 1] - az
          const l2 = dx * dx + dz * dz
          if (l2 < 1e-9) continue
          const t = ((px - ax) * dx + (pz - az) * dz) / l2
          // The foot inside the segment (an end of the other way is not a pair; a vertex between two segments is found by both)
          if (t < 0 || t > 1) continue
          const fx = ax + t * dx
          const fz = az + t * dz
          const d = Math.hypot(px - fx, pz - fz)
          if (d >= best) continue
          const dot = (dax * dx * v.ow + daz * dz * v.ow) / (dal * Math.sqrt(l2))
          if (dot > -0.7) continue
          best = d
          out = [fx, fz]
        }
      }
    }
    return out
  }

  /**
   * J13b (Nice km 3.5): a footway or cycle track beside a carriageway read the DEM 8 m off the road, under the sea wall, and came out
   * 2.3 m below the promenade it belongs to: the bank between them stood as grass shards over both edges. A path sample (not a bridge or
   * tunnel) whose nearest carriageway runs its bearing (within SIDE_DEG) with edges at most SIDE_REACH_M apart reads the DEM where
   * that carriageway reads it (the foot on its centre line, and the opposite carriageway's foot when it is one half of a divided road),
   * so the two ride one level. A carriageway more than SIDE_MAX_DH_M above or below by the DEM is another level (a quai under its
   * road): the path keeps its own ground. Per sample: foot x, z, opposite foot x, z (NaN = none); null = no sample is beside a road
   */
  private *sideFeet(e: Entry): Steps<Float64Array | null> {
    const w = e.way
    if (e.cls !== 'path' || w.br || w.tu || (w.layer ?? 0) !== 0) return null
    const { x, z } = e.samples
    const n = x.length
    const out = new Float64Array(4 * n).fill(NaN)
    const cosMin = Math.cos((SIDE_DEG * Math.PI) / 180)
    const reach = STRIP_HALF_M.motorway + STRIP_HALF_M.path + SIDE_REACH_M
    let any = false
    let mark = performance.now()
    for (let i = 0; i < n; i++) {
      if ((i & 31) === 31 && performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
      const i0 = Math.max(0, i - 1)
      const i1 = Math.min(n - 1, i + 1)
      const tx = x[i1] - x[i0]
      const tz = z[i1] - z[i0]
      const tl = Math.hypot(tx, tz)
      if (tl < 1e-6) continue
      let best = Infinity
      let foot: { fx: number; fz: number; b: Entry; dx: number; dz: number } | null = null
      const bx0 = Math.floor((x[i] - reach) / BUCKET_M)
      const bx1 = Math.floor((x[i] + reach) / BUCKET_M)
      const bz0 = Math.floor((z[i] - reach) / BUCKET_M)
      const bz1 = Math.floor((z[i] + reach) / BUCKET_M)
      for (let bx = bx0; bx <= bx1; bx++) {
        for (let bz = bz0; bz <= bz1; bz++) {
          for (const { entry: b, seg } of this.buckets.get(bucketKey(bx, bz)) ?? []) {
            const v = b.way
            if (b === e || b.cls === 'path' || v.br || v.tu || (v.layer ?? 0) !== 0) continue
            const ax = v.x[seg]
            const az = v.z[seg]
            const dx = v.x[seg + 1] - ax
            const dz = v.z[seg + 1] - az
            const l2 = dx * dx + dz * dz
            if (l2 < 1e-9) continue
            const t = ((x[i] - ax) * dx + (z[i] - az) * dz) / l2
            if (t < 0 || t > 1) continue
            const fx = ax + t * dx
            const fz = az + t * dz
            const d = Math.hypot(x[i] - fx, z[i] - fz)
            if (d >= best || d > STRIP_HALF_M[b.cls] + STRIP_HALF_M.path + SIDE_REACH_M) continue
            if (Math.abs(tx * dx + tz * dz) / (tl * Math.sqrt(l2)) < cosMin) continue
            best = d
            foot = { fx, fz, b, dx, dz }
          }
        }
      }
      if (!foot) continue
      out[4 * i] = foot.fx
      out[4 * i + 1] = foot.fz
      const ow = foot.b.way.ow || 1
      const opp = this.oppositeFoot(foot.b, foot.fx, foot.fz, foot.dx * ow, foot.dz * ow)
      if (opp) {
        out[4 * i + 2] = opp[0]
        out[4 * i + 3] = opp[1]
      }
      any = true
    }
    return any ? out : null
  }

  // On steep hills a coarse DEM can put both tunnel mouths on the slope
  // above the cut. Only correct a two-ended hump on a through road. The
  // outside samples constrain the grade, never the height of the roof.
  private fitTunnel(tube: Entry, changed: Entry[]): void {
    const length = tube.samples.total
    if (!tube.base?.straight || tube.gaps || length < 60 || length > 500) return
    const ends = [tube.way.osm[0], tube.way.osm[tube.way.osm.length - 1]]
    const arms: { e: Entry; start: number; dir: number; j: number; d: number; y: number }[] = []
    for (const id of ends) {
      const refs = this.nodeWays.get(id)
      if (this.nodes.has(id) || refs?.length !== 2) return
      const ref = refs.find(r => r.entry !== tube)
      if (!ref) return
      const { entry: e, i } = ref
      if (!e.base || e.gaps || e.way.tu || e.way.br || e.way.roundabout || e.cls !== tube.cls ||
          (i !== 0 && i !== e.way.osm.length - 1)) return
      const { s, total } = e.samples
      const dir = i === 0 ? 1 : -1
      const start = i === 0 ? 0 : s.length - 1
      let j = start
      while (Math.abs(s[j] - s[start]) < 100 && j + dir >= 0 && j + dir < s.length) {
        j += dir
      }
      const d = Math.abs(s[j] - s[start])
      const y = e.raw[j]
      if (d < 80 || e.raw[start] - y < .12 * d) return
      // Do not move a junction in the approach.
      for (let k = 1; k < e.way.osm.length - 1; k++) {
        const at = s[e.samples.nodeAt[k]]
        if ((i === 0 ? at : total - at) < d && (this.nodeWays.get(e.way.osm[k])?.length ?? 0) > 1) return
      }
      arms.push({ e, start, dir, j, d, y })
    }
    const [a, b] = arms
    const grade = (b.y - a.y) / (length + a.d + b.d)
    if (a.e === b.e || Math.abs(grade) > .05) return
    const mouths = [a.y + grade * a.d, b.y - grade * b.d]
    const bore = tube.raw.slice()
    bore[0] = mouths[0]
    bore[bore.length - 1] = mouths[1]
    tube.base = buildProfile(tube.samples, bore, tube.cls, { tu: true })
    changed.push(tube)
    arms.forEach(({ e, start, dir, j, d, y }, side) => {
      const raw = e.raw.slice()
      const s = e.samples.s
      for (let k = start; k !== j; k += dir) {
        raw[k] = mouths[side] + (y - mouths[side]) * Math.abs(s[k] - s[start]) / d
      }
      e.base = buildProfile(e.samples, raw, e.cls)
      changed.push(e)
    })
  }

  /** Fill the entry's NaN samples from this DEM and rebuild its base profile when anything was filled */
  private fill(e: Entry, dem: NetCell['dem']): boolean {
    if (e.base && e.gaps === 0) return false
    const { x, z } = e.samples
    const pair = e.pair
    const side = e.side
    let got = 0
    for (let i = 0; i < e.raw.length; i++) {
      if (!Number.isNaN(e.raw[i])) continue
      let h = dem.tryDemAt(x[i], z[i])
      if (side && !Number.isNaN(h) && !Number.isNaN(side[4 * i])) {
        // Beside a carriageway: its DEM (and its opposite carriageway's), unless that is another level; not held yet: wait for it
        let o = dem.tryDemAt(side[4 * i], side[4 * i + 1])
        if (Number.isNaN(o)) continue
        if (!Number.isNaN(side[4 * i + 2])) {
          const q = dem.tryDemAt(side[4 * i + 2], side[4 * i + 3])
          if (Number.isNaN(q)) continue
          if (Math.abs(q - o) <= MEDIAN_WALL_MAX_M) o = (o + q) / 2
        }
        if (Math.abs(o - h) <= SIDE_MAX_DH_M) h = o
      }
      if (pair && !Number.isNaN(h) && !Number.isNaN(pair[2 * i])) {
        const o = dem.tryDemAt(pair[2 * i], pair[2 * i + 1])
        // The opposite carriageway's DEM not held yet: the sample waits for it (a later cell fills both)
        if (Number.isNaN(o)) continue
        if (Math.abs(o - h) <= MEDIAN_WALL_MAX_M) h = (h + o) / 2
      }
      if (!Number.isNaN(h)) {
        e.raw[i] = h
        got++
      }
    }
    if (e.base && got === 0) return false
    e.gaps -= got
    e.base = buildProfile(e.samples, e.raw, e.cls, { br: e.way.br === 1, tu: e.way.tu === 1, rb: e.way.roundabout === true })
    if (!e.eased) this.profiled++
    this.settle(e, e.base, false)
    e.easedTo = 0
    return true
  }

  /** Is the profile of `e` trustworthy around its node `i` (no missing DEM within the smoothing reach)? */
  private reliable(e: Entry, i: number): boolean {
    if (!e.base) return false
    if (e.gaps === 0) return true
    const node = e.samples.nodeAt[i]
    const ground = !e.base.straight && !e.base.dive && e.base.kind[node] === 'ground'
    const reach = SMOOTH_M[e.cls] / 2 + (ground ? 0 : STRUCTURE_MARGIN_M)
    const s = e.samples.s
    const at = s[node]
    let lo = node
    let hi = node
    while (lo > 0 && at - s[lo - 1] < reach) lo--
    while (hi + 1 < s.length && s[hi + 1] - at < reach) hi++
    // Grid stations can move to a nearby mapped vertex. Count neighbours
    // of the outermost contributing sample instead of assuming 10 m gaps.
    if (ground) {
      lo = Math.max(0, lo - MEDIAN_RADIUS)
      hi = Math.min(s.length - 1, hi + MEDIAN_RADIUS)
    }
    for (let k = lo; k <= hi; k++) if (Number.isNaN(e.raw[k])) return false
    return true
  }

  private reease(e: Entry, retainEnds = false): void {
    if (!e.base) return
    // A neighbouring live cell can add a junction to a baked way. Keep
    // the other mouths level when the full profile is eased again.
    for (let i = 0; i < e.way.osm.length; i++) {
      const id = e.way.osm[i]
      if (this.nodes.needsIncident(id)) this.nodes.restoreIncident(id, this.incident(id))
    }
    this.settle(e, this.nodes.easeWay(e.base, e.way.osm, e.way.roundabout === true, retainEnds))
    let n = 0
    for (let i = 0; i < e.way.osm.length; i++) if (this.nodes.has(e.way.osm[i])) n++
    e.easedTo = n
  }

  /** `p` is the way's new profile before the filter: keep it and run the filter on it */
  private settle(e: Entry, p: Profile, solved = true): void {
    this.version++
    const pinned = (id: number) => this.nodes.has(id)
    const cuts = solved ? refineSharedCuts(p, e.samples, e.raw, e.way.osm, pinned) : undefined
    const curves = solved ? roundJunctionRamps(cuts?.profile ?? p, e.way.osm, pinned) : undefined
    e.cuts = curves ? cuts : undefined
    e.unrounded = curves ? p : undefined

    e.ridden = curves?.ridden
    p = curves?.surface ?? p
    if (e.way.id < 0) p = repairGrades(p, e.way.osm, pinned)
    e.pre = p
    const grid = e.cuts ?? e.samples
    e.filt = this.filter ? this.filter(grid.x, grid.z, p) : p
    e.eased = this.matchDeck(e)
    e.filterV = this.filter ? this.filterVersion() : -1
    this.pushDecks(e)
  }

  /**
   * JM (Montaigu 3771,217, 61,876, 4419,2355): a way that ends on another meets it at the height the other is DRAWN at the node. The
   * profile filter (bridges over water, J8) and the auto bridge act AFTER the junction solve, one way at a time: a deck over a stream
   * stands up to 0.55 m off the height every way was eased to, so a path joining it hung 0.42 m under the deck at the mouth cut; and a
   * side road lifted over a stream beside its junction was 0.06 m over the ground main at the cut. The end of `e` is laid on the
   * winner's drawn height at the node (its eased profile shifted to it) for DECK_FLAT_M (to the first sample past it: the cut's
   * height is read between samples), then blends back over MOUTH_BLEND_M to the filtered profile. Nothing moves where the filter left
   * the end alone. The winner is the heavier class, a through way over one that ends there, the lower id between two ends. A tagged
   * bridge (straight) keeps its ramp rules (node-heights support)
   */
  private matchDeck(e: Entry): Profile | null {
    const f = e.filt
    const pre = e.pre
    if (!f || !pre || f.straight || f.dive || e.way.roundabout || pre.y.length !== f.y.length) return f
    const osm = e.way.osm
    const last = osm.length - 1
    const wins = (g: Entry, gi: number): boolean => {
      const gw = CLASS_WEIGHT[g.cls]
      const ew = CLASS_WEIGHT[e.cls]
      if (gw !== ew) return gw > ew
      const gEnd = gi === 0 || gi === g.way.osm.length - 1
      return gEnd ? g.way.id < e.way.id : true
    }
    const n = f.y.length
    const len = f.s[n - 1] - f.s[0]
    const adj: Array<{ at: number; shift: number }> = []
    for (const i of last > 0 ? [0, last] : [0]) {
      const id = osm[i]
      if (!id) continue
      const at = f.nodeAt[i]
      let best: { w: number; id: number; y: number } | null = null
      for (const r of this.nodeWays.get(id) ?? []) {
        const g = r.entry
        const gp = g.eased
        if (g === e || !gp || gp.straight || !wins(g, r.i)) continue
        const w = CLASS_WEIGHT[g.cls]
        if (!best || w > best.w || (w === best.w && g.way.id < best.id)) best = { w, id: g.way.id, y: gp.y[gp.nodeAt[r.i]] }
      }
      if (best) adj.push({ at, shift: best.y - pre.y[at] })
    }
    if (!adj.length || (f === pre && adj.every((a) => Math.abs(a.shift) <= DECK_MATCH_MIN_M))) return f
    const y = Float32Array.from(f.y)
    let moved = false
    for (const a of adj) {
      const sn = f.s[a.at]
      let flat = len
      for (let k = 0; k < n; k++) {
        const d = Math.abs(f.s[k] - sn)
        if (d >= DECK_FLAT_M && d < flat) flat = d
      }
      let reach = flat + MOUTH_BLEND_M
      if (adj.length > 1 && reach > len / 2) {
        reach = len / 2
        flat = Math.min(flat, reach * 0.45)
      }
      // Never carry an end correction through a different solved node.
      // Its other arms may already be visible in a neighbouring cell.
      const dir = a.at === 0 ? 1 : -1
      for (let i = a.at === 0 ? 1 : last - 1; i >= 0 && i <= last; i += dir) {
        const d = Math.abs(f.s[f.nodeAt[i]] - sn)
        if (d >= reach) break
        if (!osm[i] || !this.nodes.has(osm[i])) continue
        reach = d
        flat = Math.min(flat, reach * .45)
        break
      }
      for (let k = 0; k < n; k++) {
        const d = Math.abs(f.s[k] - sn)
        if (d >= reach) continue
        const w = d <= flat ? 1 : 0.5 + 0.5 * Math.cos((Math.PI * (d - flat)) / (reach - flat))
        const v = y[k] + (pre.y[k] + a.shift - y[k]) * w
        if (Math.abs(v - y[k]) > DECK_MATCH_MIN_M) moved = true
        y[k] = v
      }
    }
    return moved ? { ...f, y } : f
  }

  /** The ways that end on `g` take its new drawn height (matchDeck); one hop, no chains */
  private pushDecks(g: Entry): void {
    const gp = g.eased
    const gpre = g.pre
    if (!gp || !gpre || gp.straight) return
    const osm = g.way.osm
    for (let i = 0; i < osm.length; i++) {
      if (!osm[i]) continue
      const at = gp.nodeAt[i]
      const moved = Math.abs(gp.y[at] - gpre.y[at]) > DECK_MATCH_MIN_M
      for (const r of this.nodeWays.get(osm[i]) ?? []) {
        const e = r.entry
        if (e === g || !e.filt || (r.i !== 0 && r.i !== e.way.osm.length - 1)) continue
        // Only a deck that stands off its solved height moves the ways on it; one that moved them before and went back frees them
        if (!moved && e.eased === e.filt && Math.abs(e.filt.y[e.filt.nodeAt[r.i]] - gp.y[at]) <= DECK_MATCH_MIN_M) continue
        const ne = this.matchDeck(e)
        if (ne !== e.eased) {
          e.eased = ne
          this.version++
        }
      }
    }
  }

  /**
   * A post-filter over every profile (J8: bridges over water): given the samples' x and z and the profile
   * before it, return the profile to use (the same object when nothing changes). It must be a pure function
   * of its inputs and of the state `version()` reports; `refilterSteps` re-runs it where that state moved
   */
  setProfileFilter(filter: ((x: ArrayLike<number>, z: ArrayLike<number>, p: Profile) => Profile) | null, version: () => number = () => 0): void {
    this.filter = filter
    this.filterVersion = version
  }

  /** Re-run the filter on the given ways whose profile was made at an older filter version (yields about every SLICE_MS) */
  *refilterSteps(wayIds: Iterable<number>): Steps<number> {
    if (!this.filter) return 0
    const v = this.filterVersion()
    let n = 0
    let mark = performance.now()
    for (const id of wayIds) {
      const e = this.entries.get(id)
      if (!e || !e.pre || e.filterV === v) continue
      const grid = e.cuts ?? e.samples
      e.filt = this.filter(grid.x, grid.z, e.pre)
      e.eased = this.matchDeck(e)
      e.filterV = v
      this.version++
      this.pushDecks(e)
      n++
      if (performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
    }
    return n
  }

  private easedCount(e: Entry): number {
    let n = 0
    for (let i = 0; i < e.way.osm.length; i++) if (this.nodes.has(e.way.osm[i])) n++
    return n
  }

  private note(ms: number): void {
    this.costs.push(ms)
    if (this.costs.length > PROFILE_WINDOW) this.costs.shift()
  }

  /**
   * Profile the cell's ways and solve the junctions inside the cell's bounds. Yields about every SLICE_MS.
   * A way already profiled with full DEM costs nothing
   */
  *ensureProfilesSteps(cell: NetCell): Steps<void> {
    this.addWays(cell.graph.ways)
    if (this.frozen) return
    let mark = performance.now()
    const changed: Entry[] = []
    for (const w of cell.graph.ways) {
      const e = this.entries.get(w.id)
      if (!e) continue
      // Nearest-road searches can traverse a whole motorway or path.
      // Keep partial arrays private across yields and commit DEM data atomically.
      if (!e.base || e.gaps) {
        if (e.pair === undefined) {
          const pair = yield* this.pairFeet(e)
          if (e.pair === undefined) e.pair = pair
        }
        if (e.side === undefined) {
          const side = yield* this.sideFeet(e)
          if (e.side === undefined) e.side = side
        }
      }
      const t0 = performance.now()
      if (this.fill(e, cell.dem)) {
        changed.push(e)
        this.note(performance.now() - t0)
      }
      if (performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
    }
    for (const w of cell.graph.ways) {
      if (w.tu) {
        const tube = this.entries.get(w.id)
        if (tube) this.fitTunnel(tube, changed)
      }
    }
    // Junctions inside this cell: every incident way of such a node is in the slice, so the mean is whole
    const b = cell.bounds
    const touched = new Set<Entry>(changed)
    const fresh: number[][] = []
    for (const w of cell.graph.ways) {
      const e = this.entries.get(w.id)
      if (!e) continue
      for (let i = 0; i < w.osm.length; i++) {
        if ((i & 63) === 63 && performance.now() - mark > SLICE_MS) {
          yield
          mark = performance.now()
        }
        const id = w.osm[i]
        if (this.nodes.has(id)) continue
        const refs = this.nodeWays.get(id)
        if (!refs || refs.length < 2) continue
        const px = w.x[i]
        const pz = w.z[i]
        if (px < b.minX || px > b.maxX || pz < b.minZ || pz > b.maxZ) continue
        const knot = this.knotOf(id)
        if (knot.length > 1) {
          // A knot solves whole, once every incident way of every member is reliable there (or one member is solved already)
          const anySolved = knot.some((k) => this.nodes.has(k))
          if (anySolved ? !refs.every((r) => this.reliable(r.entry, r.i)) : !knot.every((k) => (this.nodeWays.get(k) ?? []).every((r) => this.reliable(r.entry, r.i)))) continue
          if (!anySolved && w.id < 0) fresh.push(knot)
          this.nodes.solveKnot(knot.map((k) => ({ nodeId: k, incident: this.incident(k) })))
          for (const k of knot) for (const r of this.nodeWays.get(k) ?? []) touched.add(r.entry)
          continue
        }
        if (!refs.every((r) => this.reliable(r.entry, r.i))) continue
        if (w.id < 0) fresh.push([id])
        this.nodes.solve(id, this.deckAt(id, this.incident(id)))
        for (const r of refs) touched.add(r.entry)
      }
      if (performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
    }
    if (fresh.length) {
      const links: { from: number; to: number; rise: number }[] = []
      const floors = new Map<number, number>()
      for (const e of touched) {
        const { way, cls, cum } = e
        if (way.id >= 0) continue
        if (way.br) this.bridgeSupports(e, floors)
        let last = -1
        for (let i = 0; i < way.osm.length; i++) {
          if (!way.osm[i] || !this.nodes.has(way.osm[i])) continue
          if (last >= 0) links.push({
            from: way.osm[last], to: way.osm[i],
            rise: 2 * approachRun((cum[i] - cum[last]) / 2) * (way.tu ? .1 : previewCap(cls)),
          })
          last = i
        }
      }
      this.nodes.limitRises(fresh, links, floors)
    }
    // Ease every touched way (a rebuilt base too) to the heights solved so far
    for (const e of touched) {
      const t0 = performance.now()
      if (this.easedCount(e) > 0) this.reease(e)
      else if (e.base) this.settle(e, e.base, false)
      this.note(performance.now() - t0)
      if (performance.now() - mark > SLICE_MS) {
        yield
        mark = performance.now()
      }
    }
  }

  // Vector tiles supply the layer of a flyover but no elevation. Lift
  // its supports before the grade solve so the approaches come with it.
  // Only actual interior crossings count, never a parallel side street.
  private bridgeSupports(e: Entry, floors: Map<number, number>): void {
    const { way: w, cum } = e
    const end = w.x.length - 1
    const length = cum[end]
    if (!w.br || (w.layer ?? 0) <= 0 || !e.base || length < 12) return
    const startY = this.nodes.get(w.osm[0]) ?? e.base.y[0]
    const endY = this.nodes.get(w.osm[end]) ?? e.base.y[e.base.y.length - 1]
    for (let i = 0; i < end; i++) {
      const x = w.x[i], z = w.z[i], dx = w.x[i + 1] - x, dz = w.z[i + 1] - z
      const x1 = Math.floor(Math.max(x, x + dx) / BUCKET_M)
      const z1 = Math.floor(Math.max(z, z + dz) / BUCKET_M)
      for (let bx = Math.floor(Math.min(x, x + dx) / BUCKET_M); bx <= x1; bx++) {
        for (let bz = Math.floor(Math.min(z, z + dz) / BUCKET_M); bz <= z1; bz++) {
          for (const { entry: other, seg } of this.buckets.get(bucketKey(bx, bz)) ?? []) {
            const v = other.way
            if (v.br || v.tu || (v.layer ?? 0) !== 0 || !other.base) continue
            const ax = v.x[seg] - x, az = v.z[seg] - z
            const ux = v.x[seg + 1] - v.x[seg], uz = v.z[seg + 1] - v.z[seg]
            const det = dx * uz - dz * ux
            if (Math.abs(det) < 1e-6) continue
            const a = (ax * uz - az * ux) / det, b = (ax * dz - az * dx) / det
            if (a < 0 || a > 1 || b < 0 || b > 1) continue
            const s = cum[i] + a * (cum[i + 1] - cum[i])
            if (s < 5 || s > length - 5) continue
            const ground = this.nodes.easeWay(other.base, v.osm, v.roundabout === true)
            const road = profileAt(ground, other.cum[seg] + b * (other.cum[seg + 1] - other.cum[seg]))
            // 1.2 m slab plus room for traffic. Bound the correction on
            // noisy DEMs and weight it towards the nearer abutment.
            const u = s / length
            const rise = Math.min(6, road + 5.6 - (startY * (1 - u) + endY * u))
            if (!(rise > 0)) continue
            const shift = rise / ((1 - u) ** 2 + u ** 2)
            for (const [id, y] of [[w.osm[0], startY + shift * (1 - u)], [w.osm[end], endY + shift * u]]) {
              floors.set(id, Math.max(floors.get(id) ?? -Infinity, y))
            }
          }
        }
      }
    }
  }

  /** The incident ways of a node with their own (base) heights there; a way not profiled yet is left out */
  private incident(id: number): IncidentWay[] {
    const out: IncidentWay[] = []
    for (const r of this.nodeWays.get(id) ?? []) {
      if (!r.entry.base) continue
      out.push({ wayId: r.entry.way.id, cls: r.entry.cls, yAtNode: r.entry.base.y[r.entry.samples.nodeAt[r.i]], end: r.i === 0 || r.i === r.entry.way.osm.length - 1, rb: r.entry.way.roundabout === true })
    }
    return out
  }

  /**
   * J13d sag: the incident ways of a node that two ways meet end to end, lifted to the chord of the road either side when the node
   * lies at the bottom of a gully (sagDeck). Any other node is returned as it is
   */
  private deckAt(id: number, incident: IncidentWay[]): IncidentWay[] {
    const refs = this.nodeWays.get(id)
    if (!refs || refs.length !== 2 || incident.length !== 2 || refs[0].entry === refs[1].entry) return incident
    const sh: Shoulder[] = []
    for (const r of refs) {
      const e = r.entry
      const last = e.way.osm.length - 1
      const at = e.base ? e.samples.nodeAt[r.i] : -1
      if (!e.base || (r.i !== 0 && r.i !== last) || e.base.straight || e.base.kind[at] !== 'ground' || e.way.roundabout) return incident
      const s = this.shoulder(e, r.i, SAG_REACH_M, 2)
      if (!s) return incident
      sh.push(s)
    }
    let sum = 0
    let wsum = 0
    for (const q of incident) {
      sum += CLASS_WEIGHT[q.cls] * q.yAtNode
      wsum += CLASS_WEIGHT[q.cls]
    }
    const deck = wsum > 0 ? sagDeck(sum / wsum, sh[0], sh[1]) : null
    if (deck === null) return incident
    return incident.map((q) => (q.yAtNode < deck ? { ...q, yAtNode: deck } : q))
  }

  /**
   * The road `reach` metres from the end `i` of `e`, away from the node: the base height there; a way shorter than that hands over
   * to the way that continues it (the far node has just the two) for what is left, else the far node's height (solved, else base)
   */
  private shoulder(e: Entry, i: number, reach: number, hops: number): Shoulder | null {
    const b = e.base
    if (!b || !this.reliable(e, i)) return null
    const osm = e.way.osm
    const last = osm.length - 1
    const dir = i === 0 ? 1 : -1
    const nodeS = e.samples.s[e.samples.nodeAt[i]]
    const avail = dir > 0 ? e.samples.s[e.samples.s.length - 1] - nodeS : nodeS
    if (avail >= reach) return { d: reach, y: profileAt(b, nodeS + dir * reach) }
    const j = dir > 0 ? last : 0
    const farId = osm[j]
    const farY = this.nodes.get(farId) ?? b.y[e.samples.nodeAt[j]]
    const far = this.nodeWays.get(farId)
    if (hops > 0 && far && far.length === 2) {
      const o = far.find((q) => q.entry !== e)
      if (o && o.entry.base && (o.i === 0 || o.i === o.entry.way.osm.length - 1) && !o.entry.base.straight) {
        const rest = this.shoulder(o.entry, o.i, reach - avail, hops - 1)
        if (rest) return { d: avail + rest.d, y: rest.y }
      }
    }
    return { d: Math.max(avail, 1e-3), y: farY }
  }

  /**
   * The knot of a junction node (J13b pass 3): it and the junction nodes it reaches over short way pieces that end at one of
   * their two nodes (KNOT_M), within KNOT_SPAN_M of it. A piece of a way between two junctions in its middle is not a knot edge
   * (a through road keeps its own grade between cross streets). Sorted node ids; [id] alone when there is none
   */
  private knotOf(id: number): number[] {
    const seen = new Set<number>([id])
    const queue = [id]
    const home = this.nodeWays.get(id)?.[0]
    const hx = home ? home.entry.way.x[home.i] : 0
    const hz = home ? home.entry.way.z[home.i] : 0
    const isJunction = (n: number) => (this.nodeWays.get(n)?.length ?? 0) >= 2
    while (queue.length) {
      const u = queue.pop()!
      for (const r of this.nodeWays.get(u) ?? []) {
        const w = r.entry.way
        const last = w.osm.length - 1
        for (const dir of [-1, 1]) {
          let j = r.i + dir
          while (j >= 0 && j <= last && !isJunction(w.osm[j])) j += dir
          if (j < 0 || j > last) continue
          // The piece must hold an end of the way: r.i or j is the first or last node
          if (!(r.i === 0 || r.i === last || j === 0 || j === last)) continue
          const length = Math.abs(r.entry.cum[j] - r.entry.cum[r.i])
          if (length >= KNOT_M) continue
          const b = r.entry.base
          if (b && length >= MOUTH_MIN_FLAT_M && CLASS_WEIGHT[r.entry.cls] >= CLASS_WEIGHT.residential) {
            const rise = Math.abs(b.y[r.entry.samples.nodeAt[j]] - b.y[r.entry.samples.nodeAt[r.i]])
            if (rise > KNOT_EDGE_RISE_M && rise <= KNOT_EDGE_MAX_GRADE * length) continue
          }
          const v = w.osm[j]
          if (seen.has(v)) continue
          if (Math.hypot(w.x[j] - hx, w.z[j] - hz) > KNOT_SPAN_M) continue
          seen.add(v)
          queue.push(v)
        }
      }
    }
    return [...seen].sort((a, b) => a - b)
  }

  /** ensureProfilesSteps to the end, in one go (tests, tools) */
  ensureProfiles(cell: NetCell): void {
    const g = this.ensureProfilesSteps(cell)
    while (!g.next().done);
  }

  /** One way's profile stages and node heights (dev tools: the harness HARNESS_WAYS) */
  debugWay(wayId: number): unknown {
    const e = this.entries.get(wayId)
    if (!e) return null
    const r = (a: ArrayLike<number> | null | undefined) => (a ? Array.from(a, (v) => +v.toFixed(2)) : null)
    return {
      id: wayId, cls: e.cls, k: e.way.k, rb: e.way.roundabout === true, br: e.way.br === 1, tu: e.way.tu === 1,
      pre: r(e.pre?.y), filtered: r(e.filt?.y), s: r(e.samples.s), raw: r(e.raw), base: r(e.base?.y), easedS: r(e.eased?.s), eased: r(e.eased?.y), kind: e.eased?.kind.join(','), straight: e.eased?.straight,
      nodes: Array.from(e.way.osm, (id, i) => ({ id, i, at: e.samples.nodeAt[i], h: id ? this.nodes.get(id) : undefined, ways: (this.nodeWays.get(id) ?? []).map((q) => q.entry.way.id) })).filter((q) => q.id),
    }
  }

  profileOf(wayId: number): Profile | null {
    return this.entries.get(wayId)?.eased ?? null
  }

  /** J14 (bake): what loadSolved takes back for a way: the DEM under its samples and its eased profile before the filter; null while not profiled */
  solvedOf(wayId: number): { raw: Float64Array; pre: Profile; given: NetWay } | null {
    const e = this.entries.get(wayId)
    return e && e.pre ? { raw: e.raw, pre: e.unrounded ?? e.pre, given: e.given } : null
  }

  /** The OSM node ids of a way, for J5 (nodes[i] has height nodes.get(id) once solved) */
  nodeIdsOf(wayId: number): ArrayLike<number> | null {
    return this.entries.get(wayId)?.way.osm ?? null
  }

  /** Keep bridge, water and deck corrections authoritative if a filter changed the way. */
  ridingProfileOf(wayId: number): Profile | undefined {
    const e = this.entries.get(wayId)
    return e && e.eased === e.pre ? e.ridden : undefined
  }

  /** Eased road height `t` metres along the way; NaN when the way is unknown or not profiled yet */
  heightAt(wayId: number, t: number): number {
    const p = this.entries.get(wayId)?.eased
    return p ? profileAt(p, t) : NaN
  }

  /**
   * P4: is the point `t` metres along the way inside a tunnel run that gets a drawn tube: tunnel samples that are not a dive (a dive
   * has no hillside to frame, it stays under the ground) in a run of at least `minM` metres. The rider rides these at the tube's height
   */
  tubeAt(wayId: number, t: number, minM = TUBE_MIN_M): boolean {
    const p = this.entries.get(wayId)?.eased
    if (!p || p.dive || p.kind.length < 2) return false
    const n = p.kind.length
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (p.s[mid] <= t) lo = mid
      else hi = mid
    }
    const i = Math.abs(p.s[lo] - t) <= Math.abs(p.s[hi] - t) ? lo : hi
    if (p.kind[i] !== 'tunnel') return false
    let a = i
    let b = i
    while (a > 0 && p.kind[a - 1] === 'tunnel') a--
    while (b < n - 1 && p.kind[b + 1] === 'tunnel') b++
    return p.s[b] - p.s[a] >= minM
  }

  /** The nearest road centre line within maxM (null when none) */
  nearest(x: number, z: number, maxM: number): Nearest | null {
    const r = Math.ceil(maxM / BUCKET_M)
    const cx = Math.floor(x / BUCKET_M)
    const cz = Math.floor(z / BUCKET_M)
    let bestEntry: Entry | undefined
    let bestT = 0
    let bestD2 = maxM * maxM
    for (let bx = cx - r; bx <= cx + r; bx++) {
      const gapX = Math.max(0, bx * BUCKET_M - x, x - (bx + 1) * BUCKET_M)
      if (gapX * gapX > bestD2) continue
      for (let bz = cz - r; bz <= cz + r; bz++) {
        // Segments are registered in every bucket their bounds touch.
        // Preserve the original scan order and inclusive equal-distance ties.
        const gapZ = Math.max(0, bz * BUCKET_M - z, z - (bz + 1) * BUCKET_M)
        if (gapX * gapX + gapZ * gapZ > bestD2) continue
        const list = this.buckets.get(bucketKey(bx, bz))
        if (!list) continue
        for (const { entry, seg } of list) {
          const w = entry.way
          const ax = w.x[seg]
          const az = w.z[seg]
          const dx = w.x[seg + 1] - ax
          const dz = w.z[seg + 1] - az
          const len2 = dx * dx + dz * dz
          const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0
          const ex = x - (ax + dx * u), ez = z - (az + dz * u)
          const d2 = ex * ex + ez * ez
          if (d2 <= bestD2) {
            bestD2 = d2
            bestEntry = entry
            bestT = entry.cum[seg] + Math.sqrt(len2) * u
          }
        }
      }
    }
    return bestEntry ? { wayId: bestEntry.way.id, t: bestT, d: Math.sqrt(bestD2) } : null
  }

  /** Every way within maxM of the point, its closest approach each, nearest first (J7 map-matching) */
  candidates(x: number, z: number, maxM: number): Candidate[] {
    return candidatesAt(this.buckets, x, z, maxM)
  }

  /** Ways are append-only and immutable after smoothing. Geometry, not
   * updates to the elevation filter, invalidates a match in flight. */
  get geometryVersion(): number {
    return this.entries.size
  }

  /** Only send the buckets touched by pending samples. Never clone the
   * session graph, DEM, height profiles or junction solver. */
  matchWindow(x: Float64Array, z: Float64Array, pending: Uint8Array, radius: number, previous: Float64Array): MatchWindow {
    const buckets: MatchWindow['buckets'] = new Map()
    const ways: MatchWindow['ways'] = new Map()
    const seen = new Set<number>()
    for (let i = 0; i < pending.length; i++) {
      if (!pending[i]) continue
      if (i && previous[i - 1]) {
        const w = this.wayOf(previous[i - 1])
        if (w) ways.set(w.id, w)
      }
      const x0 = Math.floor((x[i] - radius) / BUCKET_M)
      const z0 = Math.floor((z[i] - radius) / BUCKET_M)
      const x1 = Math.floor((x[i] + radius) / BUCKET_M)
      const z1 = Math.floor((z[i] + radius) / BUCKET_M)
      for (let bx = x0; bx <= x1; bx++) for (let bz = z0; bz <= z1; bz++) {
        const key = bucketKey(bx, bz)
        if (seen.has(key)) continue
        seen.add(key)
        const list = this.buckets.get(key)
        if (!list) continue
        buckets.set(key, list.map(({ entry: { way, cum }, seg }) => {
          ways.set(way.id, way)
          return { entry: { way, cum }, seg }
        }))
      }
    }
    return { buckets, ways }
  }

  /** The merged way (tags, nodes, geometry), or null when unknown */
  wayOf(wayId: number): NetWay | null {
    return this.entries.get(wayId)?.way ?? null
  }

  /** The profile class of a way, or null when unknown */
  classOf(wayId: number): ProfileClass | null {
    return this.entries.get(wayId)?.cls ?? null
  }

  /** The point `t` metres along a way as [x, z] (null when unknown) */
  pointAt(wayId: number, t: number): [number, number] | null {
    const e = this.entries.get(wayId)
    if (!e) return null
    const cum = e.cum
    const w = e.way
    const n = cum.length
    if (t <= 0) return [w.x[0], w.z[0]]
    if (t >= cum[n - 1]) return [w.x[n - 1], w.z[n - 1]]
    let lo = 0
    let hi = n - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (cum[mid] <= t) lo = mid
      else hi = mid
    }
    const span = cum[hi] - cum[lo]
    const u = span > 0 ? (t - cum[lo]) / span : 0
    return [w.x[lo] + (w.x[hi] - w.x[lo]) * u, w.z[lo] + (w.z[hi] - w.z[lo]) * u]
  }

  /** Length of a way, metres (0 when unknown) */
  lengthOf(wayId: number): number {
    const c = this.entries.get(wayId)?.cum
    return c && c.length ? c[c.length - 1] : 0
  }

  /** The nearest profiled road within maxM with its height and kind there (null: none, or not profiled yet) */
  roadAt(x: number, z: number, maxM: number): RoadHit | null {
    const n = this.nearest(x, z, maxM)
    if (!n) return null
    const e = this.entries.get(n.wayId)
    const p = e?.eased
    if (!e || !p || p.s.length === 0) return null
    let lo = 0
    let hi = p.s.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (p.s[mid] <= n.t) lo = mid
      else hi = mid
    }
    const i = n.t - p.s[lo] <= p.s[hi] - n.t ? lo : hi
    return { wayId: n.wayId, y: profileAt(p, n.t), kind: p.kind[i], cls: e.cls, d: n.d, t: n.t, dive: p.dive }
  }

  /** A terrain triangle spanning the verge between two close trails
   * must clear the downhill trail too. At a shallow fork the upper
   * centre can still be inside the lower lane. Ignore other levels. */
  trailBedAt(x: number, z: number, hit: RoadHit): number {
    const half = STRIP_HALF_M.path
    if (hit.cls !== 'path' || hit.kind !== 'ground') return hit.y
    let bed = hit.y
    for (const c of this.candidates(x, z, half + .35)) {
      if (c.wayId === hit.wayId || this.classOf(c.wayId) !== 'path') continue
      const p = this.profileOf(c.wayId)
      if (!p || p.dive || p.straight || !p.kind.every(k => k === 'ground')) continue
      const y = profileAt(p, c.t)
      if (hit.y - y < 1.5) bed = Math.min(bed, y)
    }
    return bed
  }

  // Shared by adjacent terrain cells and the rider. Re-solving a profile
  // automatically invalidates its cached width samples.
  private readonly widths = new WeakMap<Profile, RoadWidths | null>()

  private widthsOf(e: Entry, p: Profile): RoadWidths | undefined {
    const cached = this.widths.get(p)
    if (cached !== undefined) return cached ?? undefined
    const grid = e.cuts ?? e.samples
    const widths = switchbackWidths(grid.x, grid.z, p, i => this.nodes.has(e.way.osm[i]))
    this.widths.set(p, widths ?? null)
    return widths
  }

  halfWidthAt(wayId: number, t: number): number | undefined {
    const e = this.entries.get(wayId)
    if (!e?.eased) return
    const widths = this.widthsOf(e, e.eased)
    return widths ? widthAt(widths, t) : STRIP_HALF_M[e.cls]
  }

  /** The profiled ways whose bounding boxes touch `bounds` grown by growM (J5: terrain rows and strips) */
  linesNear(bounds: FieldBounds, growM: number, keep?: (cls: ProfileClass, e: { way: NetWay }) => boolean): NetLine[] {
    const x0 = Math.floor((bounds.minX - growM) / BUCKET_M)
    const x1 = Math.floor((bounds.maxX + growM) / BUCKET_M)
    const z0 = Math.floor((bounds.minZ - growM) / BUCKET_M)
    const z1 = Math.floor((bounds.maxZ + growM) / BUCKET_M)
    const seen = new Set<Entry>()
    for (let bx = x0; bx <= x1; bx++) for (let bz = z0; bz <= z1; bz++) for (const { entry } of this.buckets.get(bucketKey(bx, bz)) ?? []) seen.add(entry)
    const out: NetLine[] = []
    for (const e of seen) {
      const p = e.eased
      const grid = e.cuts ?? e.samples
      if (!p || p.s.length !== grid.x.length) continue
      if (keep && !keep(e.cls, e)) continue
      const raw = e.cuts?.raw ?? e.raw
      const bench = new Uint8Array(p.y.length)
      for (let i = 0; i < bench.length; i++) bench[i] = Math.abs(raw[i] - p.y[i]) >= 3 ? 1 : 0
      out.push({ wayId: e.way.id, cls: e.cls, x: e.way.x, z: e.way.z, sx: grid.x, sz: grid.z, bench, profile: p, widths: this.widthsOf(e, p), way: e.way })
    }
    out.sort((a, b) => a.wayId - b.wayId)
    return out
  }

  /** The ways a cell can see near its border (J13b seams): every profiled way with a sample within `bandM` of the edge of `bounds` */
  private bandEntries(bounds: FieldBounds, bandM: number): Entry[] {
    const x0 = Math.floor((bounds.minX - bandM) / BUCKET_M)
    const x1 = Math.floor((bounds.maxX + bandM) / BUCKET_M)
    const z0 = Math.floor((bounds.minZ - bandM) / BUCKET_M)
    const z1 = Math.floor((bounds.maxZ + bandM) / BUCKET_M)
    const seen = new Set<Entry>()
    for (let bx = x0; bx <= x1; bx++) for (let bz = z0; bz <= z1; bz++) for (const { entry } of this.buckets.get(bucketKey(bx, bz)) ?? []) seen.add(entry)
    return [...seen].filter((e) => e.eased && e.eased.s.length === (e.cuts ?? e.samples).x.length)
  }

  /**
   * What the border of a cell is made of (J13b seams): the profile of every way that reaches within `bandM` of the edge of
   * `bounds`, as the network holds it now. Pass it to `drift` later
   */
  borderSnapshot(bounds: FieldBounds, bandM: number): Map<number, Profile> {
    const m = new Map<number, Profile>()
    for (const e of this.bandEntries(bounds, bandM)) m.set(e.way.id, e.eased!)
    return m
  }

  /**
   * How far the roads along the edge of `bounds` moved since `snap` was taken (J13b seams): the largest |dy| of a sample within
   * `bandM` of the edge between the snapshot's profile and the way's profile now (a junction a neighbour solved later eases a way
   * the cell already drew; its border vertices and strip ends then disagree with the neighbour's). A way that reaches the band
   * now and was not in the snapshot counts as Infinity. 0 = unchanged. Inside the cell a stale profile is consistent with itself
   */
  drift(snap: ReadonlyMap<number, Profile>, bounds: FieldBounds, bandM: number): number {
    const inBand = (x: number, z: number) => {
      const out = x < bounds.minX - bandM || x > bounds.maxX + bandM || z < bounds.minZ - bandM || z > bounds.maxZ + bandM
      return !out && Math.min(Math.abs(x - bounds.minX), Math.abs(bounds.maxX - x), Math.abs(z - bounds.minZ), Math.abs(bounds.maxZ - z)) <= bandM
    }
    let worst = 0
    for (const e of this.bandEntries(bounds, bandM)) {
      const p = e.eased!
      const old = snap.get(e.way.id)
      if (old === p) continue
      const { x, z } = e.cuts ?? e.samples
      if (!old || old.y.length !== p.y.length) {
        for (let i = 0; i < x.length; i++) if (inBand(x[i], z[i])) return Infinity
        continue
      }
      for (let i = 0; i < p.y.length; i++) {
        if (!inBand(x[i], z[i])) continue
        const d = Math.abs(p.y[i] - old.y[i])
        if (d > worst) worst = d
      }
    }
    return worst
  }

  /** A junction solved by a neighbouring tile can change a strip that is
   * already drawn beside the rider. Only inspect changed profiles, using
   * distance along the way when refinement inserted extra samples. */
  movedNear(snap: ReadonlyMap<number, Profile>, bounds: FieldBounds, x: number, z: number, radius: number): boolean {
    const minX = Math.max(bounds.minX - 6, x - radius)
    const maxX = Math.min(bounds.maxX + 6, x + radius)
    const minZ = Math.max(bounds.minZ - 6, z - radius)
    const maxZ = Math.min(bounds.maxZ + 6, z + radius)
    if (maxX < minX || maxZ < minZ) return false
    for (const [id, before] of snap) {
      const e = this.entries.get(id)
      if (!e?.eased || e.eased === before) continue
      const grid = e.cuts ?? e.samples
      const now = e.eased
      for (let i = 0; i < now.s.length; i++) {
        if (grid.x[i] < minX || grid.x[i] > maxX || grid.z[i] < minZ || grid.z[i] > maxZ) continue
        if (Math.abs(now.y[i] - profileAt(before, now.s[i])) > .12) return true
      }
    }
    return false
  }

  /** The distance raster of the roads around `bounds` (distance to the road edge, negative on the road) */
  async distanceField(bounds: FieldBounds, cellM: number = FIELD_CELL_M): Promise<DistanceFieldData> {
    const g = FIELD_GROW_M
    const x0 = Math.floor((bounds.minX - g) / BUCKET_M)
    const x1 = Math.floor((bounds.maxX + g) / BUCKET_M)
    const z0 = Math.floor((bounds.minZ - g) / BUCKET_M)
    const z1 = Math.floor((bounds.maxZ + g) / BUCKET_M)
    const seen = new Set<Entry>()
    for (let bx = x0; bx <= x1; bx++) for (let bz = z0; bz <= z1; bz++) for (const { entry } of this.buckets.get(bucketKey(bx, bz)) ?? []) seen.add(entry)
    const lines: FieldLine[] = []
    for (const e of seen) lines.push({ x: e.way.x, z: e.way.z, half: HALF_WIDTH_M[e.cls] })
    const t0 = performance.now()
    const r = await this.runField({ bounds, cell: cellM, lines })
    this.fieldMs = r.ms
    this.fieldWallMs = performance.now() - t0
    this.fields++
    return r.field
  }

  stats(): NetworkStats {
    const c = [...this.costs].sort((a, b) => a - b)
    const r2 = (v: number) => +v.toFixed(2)
    return {
      waysKnown: this.entries.size,
      waysProfiled: this.profiled,
      nodesSolved: this.nodes.size(),
      profileMs: { p50: r2(percentile(c, 0.5)), p95: r2(percentile(c, 0.95)), max: r2(c.length ? c[c.length - 1] : 0), best: r2(bestOfThree(this.costs, p95Of)) },
      fieldMs: r2(this.fieldMs),
      fieldWallMs: r2(this.fieldWallMs),
      fields: this.fields,
    }
  }
}
