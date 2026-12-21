// Side roads as real roads: each drawn piece becomes a track with a height profile (the DEM
// along it, smoothed like ours; motorways smoother, so they ride on embankments and in
// cuttings), eased to our road's height at a junction and to the bigger road's height
// where it tees into another side road. These tracks feed the one terrain triangulation
// (corridor.ts) and the one road builder.

import type { DistanceField, RouteIndex } from './route-index'
import { tangentAt, trackFromLocal, type Track } from './route-track'
import { blendToJunction, roadPieces, roadSpec, JUNCTION_CUT_M, SEPARATED_CUT_M, type RoadLine, type RoadSpec } from './roads'
import { stretchAt, type Stretch } from './structures'
import { ROUTE_HALF_M, ROUTE_SHOULDER_M } from './buildings'
import { pause, runSync, type Steps } from './steps'
import { clampProfileGrade } from './road-grade'
import { MOUTH_LEVEL_M } from './junction-ground'
import { benchHeight, FLAT_MAX_M } from './corridor'

export interface SideRoad {
  id: number
  cls: string
  spec: RoadSpec
  track: Track
  bridge: boolean
  startJ: boolean
  endJ: boolean
  /** Samples whose height is fixed by our road (its junction, or right beside it): the grade clamp keeps them */
  held?: Uint8Array
  /** Samples on the asphalt of a road settled before this one (teeBlend): that road's ground wins there */
  covered?: Uint8Array
}

/** Where a side road joins ours: our shoulder and skirt break there */
export interface Junction {
  /** Metres along our route */
  s: number
  /** 1 = right of travel, -1 = left */
  side: 1 | -1
  /** Half of the side road's asphalt where it meets ours, measured along our road */
  halfAlong: number
  /** The side road's class */
  cls: string
}

type Pt = [number, number]

/** All side-road samples in one hash: nearest road surface, edge distances */
export class RoadSet {
  readonly roads: SideRoad[]
  private readonly cells = new Map<number, Array<[number, number]>>()
  private readonly cell: number

  constructor(roads: SideRoad[], cell = 20) {
    this.roads = roads
    this.cell = cell
    roads.forEach((r, ri) => {
      for (let i = 0; i < r.track.n; i++) {
        const k = this.key(Math.floor(r.track.x[i] / cell), Math.floor(r.track.z[i] / cell))
        let a = this.cells.get(k)
        if (!a) this.cells.set(k, (a = []))
        a.push([ri, i])
      }
    })
  }

  private key(cx: number, cz: number) {
    return (cx + 32768) * 65536 + (cz + 32768)
  }

  /**
   * The sample whose road edge is nearest (distance to centre minus half-width), within
   * maxR of the centre. `skip(road, i)` leaves samples out (the asking point's own row)
   */
  nearestEdge(x: number, z: number, maxR: number, skip?: (road: number, i: number) => boolean): { road: number; i: number; d: number; edge: number } | null {
    const r = Math.ceil(maxR / this.cell)
    const cx = Math.floor(x / this.cell)
    const cz = Math.floor(z / this.cell)
    let best: { road: number; i: number; d: number; edge: number } | null = null
    for (let a = -r; a <= r; a++) {
      for (let b = -r; b <= r; b++) {
        const arr = this.cells.get(this.key(cx + a, cz + b))
        if (!arr) continue
        for (const [ri, i] of arr) {
          if (skip && skip(ri, i)) continue
          const t = this.roads[ri].track
          const d = Math.hypot(t.x[i] - x, t.z[i] - z)
          if (d > maxR) continue
          const edge = d - this.roads[ri].spec.half
          if (!best || edge < best.edge) best = { road: ri, i, d, edge }
        }
      }
    }
    return best
  }
}

/** Offset a polyline sideways by `o` metres (left positive, in x-z with z south) */
function offsetLine(pts: Pt[], o: number): Pt[] {
  return pts.map((p, k) => {
    const a = pts[Math.max(0, k - 1)]
    const b = pts[Math.min(pts.length - 1, k + 1)]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
    return [p[0] + ((b[1] - a[1]) / len) * o, p[1] - ((b[0] - a[0]) / len) * o]
  })
}

