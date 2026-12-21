// The ground under painted side roads follows their profile (side-roads.ts: DEM, despiked,
// smoothed, eased to our road at a junction and levelled where roads meet, no stretch steeper
// than the road's cap). A painted road is drawn on the terrain, and the terrain is a coarse
// triangulation of the DEM (corridor.ts grid, 30-40 m): on a hillside or where the profile left
// the DEM (a capped climb, a junction with our road on its bench) the road drawn on it climbed
// whatever the facets did: 40-70% on the Alpe's and Annecy's side roads (founder, 2026-10-11:
// "side roads sometimes have crazy inclination"). Where that would happen, the terrain gets points
// on the road (its centre and a row either side, at the profile's height), and the ground within
// a bank beside it eases to the profile (a cut or a fill). A road lying in another's bank holds
// its own level there (the higher-ranked road's strip wins where two meet). Elsewhere (flat towns, gentle land
// where the profile is the DEM) nothing is added. Pure (no three.js).

import type { RouteIndex } from './route-index'
import type { SideRoad } from './side-roads'
import { pause, runSync, type Steps } from './steps'

/** The profile and the DEM disagree by more than this (m): the road needs its own ground */
export const ROAD_GROUND_TOL_M = 1.2
/** The DEM's slope across the road (over a grid cell) above which the facets cannot carry the road */
export const ROAD_GROUND_CROSS_SLOPE = 0.35
/** The DEM bends away from a straight line by more than this (m) over the terrain grid's spacing, along or across the road: facets that size miss the road's level */
export const ROAD_GROUND_BEND_M = 1.5
/** The DEM's grade along the road (over ±8 m), as a share of the road's cap, above which the facets cannot carry it */
export const ROAD_GROUND_ALONG_SHARE = 0.8
/** Rows either side of the centre at least this far out: the strip is about as wide as its points are apart, so the triangulation keeps to it */
const ROW_MIN_M = 4
/** No road points this close to our centre line: our corridor rows and the mouth pads hold the ground there */
export const ROAD_GROUND_ROUTE_CLEAR_M = 9
/** Asphalt edge rows sit this far past the asphalt (the paint's soft edge stays on the level) */
const EDGE_PAD_M = 0.4
/** The bank beside the road: its width grows with the height to make up, within these bounds */
const BANK_MIN_M = 3
const BANK_PER_M = 1.1
/** Side-road samples are about this far apart (route-track.ts TRACK_STEP_M) */
const STEP_M = 4

export interface RoadGround {
  /** Extra terrain points (local x, z) and their heights */
  points: Array<[number, number]>
  heights: number[]
  /** Final ground height at a point from its DEM height: eased to the nearest held road's profile within its bank */
  adjust(x: number, z: number, h: number): number
  /** How much a held road's profile owns the ground here (1 on its strip, 0 past its bank) */
  weight(x: number, z: number): number
  /** Road samples held (for the review report) */
  held: number
}

interface Seg {
  ax: number
  az: number
  ay: number
  bx: number
  bz: number
  by: number
  /** The road's strip from the centre line (asphalt, edge pad, at least ROW_MIN_M): level across */
  inner: number
  /** Where the bank meets the DEM again, from the centre line */
  outer: number
  /** The road's rank (roads.ts): the higher one's strip wins where two meet */
  rank: number
  /** Which road (index among the drawn ones) */
  road: number
}

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

export interface RoadGroundInput {
  roads: readonly SideRoad[]
  index: RouteIndex
  demAt: (x: number, z: number) => number | null
  /** Points are kept only here (a chunk's region); the bank applies everywhere */
  keep?: (x: number, z: number) => boolean
  /** Emit points every `stride` samples (4 m each) */
  stride?: number
  /** The terrain grid's spacing at a point (corridor.ts: 40 m near our road, 90 m far, by density) */
  gridStep?: (x: number, z: number) => number
}

export function roadGround(input: RoadGroundInput): RoadGround {
  return runSync(roadGroundSteps(input))
}

