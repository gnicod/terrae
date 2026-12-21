// World v2 terrain conform pass (job J13): the drawn ground never stands over the road.
//
// The cell terrain is a Delaunay triangulation of rows across the roads, a lattice and the borders. Rows are refused where another
// road, a border or the spacing rule is in the way, and Delaunay does not follow roads, so in a dense town a triangle often spans a
// strip with its vertices on the far side of the cut (or on a neighbouring street at another height): the ground stood 0.2 to 6 m
// over the road (Barcelona to Tibidabo: 3 % of the probe points before this pass). The rows stay as they are (they shape the
// banks); this pass reads the DRAWN ground at points along every road, centre line and both edges and the shoulders, and lowers the
// vertices of any triangle that stands over the road there, just enough. Lowering can only hide the ground more, never poke it
// through another road, so it converges in two passes. Border and shore vertices are never moved (seams, water levels).
import { TerrainSampler } from './terrain-sampler'
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass, ProfileKind } from './road-profile'
import { pause, type Steps } from '../shared/steps'
import type { RefinePoint } from './terrain-refine'

/** Carriageway ground ends this far under the road (the strip's crown is 0.07 and ABOVE_TOL_M in the probe is 0.03) */
export const CONFORM_UNDER_M = 0.08
/** Shoulder ground may stand this far over the road (a kerb) */
export const CONFORM_SHOULDER_M = 0.15
/** Metres from the carriageway edge to the shoulder point */
export const CONFORM_SHOULDER_AT_M = 1
/** Conform points every this many metres along the road (the probe's step is twice it) */
export const CONFORM_STEP_M = 2.5
const PASSES = 4
/** Most refinement points one cell collects (a pathological town stops here; the rest keep the conformed ground) */
export const REFINE_MAX = 6000
/**
 * J13b pass 2: a point near the rider's route keeps its own allowance of refinement points. A dense cell filled REFINE_MAX with the
 * first roads of its list (Tibidabo: 6000 in every cell) and the rider's road, late in the list, kept its air and poke-throughs
 */
export const REFINE_NEAR_MAX = 5000
/**
 * J13b pass 3: points away from the route get vertices in the first round only, up to this many in the later ones. Five rounds of
 * 6000 a cell gave Tibidabo 15-22k refinement vertices a cell (r0 terrain 192k drawn of a 440k cap, buildings starved at 17k)
 */
export const REFINE_FAR_LATER = 500
/**
 * A ground-level road with more than this much air under it is propped up: the ground comes up to CONFORM_PROP_M under the road.
 * The probe tolerates 0.5 m of air under the drawn road (create-world-v2 ROAD_ABOVE_MAX), which sits a few cm over the profile:
 * 0.45 here let Tibidabo km 4.2 (way 284386828) read 0.51, so the allowance keeps 0.12 m of margin
 */
export const CONFORM_AIR_M = 0.38
export const CONFORM_PROP_M = 0.2

export interface ConformLine {
  half?: Float32Array
  cls: ProfileClass
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  y: ArrayLike<number>
  kind: ArrayLike<ProfileKind> | ProfileKind[]
}

export interface ConformStats {
  points: number
  fixed: number
  lowered: number
  worst: number
  /** Points the triangle's vertices could not bring under the road (a vertex owned by another road, or a border) */
  stuck: number
  /** Hanging-road points whose triangle was raised */
  propped: number
  /** Near-route points that wanted a vertex (the nearest REFINE_NEAR_MAX of them got one) */
  nearWanted?: number
  /** Points the conformed triangles still miss (ground over a road, or air under it): they get a vertex of their own (terrain-refine.ts) */
  refine: RefinePoint[]
}

/**
 * Lower the triangles' vertices where the drawn ground (`position`, x y z per vertex, edited in place) stands over the road.
 * `floorOf(i)` is the lowest height vertex i may be brought to (Infinity: it may not move). A row vertex belongs to its own road and
 * must not be dragged far under it (a hairpin's upper leg would float over the lower one). Yields in pieces.
 */