export interface SideRoadInput {
  lines: RoadLine[]
  route: Track
  index: RouteIndex
  field: DistanceField
  /** DEM height (local y) or null off the tiles */
  demAt: (x: number, z: number) => number | null
  reach: { major: number; minor: number; path: number }
  /** Our route's bridges and tunnels: roads crossing there pass under or over, never join */
  stretches?: Stretch[]
}

/**
 * Side roads in reach as tracks, with junction blends, plus our junction list. Pure
 */
export function buildSideRoads(input: SideRoadInput): { roads: SideRoad[]; junctions: Junction[] } {
  return runSync(buildSideRoadsSteps(input))
}

/** buildSideRoads in steps (a yield every few road lines), for the streaming world */
export function* buildSideRoadsSteps({ lines, route, index, field, demAt, reach, stretches = [] }: SideRoadInput): Steps<{ roads: SideRoad[]; junctions: Junction[] }> {
  const roads: SideRoad[] = []
  const junctions: Junction[] = []
  const routeY = (x: number, z: number) => {
    const n = index.nearest(x, z, 2000)
    return n.i >= 0 ? route.y[n.i] : route.y[0]
  }
  const heightAt = (x: number, z: number) => demAt(x, z) ?? routeY(x, z)
  let li = 0
  for (const line of lines) {
    if (pause(++li, 3)) yield
    const spec = roadSpec(line.cls, line.surface, line.oneway, line.subclass)
    if (!spec) continue
    const maxReach = reach[spec.reach]
    if (!(maxReach > 0)) continue
    if (!line.points.some(([x, z]) => field.at(x, z) < maxReach)) continue
    // A bridge crosses over our road, and a road crossing under our bridge passes beneath it:
    // neither is cut or joined
    const underOurBridge = stretches.length > 0 && line.points.some(([x, z]) => {
      const n = index.distanceToLine(x, z, 8)
      return n.i >= 0 && stretchAt(stretches, route.s[n.i], 'bridge', 4) !== null
    })
    const passes = line.bridge || underOurBridge
    const cut = passes ? 0.001 : spec.separated ? SEPARATED_CUT_M : JUNCTION_CUT_M
    // Bridges cross over: only a road at grade can sit on our road
    const close = passes ? cut : ROUTE_HALF_M + ROUTE_SHOULDER_M + spec.half
    for (const piece of roadPieces(line.points, route, index, 8, cut, close)) {
      const startJ = piece.startJ && !spec.separated && !passes
      const endJ = piece.endJ && !spec.separated && !passes
      const pts = piece.pts.slice()
      // Junction ends reach a little under our road, so an oblique join leaves no wedge of grass
      const extend = (end: 'start' | 'end') => {
        const p = end === 'start' ? pts[0] : pts[pts.length - 1]
        const q = end === 'start' ? pts[1] : pts[pts.length - 2]
        const dx = p[0] - q[0]
        const dz = p[1] - q[1]
        const len = Math.hypot(dx, dz) || 1
        const n = index.nearest(p[0], p[1], 20)
        const [tx, tz] = tangentAt(route, route.s[Math.max(0, n.i)])
        const cos = Math.abs((dx * tx + dz * tz) / len)
        const sin = Math.sqrt(Math.max(0, 1 - cos * cos))
        const ext = Math.min(8, 1 + (spec.half * cos) / Math.max(0.3, sin))
        const e: Pt = [p[0] + (dx / len) * ext, p[1] + (dz / len) * ext]
        if (end === 'start') pts.unshift(e)
        else pts.push(e)
        // Our shoulder breaks over the side road's footprint along our road
        const [rx, rz] = [-tz, tx]
        const side = (p[0] - route.x[Math.max(0, n.i)]) * rx + (p[1] - route.z[Math.max(0, n.i)]) * rz >= 0 ? 1 : -1
        junctions.push({ s: route.s[Math.max(0, n.i)], side, halfAlong: Math.min(25, (spec.half + 1.2) / Math.max(0.3, sin)), cls: line.cls })
      }
      if (startJ && pts.length >= 2) extend('start')
      if (endJ && pts.length >= 2) extend('end')
      const lanes = spec.carriageways === 2 ? [offsetLine(pts, spec.half + spec.median), offsetLine(pts, -(spec.half + spec.median))] : [pts]
      for (const lane of lanes) {
        const track = trackFromLocal(lane, heightAt, { smoothM: spec.smoothM, cornerM: 6, despikeM: SIDE_DESPIKE_M })
        if (!track) continue
        if (line.bridge) {
          // A deck straight between its ends' heights (the ground at its abutments, not the
          // profile smoothed over the valley it spans, which sank the ends and the roads onto
          // them: Tibidabo, 2026-10-11), lifted to clear our road where it crosses it
          const y0 = heightAt(track.x[0], track.z[0])
          const y1 = heightAt(track.x[track.n - 1], track.z[track.n - 1])
          for (let k = 0; k < track.n; k++) track.y[k] = y0 + ((y1 - y0) * k) / (track.n - 1)
          liftOverRoute(track, route, index)
        }
        if (startJ) {
          const jy = routeY(track.x[0], track.z[0]) - 0.03
          for (let k = 0; k < track.n; k++) track.y[k] = blendToJunction(track.y[k], jy, track.s[k])
        }
        if (endJ) {
          const jy = routeY(track.x[track.n - 1], track.z[track.n - 1]) - 0.03
          for (let k = 0; k < track.n; k++) track.y[k] = blendToJunction(track.y[k], jy, track.total - track.s[k])
        }
        if (!passes) easeNearRoute(track, route, index)
        let held: Uint8Array | undefined
        if (!line.bridge) {
          // No stretch steeper than the road's cap; our road's height at a junction and beside it holds
          held = new Uint8Array(track.n)
          for (let k = 0; k < track.n; k++) {
            if ((startJ && track.s[k] <= 4) || (endJ && track.total - track.s[k] <= 4)) held[k] = 1
            else if (!passes && index.distanceToLine(track.x[k], track.z[k], MOUTH_LEVEL_M).i >= 0) held[k] = 1
          }
          clampTrack(track, spec.gradeCap, held)
        }
        roads.push({ id: roads.length, cls: line.cls, spec, track, bridge: line.bridge, startJ, endJ, held })
      }
    }
  }
  yield* teeBlendSteps(roads)
  return { roads, junctions }
}