export function* roadGroundSteps({ roads, index, demAt, keep, stride = 2, gridStep = () => 40 }: RoadGroundInput): Steps<RoadGround> {
  const points: Array<[number, number]> = []
  const heights: number[] = []
  const live = roads.filter((r) => !r.bridge && r.track.n >= 2)
  const dems: Float64Array[] = []
  const needs: Uint8Array[] = []
  // 1. Where each road needs its own ground (its profile off the DEM, steep along or across)
  let ri = 0
  for (const r of live) {
    if (pause(++ri, 8)) yield
    const t = r.track
    const n = t.n
    const dem = new Float64Array(n)
    const need = new Uint8Array(n)
    for (let k = 0; k < n; k++) {
      const d = demAt(t.x[k], t.z[k])
      dem[k] = d ?? NaN
    }
    for (let k = 0; k < n; k++) {
      const d = dem[k]
      if (Number.isNaN(d) || r.covered?.[k]) continue
      if (Math.abs(t.y[k] - d) > ROAD_GROUND_TOL_M) {
        need[k] = 1
        continue
      }
      // Along the road: steep ground (over ±8 m) where the facets' grade is anyone's guess
      const ka = Math.max(0, k - 2)
      const kb = Math.min(n - 1, k + 2)
      if (!Number.isNaN(dem[ka]) && !Number.isNaN(dem[kb]) && t.s[kb] > t.s[ka] && Math.abs(dem[kb] - dem[ka]) / (t.s[kb] - t.s[ka]) > r.spec.gradeCap * ROAD_GROUND_ALONG_SHARE) {
        need[k] = 1
        continue
      }
      // The ground bends within one grid cell (a ridge, a gully, a dip the road crosses): the
      // facets cut across it and the road drawn on them climbs over or dives into it. Along the
      // road from its own samples; across it, two more DEM reads, which also give the slope
      // across (a steep hillside's facets lean through the road)
      const h = gridStep(t.x[k], t.z[k]) / 2
      const ja = Math.max(0, k - Math.round(h / STEP_M))
      const jb = Math.min(n - 1, k + Math.round(h / STEP_M))
      if (!Number.isNaN(dem[ja]) && !Number.isNaN(dem[jb]) && Math.abs((dem[ja] + dem[jb]) / 2 - d) > ROAD_GROUND_BEND_M) {
        need[k] = 1
        continue
      }
      const [ux, uz] = dirAt(t, k)
      const l = demAt(t.x[k] - uz * h, t.z[k] + ux * h)
      const rr = demAt(t.x[k] + uz * h, t.z[k] - ux * h)
      if (l !== null && rr !== null && (Math.abs(l - rr) / (2 * h) > ROAD_GROUND_CROSS_SLOPE || Math.abs((l + rr) / 2 - d) > ROAD_GROUND_BEND_M)) need[k] = 1
    }
    for (let k = 0; k < n; k++) if (Number.isNaN(dem[k])) dem[k] = t.y[k]
    dems.push(dem)
    needs.push(need)
  }
  const ons = live.map((r, i) => grow(needs[i], r.covered))
  const bank = (r: SideRoad, dem: Float64Array, k: number) => r.spec.half + EDGE_PAD_M + Math.min(r.spec.flatOut + 6, Math.max(BANK_MIN_M, Math.abs(r.track.y[k] - dem[k]) * BANK_PER_M + BANK_MIN_M))
  const segsOf = (filter: (i: number, k: number) => boolean): Seg[] => {
    const out: Seg[] = []
    live.forEach((r, i) => {
      const t = r.track
      const inner = Math.max(ROW_MIN_M, r.spec.half + EDGE_PAD_M)
      for (let k = 0; k + 1 < t.n; k++) {
        if (!filter(i, k) || !filter(i, k + 1)) continue
        const outer = Math.max(bank(r, dems[i], k), bank(r, dems[i], k + 1)) + Math.max(0, ROW_MIN_M - r.spec.half - EDGE_PAD_M)
        out.push({ ax: t.x[k], az: t.z[k], ay: t.y[k], bx: t.x[k + 1], bz: t.z[k + 1], by: t.y[k + 1], inner, outer, rank: r.spec.rank, road: i })
      }
    })
    return out
  }
  // 2. A road lying in another held road's bank (a lane under an overpass's ramp, a street beside
  // a capped climb) is held too, at its own profile: the bank must not lift or sink it
  const first = new SegIndex(segsOf((i, k) => ons[i][k] === 1))
  yield
  for (let i = 0; i < live.length; i++) {
    if (pause(i + 1, 8)) yield
    const r = live[i]
    const t = r.track
    for (let k = 0; k < t.n; k++) {
      if (ons[i][k] || r.covered?.[k]) continue
      if (first.inBank(t.x[k], t.z[k], i)) needs[i][k] = 1
    }
    ons[i] = grow(needs[i], r.covered)
  }
  yield
  // 3. Points on the held stretches, and the final index for the banks
  let held = 0
  for (let i = 0; i < live.length; i++) {
    if (pause(i + 1, 12)) yield
    const r = live[i]
    const t = r.track
    const on = ons[i]
    for (let k = 0; k < t.n; k++) {
      if (!on[k]) continue
      held++
      // Points every `stride` samples and at each held run's ends; none beside our road
      if (k % stride !== 0 && on[k - 1] && on[k + 1]) continue
      if (index.distanceToLine(t.x[k], t.z[k], ROAD_GROUND_ROUTE_CLEAR_M).i >= 0) continue
      const emit = (x: number, z: number) => {
        if (keep && !keep(x, z)) return
        points.push([x, z])
        heights.push(t.y[k])
      }
      const [ux, uz] = dirAt(t, k)
      const o = Math.max(ROW_MIN_M, r.spec.half + EDGE_PAD_M)
      emit(t.x[k], t.z[k])
      emit(t.x[k] - uz * o, t.z[k] + ux * o)
      emit(t.x[k] + uz * o, t.z[k] - ux * o)
    }
  }
  const segs = new SegIndex(segsOf((i, k) => ons[i][k] === 1))
  yield
  // The terrain asks adjust then weight for the same vertex: one lookup for both
  let lx = NaN
  let lz = NaN
  let last = { t: 1, y: 0 }
  const at = (x: number, z: number) => {
    if (x !== lx || z !== lz) {
      lx = x
      lz = z
      last = segs.nearest(x, z)
    }
    return last
  }
  const adjust = (x: number, z: number, h: number): number => {
    const n = at(x, z)
    return n.t >= 1 ? h : n.y + (h - n.y) * smoothstep(n.t)
  }
  const weight = (x: number, z: number): number => {
    const n = at(x, z)
    return n.t >= 1 ? 0 : 1 - smoothstep(n.t)
  }
  return { points, heights, adjust, weight, held }
}

