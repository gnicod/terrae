// World v2 route road (job J10b): the road the route itself is, where the road network has none.
//
// The world is the OSM road network and the route rides on it. Where the route crosses a park, a field or a
// path OSM has not mapped, the matcher leaves the overlay track off the road (OverlayTrack.onRoad = 0) and the
// rider would ride on bare grass. This draws a narrow path along the overlay track over such a stretch: the
// path class's carriageway (STRIP_HALF_M.path) with the same crown and edge heights as a cell road
// (cell-road-mesh.ts) and a skirt that tucks under the terrain, in the planner's surface (gravel when the
// planner says paved or says nothing: an unmapped way is a track, not a boulevard).
//
// A stretch counts only where the road network is held (`held`): before a cell has come in, a gap is
// "not known yet", not "no road". Pure arrays in, arrays out (the overlay makes the mesh).
import { bendOffset, bendReach } from '../shared/road-bend'
import { SURFACE_ID } from '../shared/surface'
import { STRIP_HALF_M } from './cell-terrain'

/** Off-road stretches shorter than this are matching jitter at a junction or a crossing: no road is drawn */
export const ROUTE_ROAD_MIN_M = 24
/** Carriageway half width */
export const ROUTE_ROAD_HALF_M = STRIP_HALF_M.path
/**
 * J13b: over a mapped way that runs under the ground (a cycle tunnel, an underpass) the rider rides the surface above it, which is a
 * street or a square, not a field path: the route road there is a carriageway this wide (Paris km 2, the Tunnel de l'Etoile under the
 * Champs-Elysees end drew a 2.4 m lane beside the avenue). It widens and narrows over ROUTE_ROAD_UNDER_RAMP_M either side
 */
export const ROUTE_ROAD_UNDER_HALF_M = STRIP_HALF_M.tertiary
export const ROUTE_ROAD_UNDER_RAMP_M = 16
/** The cross-section heights of a cell road (cell-road-mesh.ts EDGE_Y / CROWN_Y) */
export const ROUTE_ROAD_EDGE_Y = 0.05
export const ROUTE_ROAD_CROWN_Y = 0.07
/** Skirt: out and down to hide the seam to the terrain (the cell skirts are 0.5 m out, 1.5 m down) */
const SKIRT_W = 0.6
const SKIRT_Y = -0.9
/** A strip end that joins no road (route end, held edge) closes over this many metres: it narrows and sinks under the ground */
export const ROUTE_ROAD_TAPER_M = 10
/** Width left at the very end of a tapered strip (fraction of the cross-section) */
const TAPER_WIDTH = 0.3
/**
 * J13b: a sample riding within this of the ground (the gap lift, a road end's small offset) lays its cross-section ON the ground: each
 * vertex at the ground under it plus the sample's own lift, so a path across a slope tilts with it instead of standing out as a level
 * shelf with a skirt wall down the low side (Tibidabo km 3.6-4.3). Higher (a bridge-like ramp between two raised road ends) keeps the
 * level cross-section.
 */
export const ROUTE_ROAD_DRAPE_M = 1
/** A draped skirt sinks this far under the ground at its outer edge */
const DRAPE_SKIRT_Y = -0.35

/**
 * The height of a point `o` metres to the side of a track sample at (cx, cy, cz), on a draped cross-section (see ROUTE_ROAD_DRAPE_M):
 * the ground under the point plus the sample's lift over its own ground; the sample's height when the ground is unknown or the lift is
 * too big to drape
 */
export function drapeY(groundAt: ((x: number, z: number) => number) | null, cx: number, cy: number, cz: number, x: number, z: number): number {
  if (!groundAt) return cy
  const g0 = groundAt(cx, cz)
  const g = groundAt(x, z)
  if (!Number.isFinite(g0) || !Number.isFinite(g)) return cy
  const lift = cy - g0
  return lift <= ROUTE_ROAD_DRAPE_M && lift >= -ROUTE_ROAD_DRAPE_M ? g + Math.max(0, lift) : cy
}

export interface OffRoadRun {
  /** First and last sample of the stretch off the network (inclusive) */
  a: number
  b: number
  /** Its length along the route, metres */
  m: number
}

/** The stretches of samples [i0, i1] that are off the network, held, and longer than `minM` */
export function offRoadRuns(s: ArrayLike<number>, onRoad: ArrayLike<number>, held: (i: number) => boolean, i0: number, i1: number, minM = ROUTE_ROAD_MIN_M): OffRoadRun[] {
  const out: OffRoadRun[] = []
  let a = -1
  const close = (b: number) => {
    if (a < 0) return
    const m = s[b] - s[a]
    if (m >= minM) out.push({ a, b, m })
    a = -1
  }
  for (let i = i0; i <= i1; i++) {
    if (!onRoad[i] && held(i)) {
      if (a < 0) a = i
    } else close(i - 1)
  }
  close(i1)
  return out
}