/** A side road's DEM profile loses spikes over this running-median window first (± metres) */
export const SIDE_DESPIKE_M = 60

/** Clamp a side road's profile to `cap`, keeping the samples flagged in `held` (and the `extra` ones) where they are */
export function clampTrack(track: Track, cap: number, held?: Uint8Array, extra?: ReadonlyMap<number, number>): void {
  const pin = new Map<number, number>()
  if (held) for (let k = 0; k < track.n; k++) if (held[k]) pin.set(k, track.y[k])
  if (extra) for (const [k, v] of extra) pin.set(k, v)
  const out = clampProfileGrade(track.s, Array.from(track.y), { cap, pin })
  for (let k = 0; k < track.n; k++) track.y[k] = out[k]
}

/** Side roads this close to our road take our road's height (its asphalt, shoulder and a little more) */
export const NEAR_ROUTE_LEVEL_M = 4.5
/** Past this far from our centre line our corridor's ground is the DEM again (corridor.ts FLAT_MAX_M, and a margin) */
export const NEAR_ROUTE_BLEND_M = FLAT_MAX_M + 4

/**
 * A side road close beside ours lies on the ground our corridor makes there (corridor.ts
 * benchHeight: level with our road out to its verge, then the soft bank or the cut/fill bench
 * back to the DEM), so it neither floats nor sinks where the DEM and our route's heights
 * disagree, and keeps its real height above or below our road where the ground does
 * (founder, 2026-10-12: side roads sometimes at the wrong level). The old blend pulled every
 * road within 30 m two thirds of the way to our road's height whatever the DEM said: a road
 * on the terrace 15 m off and 5 m up was drawn 3 m low, its held ground a trench in the bank
 */