/** Unit direction of travel at sample k */
function dirAt(t: SideRoad['track'], k: number): [number, number] {
  const a = Math.max(0, k - 1)
  const b = Math.min(t.n - 1, k + 1)
  const dx = t.x[b] - t.x[a]
  const dz = t.z[b] - t.z[a]
  const len = Math.hypot(dx, dz) || 1
  return [dx / len, dz / len]
}

/** Held samples grown by two each way (no facet from a held point to a free one on the road), never onto covered ones */
function grow(need: Uint8Array, covered?: Uint8Array): Uint8Array {
  const n = need.length
  const on = new Uint8Array(n)
  for (let k = 0; k < n; k++) {
    if (!need[k]) continue
    for (let q = Math.max(0, k - 2); q <= Math.min(n - 1, k + 2); q++) if (!covered?.[q]) on[q] = 1
  }
  return on
}

/** Held road segments in a hash: which profile owns the ground at a point */
class SegIndex {
  private readonly cells = new Map<number, number[]>()
  private readonly segs: Seg[]
  private static readonly CELL = 24
  constructor(segs: Seg[]) {
    this.segs = segs
    const C = SegIndex.CELL
    segs.forEach((g, i) => {
      const x0 = Math.floor((Math.min(g.ax, g.bx) - g.outer) / C)
      const x1 = Math.floor((Math.max(g.ax, g.bx) + g.outer) / C)
      const z0 = Math.floor((Math.min(g.az, g.bz) - g.outer) / C)
      const z1 = Math.floor((Math.max(g.az, g.bz) + g.outer) / C)
      for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
        const k = SegIndex.key(cx, cz)
        let a = this.cells.get(k)
        if (!a) this.cells.set(k, (a = []))
        a.push(i)
      }
    })
  }

  private static key(cx: number, cz: number): number {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  private list(x: number, z: number): number[] | undefined {
    return this.segs.length ? this.cells.get(SegIndex.key(Math.floor(x / SegIndex.CELL), Math.floor(z / SegIndex.CELL))) : undefined
  }

  /** The point lies in the bank of a held segment of another road than `road` */
  inBank(x: number, z: number, road: number): boolean {
    for (const i of this.list(x, z) ?? []) {
      const g = this.segs[i]
      if (g.road !== road && segDist(g, x, z).d < g.outer) return true
    }
    return false
  }

  /**
   * The profile owning the ground here: on a road's strip that road (the higher-ranked one where
   * two strips meet: a lane passing under a ramp keeps its own level), else the bank reaching
   * furthest over the point. t: 0 on a strip, 1 past every bank
   */
  nearest(x: number, z: number): { t: number; y: number } {
    let bestT = 1
    let bestY = 0
    let stripRank = -1
    for (const i of this.list(x, z) ?? []) {
      const g = this.segs[i]
      const { d, u } = segDist(g, x, z)
      if (d >= g.outer) continue
      const y = g.ay + (g.by - g.ay) * u
      if (d <= g.inner) {
        if (g.rank > stripRank) {
          stripRank = g.rank
          bestT = 0
          bestY = y
        }
        continue
      }
      if (stripRank >= 0) continue
      const tt = (d - g.inner) / Math.max(0.5, g.outer - g.inner)
      if (tt < bestT) {
        bestT = tt
        bestY = y
      }
    }
    return { t: bestT, y: bestY }
  }
}

function segDist(g: Seg, x: number, z: number): { d: number; u: number } {
  const vx = g.bx - g.ax
  const vz = g.bz - g.az
  const len2 = vx * vx + vz * vz
  const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * vx + (z - g.az) * vz) / len2)) : 0
  return { d: Math.hypot(g.ax + vx * u - x, g.az + vz * u - z), u }
}