/**
 * The look of the route road: the planner's unpaved surface, else gravel. Over a mapped way that runs under the ground (`under`: a
 * cycle tunnel, an underpass; the rider rides the ground above it) the planner's surface stands: that way is paved, not a track
 * (J13b, Paris Tunnel de l'Etoile)
 */
export function routeRoadSurface(id: number, under = false): number {
  if (under) return id
  return id === SURFACE_ID.asphalt || id === SURFACE_ID.concrete ? SURFACE_ID.gravel : id
}

/**
 * The route road's half width at sample i: ROUTE_ROAD_HALF_M, ROUTE_ROAD_UNDER_HALF_M over an underground match (`under` 1 and `drawn`
 * 0), ramped linearly over ROUTE_ROAD_UNDER_RAMP_M of route either side of one
 */
export function routeRoadHalf(s: ArrayLike<number>, drawn: ArrayLike<number>, under: ArrayLike<number> | null, i: number): number {
  if (!under) return ROUTE_ROAD_HALF_M
  let k = 0
  for (let j = i; j >= 0 && s[i] - s[j] < ROUTE_ROAD_UNDER_RAMP_M && k < 1; j--) if (under[j] && !drawn[j]) k = Math.max(k, 1 - (s[i] - s[j]) / ROUTE_ROAD_UNDER_RAMP_M)
  for (let j = i + 1; j < s.length && s[j] - s[i] < ROUTE_ROAD_UNDER_RAMP_M && k < 1; j++) if (under[j] && !drawn[j]) k = Math.max(k, 1 - (s[j] - s[i]) / ROUTE_ROAD_UNDER_RAMP_M)
  return ROUTE_ROAD_HALF_M + (ROUTE_ROAD_UNDER_HALF_M - ROUTE_ROAD_HALF_M) * k
}

export interface RouteRoadBuf {
  p: number[]
  c: number[]
  i: number[]
  r: number[]
  sf: number[]
  runs: number
  metres: number
  /** Off-road cross-sections laid on the ground / all off-road cross-sections, and the biggest |lift| of one kept level (dev probe) */
  draped: number
  offSamples: number
  maxLevelLift: number
}

export interface RouteRoadColours {
  road: readonly [number, number, number]
  skirt: readonly [number, number, number]
}