export function easeNearRoute(track: Track, route: Track, index: RouteIndex): void {
  for (let k = 0; k < track.n; k++) {
    const n = index.distanceToLine(track.x[k], track.z[k], NEAR_ROUTE_BLEND_M)
    if (n.i < 0) continue
    const ry = route.y[n.i]
    track.y[k] = n.d <= NEAR_ROUTE_LEVEL_M ? ry - 0.03 : benchHeight(track.y[k], ry, n.d, 0.03)
  }
}

/** Headroom of a bridge deck over our road, metres */
export const OVERPASS_CLEARANCE_M = 5.5

/** Lift a bridge deck where it passes over our road, easing back to its ends */
export function liftOverRoute(track: Track, route: Track, index: RouteIndex): void {
  let need = 0
  let at = -1
  for (let k = 0; k < track.n; k++) {
    const n = index.distanceToLine(track.x[k], track.z[k], 6)
    if (n.i < 0) continue
    const extra = route.y[n.i] + OVERPASS_CLEARANCE_M - track.y[k]
    if (extra > need) {
      need = extra
      at = k
    }
  }
  if (at < 0 || need <= 0) return
  const sAt = track.s[at]
  for (let k = 0; k < track.n; k++) {
    const toEnd = sAt <= track.s[k] ? track.total - sAt : sAt
    const w = Math.max(0, 1 - Math.abs(track.s[k] - sAt) / Math.max(1, toEnd))
    track.y[k] += need * Math.sin((w * Math.PI) / 2)
  }
}

/**
 * Side roads that meet or cross at grade are levelled: wherever a road's centre comes onto
 * another road's asphalt (a tee, a crossing, a roundabout spoke, the same way's piece from the
 * next tile), its height eases to that road's height over 30 m either side, then the road's grade
 * cap holds again with those meeting points fixed. Roads are settled in rank order (then by place),
 * each adapting only to roads already settled, so a lane meets a main road at the main road's
 * level and never the reverse. Bridges never adapt; a road adapts to a bridge only at its deck's
 * ends (never to a deck it passes under). The samples lying on a settled road are marked
 * `covered`: that road's ground is the one drawn there
 */
export function teeBlend(roads: SideRoad[]): void {
  runSync(teeBlendSteps(roads))
}