export function* conformRoads(
  xz: ArrayLike<number>,
  tris: ArrayLike<number>,
  position: Float32Array,
  lines: readonly ConformLine[],
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  floorOf: (i: number) => number,
  collectOnly = false,
  nearRoute?: (x: number, z: number) => number,
  /** Most points away from the route that get a vertex (REFINE_MAX; the builder's later rounds pass REFINE_FAR_LATER) */
  farMax = REFINE_MAX,
): Steps<ConformStats> {
  const near: Array<{ d: number; p: RefinePoint }> = []
  const sampler = new TerrainSampler(xz, (i) => position[3 * i + 1], tris, bounds, () => Number.NaN)
  yield* sampler.index()
  const stats: ConformStats = { points: 0, fixed: 0, lowered: 0, worst: 0, stuck: 0, propped: 0, refine: [] }
  const hit = [0, 0, 0, 0, 0, 0, 0]
  const lowered = new Set<number>()
  // Read the current hit before moving the sampler. Only missed points
  // need a distance to the rider. During a refinement-only pass no height
  // can change, so do this immediately and keep no triangle history.
  // A deck has an upper limit only. Never fill the valley, water or
  // lower carriageway beneath it, including on later refinement rounds.
  const collectMiss = (x: number, z: number, y: number, shoulder: boolean, deck: boolean) => {
    const hh = hit[3] * position[3 * hit[0] + 1] + hit[4] * position[3 * hit[1] + 1] + hit[5] * position[3 * hit[2] + 1]
    const lo = shoulder || deck ? -Infinity : y - CONFORM_AIR_M
    const hi = shoulder ? y + 0.2 : y - 0.04
    if (hh >= lo && hh <= hi) return
    const d = nearRoute ? nearRoute(x, z) : Infinity
    if (d === Infinity && stats.refine.length >= farMax) return
    const rp = { x, z, tri: hit[6], lo, hi, yHi: shoulder ? y : y - CONFORM_UNDER_M, yLo: y - CONFORM_PROP_M }
    if (d < Infinity) near.push({ d, p: rp })
    else stats.refine.push(rp)
  }
  // The points and the triangles under them do not move between passes (only heights do): locate them once, in road order
  let cap = collectOnly ? 0 : 4096
  let np = 0
  let pxz = new Float64Array(cap * 2)
  let py = new Float64Array(cap)
  let pointKind = new Uint8Array(cap)
  let ptri = new Int32Array(cap * 4)
  let pw = new Float64Array(cap * 3)
  const push = (x: number, z: number, y: number, shoulder: boolean, deck: boolean) => {
    if (np === cap) {
      cap *= 2
      const g = <T extends Float64Array | Float32Array | Uint8Array | Int32Array>(o: T, k: number): T => {
        const r = new (o.constructor as new (n: number) => T)(cap * k)
        r.set(o)
        return r
      }
      pxz = g(pxz, 2)
      py = g(py, 1)
      pointKind = g(pointKind, 1)
      ptri = g(ptri, 4)
      pw = g(pw, 3)
    }
    pxz[2 * np] = x
    pxz[2 * np + 1] = z
    py[np] = y
    pointKind[np] = deck ? 2 : shoulder ? 1 : 0
    for (let c = 0; c < 3; c++) {
      ptri[4 * np + c] = hit[c]
      pw[3 * np + c] = hit[3 + c]
    }
    ptri[4 * np + 3] = hit[6]
    np++
  }
  const SIDES = [0, -1, 1, -2, 2] as const
  const LANE_SIDES = [0, -.45, .45, -1, 1, -2, 2] as const
  // A steep bank can cross the rider lane between edge and centre.
  const DECK_SIDES = [0, -.4, .4, -.75, .75, -1, 1] as const
  let n = 0
  for (const l of lines) {
    const count = l.sx.length
    const nominal = STRIP_HALF_M[l.cls]
    for (let i = 0; i + 1 < count; i++) {
      const ax = l.sx[i]
      const az = l.sz[i]
      const bx = l.sx[i + 1]
      const bz = l.sz[i + 1]
      const len = Math.hypot(bx - ax, bz - az)
      if (len < 1e-6) continue
      if (ax < bounds.minX - 12 && bx < bounds.minX - 12) continue
      if (ax > bounds.maxX + 12 && bx > bounds.maxX + 12) continue
      if (az < bounds.minZ - 12 && bz < bounds.minZ - 12) continue
      if (az > bounds.maxZ + 12 && bz > bounds.maxZ + 12) continue
      const nx = -(bz - az) / len
      const nz = (bx - ax) / len
      // Near the rider sample trails at metre intervals and subdivide
      // the wider roads' regular probe intervals for both lanes.
      const ridden = nearRoute && nearRoute((ax + bx) / 2, (az + bz) / 2) < 40
      const k = ridden && l.cls === 'path' ? 2 * Math.max(1, Math.round(len / 2))
        : (ridden ? 6 : 2) * Math.max(1, Math.round(len / (2 * CONFORM_STEP_M)))
      for (let j = 0; j < k; j++) {
        if (pause(n++, 128)) yield
        const u = j / k
        const half = l.half ? l.half[i] + (l.half[i + 1] - l.half[i]) * u : nominal
        const kind = l.kind[u < 0.5 ? i : i + 1]
        if (kind === 'tunnel') continue
        const deck = kind === 'bridge'
        const px = ax + (bx - ax) * u
        const pz = az + (bz - az) * u
        if (px < bounds.minX || px >= bounds.maxX || pz < bounds.minZ || pz >= bounds.maxZ) continue
        const y = l.y[i] + (l.y[i + 1] - l.y[i]) * u
        // Check each riding lane as well as the crown. A slanted triangle
        // between the centre and the shoulder can cross a tyre path.
        const sides = deck ? DECK_SIDES : nearRoute && nearRoute(px, pz) < 40 ? LANE_SIDES : SIDES
        for (const side of sides) {
          const shoulder = Math.abs(side) === 2
          const off = shoulder ? Math.sign(side) * (half + CONFORM_SHOULDER_AT_M) : side * half
          const x = px + nx * off
          const z = pz + nz * off
          if (x < bounds.minX || x >= bounds.maxX || z < bounds.minZ || z >= bounds.maxZ) continue
          if (!sampler.locate(x, z, hit)) continue
          // A branch can bank below its nominal centre height at a
          // junction. Leave room inside the carriageway for that tilt.
          const bed = sides === LANE_SIDES && l.cls !== 'path' && Math.abs(side) < 1 ? y - .1 : y
          if (collectOnly) {
            stats.points++
            collectMiss(x, z, bed, shoulder, deck)
          } else push(x, z, bed, shoulder, deck)
        }
      }
    }
  }
  // J13b: the highest a vertex may be propped to: under every road point whose triangle holds it (a path's prop must not lift the
  // ground over the shoulder of the road beside it, Paris km 2: a footway 1.4 m off a primary's edge, 0.76 m above it)
  const ceil = new Float32Array(collectOnly ? 0 : position.length / 3).fill(Infinity)
  for (let q = 0; q < np; q++) {
    if (pause(q, 4096)) yield
    const top = pointKind[q] === 1 ? py[q] + CONFORM_SHOULDER_M : py[q] - CONFORM_UNDER_M
    for (let c = 0; c < 3; c++) {
      if (!(pw[3 * q + c] > 0.02)) continue
      const v = ptri[4 * q + c]
      if (top < ceil[v]) ceil[v] = top
    }
  }
  const room = [0, 0, 0]
  const open = [false, false, false]
  const drop = [0, 0, 0]
  // The extra pass after the last one only collects the points still missed
  for (let pass = collectOnly ? PASSES : 0; pass <= PASSES; pass++) {
    const collect = pass === PASSES
    let changed = 0
    for (let q = 0; q < np; q++) {
      if (pause(n++, 2000)) yield
      const x = pxz[2 * q]
      const z = pxz[2 * q + 1]
      const y = py[q]
      const shoulder = pointKind[q] === 1
      const deck = pointKind[q] === 2
      for (let c = 0; c < 3; c++) {
        hit[c] = ptri[4 * q + c]
        hit[3 + c] = pw[3 * q + c]
      }
      hit[6] = ptri[4 * q + 3]
      stats.points++
      if (collect) {
        collectMiss(x, z, y, shoulder, deck)
        continue
      }
      const target = shoulder ? y + CONFORM_SHOULDER_M : y - CONFORM_UNDER_M
      const h = hit[3] * position[3 * hit[0] + 1] + hit[4] * position[3 * hit[1] + 1] + hit[5] * position[3 * hit[2] + 1]
      const excess = h - target
      // The last pass props a road that hangs in the air: the free vertices of the triangle come up, never past the road
      if (pass === PASSES - 2 && !shoulder && !deck && excess < CONFORM_UNDER_M - CONFORM_AIR_M) {
        let wsum = 0
        for (let c = 0; c < 3; c++) if (hit[3 + c] > 0.02 && floorOf(hit[c]) !== Infinity) wsum += hit[3 + c]
        if (wsum <= 0) continue
        const lift = (-excess - (CONFORM_PROP_M - CONFORM_UNDER_M)) / wsum
        for (let c = 0; c < 3; c++) {
          const v = hit[c]
          if (!(hit[3 + c] > 0.02) || floorOf(v) === Infinity) continue
          const top = Math.min(y - CONFORM_UNDER_M, ceil[v])
          if (position[3 * v + 1] < top) position[3 * v + 1] = Math.min(top, position[3 * v + 1] + lift)
        }
        stats.propped++
        continue
      }
      if (!(excess > 0)) continue
      // The vertices that can come down, each by at most its room (water-filling over the triangle's weights)
      for (let c = 0; c < 3; c++) {
        const v = hit[c]
        room[c] = hit[3 + c] > 0.02 ? Math.max(0, position[3 * v + 1] - Math.max(floorOf(v), target - 1.2)) : 0
        open[c] = room[c] > 0
        drop[c] = 0
      }
      let left = excess
      for (let r = 0; r < 3 && left > 1e-4; r++) {
        let wsum = 0
        for (let c = 0; c < 3; c++) if (open[c]) wsum += hit[3 + c]
        if (wsum <= 0) break
        const d = left / wsum
        left = 0
        for (let c = 0; c < 3; c++) {
          if (!open[c]) continue
          const give = Math.min(d, room[c] - drop[c])
          drop[c] += give
          if (give < d - 1e-9) {
            open[c] = false
            left += (d - give) * hit[3 + c]
          }
        }
      }
      for (let c = 0; c < 3; c++) {
        if (drop[c] <= 0) continue
        position[3 * hit[c] + 1] -= drop[c]
        lowered.add(hit[c])
      }
      if (left > 1e-3) stats.stuck++
      changed++
      if (pass === 0) stats.fixed++
      if (excess > stats.worst) stats.worst = excess
    }
    if (!changed && pass < PASSES - 3) pass = PASSES - 3
    if (collect) break
  }
  // J13b: the near-route allowance goes to the points nearest the route (in road order the rider's own road came late and found it spent)
  near.sort((a, b) => a.d - b.d)
  stats.nearWanted = near.length
  for (let k = 0; k < near.length && k < REFINE_NEAR_MAX; k++) stats.refine.push(near[k].p)
  stats.lowered = lowered.size
  return stats
}