/** The strips of `runs` along the track (x z y s arrays), one cross-section per sample: skirt, edge, crown, edge, skirt */
export function routeRoadGeometry(
  t: { n: number; s: ArrayLike<number>; x: ArrayLike<number>; z: ArrayLike<number>; y: ArrayLike<number> },
  runs: readonly OffRoadRun[],
  onRoad: ArrayLike<number>,
  surfaceIdAt: (s: number) => number,
  colours: RouteRoadColours,
  groundAt: ((x: number, z: number) => number) | null = null,
  /** 1 where the sample is matched to a way under the ground (routeRoadSurface) */
  under: ArrayLike<number> | null = null,
  /** FC: the surface id of the way sample i rides beside (OverlayTrack.matchedSurfaceId), -1 for none: the road's own material wins over the planner's */
  matched: ((i: number) => number) | null = null,
): RouteRoadBuf {
  const buf: RouteRoadBuf = { p: [], c: [], i: [], r: [], sf: [], runs: runs.length, metres: 0, draped: 0, offSamples: 0, maxLevelLift: 0 }
  // [offset to the left in half widths (the skirt adds SKIRT_W), height, carriageway?, skirt colour?]
  const cross: Array<[number, number, boolean, boolean]> = [
    [1, SKIRT_Y, false, true],
    [1, ROUTE_ROAD_EDGE_Y, true, false],
    [0, ROUTE_ROAD_CROWN_Y, true, false],
    [-1, ROUTE_ROAD_EDGE_Y, true, false],
    [-1, SKIRT_Y, false, true],
  ]
  for (const run of runs) {
    // Join the road at both ends: the sample before and after sit on the matched way's centre line
    const lo = run.a > 0 && onRoad[run.a - 1] ? run.a - 1 : run.a
    const hi = run.b < t.n - 1 && onRoad[run.b + 1] ? run.b + 1 : run.b
    buf.metres += run.m
    // A free end (no road to join) reads as a path ending, not a platform: see ROUTE_ROAD_TAPER_M. J13b: at the route's own start or
    // end the rider stands on the last sample, so the strip stays whole there and closes past it, ROUTE_ROAD_TAPER_M along its heading
    // (Paris km 2.17: the route ends over the Etoile cycle tunnel and the rider stood on grass, the strip sunk under him)
    const freeA = lo === run.a
    const freeB = hi === run.b
    const pastA = freeA && lo === 0
    const pastB = freeB && hi === t.n - 1
    let prev = -1
    const row = (i: number, x: number, y: number, z: number, s: number, k: number) => {
      const wk = TAPER_WIDTH + (1 - TAPER_WIDTH) * k
      const ia = Math.max(0, i - 1)
      const ib = Math.min(t.n - 1, i + 1)
      let tx = t.x[ib] - t.x[ia]
      let tz = t.z[ib] - t.z[ia]
      const len = Math.hypot(tx, tz) || 1
      tx /= len
      tz /= len
      // The left normal of travel (x east, z south, y up): (-tz, tx) is to the left of a route running along +x
      const lx = -tz
      const lz = tx
      const mf = matched ? matched(i) : -1
      const sf = mf >= 0 ? mf : routeRoadSurface(surfaceIdAt(t.s[i]), !!under?.[i])
      const h = routeRoadHalf(t.s, onRoad, under, i)
      const left = bendReach(t, s, i, -1)
      const right = bendReach(t, s, i, 1)
      const first = buf.p.length / 3
      // A road sample at a join keeps the road's level cross-section; an off-road one lies on the ground when it rides near it
      const drape = groundAt && !onRoad[i] ? groundAt : null
      const g0 = drape ? drape(x, z) : NaN
      const lift = y - g0
      const draped = Number.isFinite(g0) && Math.abs(lift) <= ROUTE_ROAD_DRAPE_M
      for (const [u, dy, carriage, skirt] of cross) {
        const reach = u < 0 ? left : right
        const o = bendOffset(u * h + (skirt ? u * SKIRT_W : 0), reach, h, SKIRT_W)
        const vx = x + lx * o * wk
        const vz = z + lz * o * wk
        let vy: number
        const gv = draped ? drape!(vx, vz) : NaN
        if (draped && Number.isFinite(gv)) {
          const base = gv + Math.max(0, lift)
          const sk = DRAPE_SKIRT_Y
          vy = base + (carriage ? sk + (dy - sk) * k : sk)
        } else {
          // The carriageway sinks to the skirt depth at a free end; the skirt keeps its depth
          vy = y + (carriage ? SKIRT_Y + (dy - SKIRT_Y) * k : dy)
        }
        buf.p.push(vx, vy, vz)
        const col = skirt ? colours.skirt : colours.road
        buf.c.push(col[0], col[1], col[2])
        buf.r.push(o, s, carriage ? h : -1)
        buf.sf.push(sf)
      }
      if (prev >= 0) {
        // Faces look up: (b-a) x (c-a) must have y > 0 for a at the left, b one vertex to the right, c ahead
        for (let q = 0; q + 1 < cross.length; q++) buf.i.push(prev + q, first + q, prev + q + 1, prev + q + 1, first + q, first + q + 1)
      }
      prev = first
      return draped ? 1 : Number.isFinite(lift) ? -Math.abs(lift) : 0
    }
    /** A closing row ROUTE_ROAD_TAPER_M before the first or past the last sample, on the heading of the end segment */
    const pastRow = (end: number, other: number, sign: number) => {
      const dx = t.x[end] - t.x[other]
      const dz = t.z[end] - t.z[other]
      const l = Math.hypot(dx, dz) || 1
      const x = t.x[end] + (dx / l) * ROUTE_ROAD_TAPER_M
      const z = t.z[end] + (dz / l) * ROUTE_ROAD_TAPER_M
      row(end, x, t.y[end], z, t.s[end] + sign * ROUTE_ROAD_TAPER_M, 0)
    }
    if (pastA && t.n > 1) pastRow(0, 1, -1)
    for (let i = lo; i <= hi; i++) {
      let k = 1
      if (freeA && !pastA) k = Math.min(k, (t.s[i] - t.s[lo]) / ROUTE_ROAD_TAPER_M)
      if (freeB && !pastB) k = Math.min(k, (t.s[hi] - t.s[i]) / ROUTE_ROAD_TAPER_M)
      k = Math.max(0, Math.min(1, k))
      const r = row(i, t.x[i], t.y[i], t.z[i], t.s[i], k)
      if (!onRoad[i]) {
        buf.offSamples++
        if (r === 1) buf.draped++
        else if (r < 0) buf.maxLevelLift = Math.max(buf.maxLevelLift, -r)
      }
    }
    if (pastB && t.n > 1) pastRow(t.n - 1, t.n - 2, 1)
  }
  return buf
}