function* teeBlendSteps(roads: SideRoad[]): Steps<void> {
  // Rank first, then by place (not by id: a chunk's ids depend on its tile list, and two chunks
  // meeting must settle the same roads the same way, or the ground under them differs at the join)
  const placeKey = (r: SideRoad) => {
    const t = r.track
    const q = (v: number) => Math.round(v * 4)
    return [q(t.x[0]), q(t.z[0]), q(t.x[t.n - 1]), q(t.z[t.n - 1]), t.n]
  }
  const keys = new Map(roads.map((r) => [r.id, placeKey(r)]))
  const byPlace = (a: SideRoad, b: SideRoad) => {
    const ka = keys.get(a.id)!
    const kb = keys.get(b.id)!
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i]
    return a.id - b.id
  }
  const order = [...roads].sort((a, b) => b.spec.rank - a.spec.rank || byPlace(a, b))
  // Bridges never adapt: settled from the start, so a road onto a deck meets its end whatever the ranks
  const settled = new Set<number>(roads.filter((r) => r.bridge).map((r) => r.id))
  const set = new RoadSet(roads)
  const maxHalf = roads.reduce((m, r) => Math.max(m, r.spec.half), 0)
  let ri = 0
  for (const r of order) {
    if (pause(++ri, 12)) yield
    if (r.bridge) {
      settled.add(r.id)
      continue
    }
    const t = r.track
    const covered = new Uint8Array(t.n)
    // Each sample on a settled road's asphalt (centre within its half-width, plus a share of our
    // own: a tile's copy of the same way runs a metre or two off), and that road's height there
    const hitY = new Float64Array(t.n).fill(NaN)
    const hitEdge = new Float64Array(t.n)
    const reach = Math.max(0.3, r.spec.half * 0.8)
    for (let q = 0; q < t.n; q++) {
      const hit = set.nearestEdge(t.x[q], t.z[q], maxHalf + 1, (ri, i) => !settled.has(ri) || (roads[ri].bridge && i > 1 && i < roads[ri].track.n - 2))
      if (!hit || hit.edge > (roads[hit.road].bridge ? 0.3 : reach)) continue
      if (!roads[hit.road].bridge) covered[q] = 1
      hitY[q] = roads[hit.road].track.y[hit.i] - 0.02
      hitEdge[q] = hit.edge
    }
    // Anchors: a short run of touching samples (a tee, a crossing) gives one, at its deepest
    // point; a long one (the same way twice, a shared stretch) one at each end, and the road
    // takes the other's heights all along it
    const anchors: Array<{ s: number; y: number }> = []
    const extra = new Map<number, number>()
    for (let q = 0; q < t.n; q++) {
      if (Number.isNaN(hitY[q])) continue
      let e = q
      while (e + 1 < t.n && !Number.isNaN(hitY[e + 1])) e++
      if (t.s[e] - t.s[q] < 8) {
        let deep = q
        for (let k = q; k <= e; k++) if (hitEdge[k] < hitEdge[deep]) deep = k
        anchors.push({ s: t.s[deep], y: hitY[deep] })
      } else {
        anchors.push({ s: t.s[q], y: hitY[q] }, { s: t.s[e], y: hitY[e] })
        for (let k = q; k <= e; k++) {
          t.y[k] = hitY[k]
          extra.set(k, hitY[k])
        }
      }
      q = e
    }
    if (anchors.length) {
      for (let q = 0; q < t.n; q++) {
        if (extra.has(q)) continue
        let best: { s: number; y: number } | null = null
        for (const a of anchors) if (!best || Math.abs(a.s - t.s[q]) < Math.abs(best.s - t.s[q])) best = a
        if (!best) continue
        const along = Math.abs(best.s - t.s[q])
        // Side roads meeting: level only at the meeting point itself (a 4 m landing at every
        // crossing made stairs of a steep village street crossed by lanes: Huez, 2026-10-11)
        if (along < 30) t.y[q] = blendToJunction(t.y[q], best.y, along, 30, 1)
        if (along < 1) extra.set(q, t.y[q])
      }
      clampTrack(t, r.spec.gradeCap, r.held, extra)
    }
    r.covered = covered
    settled.add(r.id)
  }
}

/** How far a road carries on past our route's start and finish when the map has none there */
export const RUN_OUT_M = 500
/** The run-out keeps its grade under this (founder, 2026-10-08: on a mountain end it climbed the DEM straight up) */
export const RUN_OUT_MAX_GRADE = 0.08
/** It is laid out in steps this long, turning at most RUN_OUT_TURN radians per step */
export const RUN_OUT_STEP_M = 20
const RUN_OUT_TURN = 1.0
const TURNS = [0, 0.15, -0.15, 0.3, -0.3, 0.45, -0.45, 0.6, -0.6, 0.8, -0.8, RUN_OUT_TURN, -RUN_OUT_TURN]
/** With no way on under the grade, it ends in a gravel lay-by this long */
export const LAY_BY_M = 30

/**
 * The road carries on past our route's ends (founder, 2026-10-07: "the finish is weird as there
 * is no more road after"). For each end with no car road continuing on the map, a stretch of
 * road from our heading there, laid out RUN_OUT_STEP_M at a time: straight on while the ground
 * allows, else turning (up to RUN_OUT_TURN a step) towards the side that keeps the grade under
 * RUN_OUT_MAX_GRADE, the way mountain roads follow the contour. Where no heading stays under it
 * (twice running) the road ends in a short gravel lay-by. It never turns back onto our route. As
 * a side-road line: the side-road machinery cuts it at our road, joins it (one level at the
 * mouth) and paints it into the ground like any other. A real road carrying on wins: it is
 * already drawn. `demAt`: the ground height (none: straight on). Pure
 */
export function runOutLines(route: Track, lines: readonly RoadLine[], index: RouteIndex, lengthM = RUN_OUT_M, demAt?: (x: number, z: number) => number | null): RoadLine[] {
  const out: RoadLine[] = []
  if (route.n < 3 || route.total < 60) return out
  for (const end of ['start', 'finish'] as const) {
    const k = end === 'finish' ? route.n - 1 : 0
    const ex = route.x[k]
    const ez = route.z[k]
    // Heading out of the route at this end (backwards at the start)
    const [tx, tz] = tangentAt(route, end === 'finish' ? route.total - 15 : 15, 15)
    const hx = end === 'finish' ? tx : -tx
    const hz = end === 'finish' ? tz : -tz
    const continues = lines.some((l) => {
      const spec = roadSpec(l.cls, l.surface, l.oneway, l.subclass)
      if (!spec || spec.reach === 'path' || l.bridge) return false
      let near = false
      let away = false
      for (const [x, z] of l.points) {
        const dx = x - ex
        const dz = z - ez
        const d = Math.hypot(dx, dz)
        if (d < 15) near = true
        // Well past the end, ahead of it, and off our route
        else if (d > 60 && dx * hx + dz * hz > 0 && index.distanceToLine(x, z, 25).i < 0) away = true
        if (near && away) return true
      }
      return false
    })
    if (continues) continue
    const points: Array<[number, number]> = [[ex, ez]]
    let x = ex
    let z = ez
    let head = Math.atan2(hz, hx)
    let y = demAt?.(x, z) ?? null
    let steep = 0
    let layBy: Array<[number, number]> | null = null
    for (let d = RUN_OUT_STEP_M; d <= lengthM + 1e-6; d += RUN_OUT_STEP_M) {
      // Candidate headings: straight on first, then turning a little more each way
      let pick: { h: number; x: number; z: number; y: number | null; grade: number } | null = null
      // Out of the end itself it may bend off square (as a road leaving a junction), then gently
      const turns = d === RUN_OUT_STEP_M ? [...TURNS, 1.3, -1.3, Math.PI / 2, -Math.PI / 2] : TURNS
      for (const turn of turns) {
        const h = head + turn
        const nx = x + Math.cos(h) * RUN_OUT_STEP_M
        const nz = z + Math.sin(h) * RUN_OUT_STEP_M
        // Never back onto (or along) our route: well clear of it once out of its end
        if (index.distanceToLine(nx, nz, d > 40 ? 30 : 12).i >= 0) continue
        const ny = demAt?.(nx, nz) ?? null
        const grade = y === null || ny === null ? 0 : Math.abs(ny - y) / RUN_OUT_STEP_M
        if (grade <= RUN_OUT_MAX_GRADE) {
          pick = { h, x: nx, z: nz, y: ny, grade }
          break
        }
        if (!pick || grade < pick.grade) pick = { h, x: nx, z: nz, y: ny, grade }
      }
      if (!pick) break
      steep = pick.grade > RUN_OUT_MAX_GRADE ? steep + 1 : 0
      if (steep >= 2) {
        // No way on under the grade: a gravel lay-by from the last good point, then the road ends
        const [lx, lz] = points[points.length - 1]
        layBy = [[lx, lz], [lx + Math.cos(head) * LAY_BY_M, lz + Math.sin(head) * LAY_BY_M]]
        points.pop()
        break
      }
      head = pick.h
      x = pick.x
      z = pick.z
      y = pick.y
      points.push([x, z])
    }
    if (points.length >= 2) out.push({ points, cls: 'secondary', surface: 'paved', bridge: false, oneway: false })
    if (layBy) out.push({ points: layBy, cls: 'tertiary', surface: 'gravel', bridge: false, oneway: false })
  }
  return out
}
