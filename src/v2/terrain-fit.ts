// Road-conforming terrain is calculated from a single snapshot. No DEM,
// WebGL object, live network or mutable water registry crosses the boundary.
import { RouteIndex } from '../shared/route-index'
import type { Track } from '../shared/route-track'
import type { Steps } from '../shared/steps'
import { STRIP_HALF_M, VERTEX_BORDER, VERTEX_ROW, VERTEX_SHORE, type TerrainPlan } from './cell-terrain'
import { conformRoads, REFINE_FAR_LATER, type ConformLine } from './terrain-conform'
import { easeSliversSteps, flipSliversSteps, legalizeDelaunaySteps, REFINE_ROUNDS, refineTriangles, VERTEX_REFINE } from './terrain-refine'

/** Roads this near the route (metres) keep their own refinement allowance (terrain-conform.ts REFINE_NEAR_MAX) */
export const REFINE_ROUTE_M = 220

/** The near-route test of the conform pass, read on a lazy grid of this pitch (metres): a 220 m search per road sample cost a third of an R0 build */
export const NEAR_ROUTE_PITCH_M = 10

/** How far (x, z) is from the route (Infinity beyond REFINE_ROUTE_M), answered once per NEAR_ROUTE_PITCH_M square (its centre) and remembered for the cell */
function nearRouteGrid(b: { minX: number; maxX: number; minZ: number; maxZ: number }, routeDist: (x: number, z: number, maxR: number) => number): (x: number, z: number) => number {
  const nx = Math.max(1, Math.ceil((b.maxX - b.minX) / NEAR_ROUTE_PITCH_M))
  const nz = Math.max(1, Math.ceil((b.maxZ - b.minZ) / NEAR_ROUTE_PITCH_M))
  const memo = new Float32Array(nx * nz).fill(-1)
  return (x, z) => {
    const i = Math.min(nx - 1, Math.max(0, Math.floor((x - b.minX) / NEAR_ROUTE_PITCH_M)))
    const j = Math.min(nz - 1, Math.max(0, Math.floor((z - b.minZ) / NEAR_ROUTE_PITCH_M)))
    const k = j * nx + i
    if (memo[k] < 0) memo[k] = routeDist(b.minX + (i + 0.5) * NEAR_ROUTE_PITCH_M, b.minZ + (j + 0.5) * NEAR_ROUTE_PITCH_M, REFINE_ROUTE_M)
    return memo[k]
  }
}

export interface TerrainFitInput {
  plan: TerrainPlan
  position: Float32Array
  lines: ConformLine[]
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number }
  route?: Pick<Track, 'n' | 'x' | 'z' | 's'>
  refine: boolean
}

export interface TerrainFitInfo {
  points: number
  stuck: number
  refinePoints: number
  nearWanted: number
  added: number
  rounds: number
  vertexLowered?: number
  slivers?: { bad: number; flipped: number; eased: number; left: number }
}

export interface TerrainFit {
  plan: TerrainPlan
  position: Float32Array
  info: TerrainFitInfo
}

export function terrainFloor(plan: TerrainPlan, lines: ConformLine[], i: number): number {
  if (i < plan.nBorder || plan.kind[i] === VERTEX_SHORE) return Infinity
  if (plan.kind[i] !== VERTEX_ROW) return -Infinity
  // A bank sample may land in the middle of a lower switchback.
  // Only protect the original level of the carriageway itself.
  const line = lines[plan.line[i]]
  if (!line || Math.abs(plan.off[i]) > STRIP_HALF_M[line.cls] + .3) return -Infinity
  const own = line.y[plan.sample[i]]
  return own === undefined ? -Infinity : own - 1.5
}

export function* fitTerrain(input: TerrainFitInput, distance?: (x: number, z: number, r: number) => number): Steps<TerrainFit> {
  const { plan, position, bounds, lines, refine, route } = input
  const floorOf = (i: number) => terrainFloor(plan, lines, i)
  if (!distance && route) {
    const index = new RouteIndex(route)
    distance = (x, z, r) => index.nearest(x, z, r).d
  }
  const nearRoute = distance ? nearRouteGrid(bounds, distance) : undefined
  let stats = yield* conformRoads(plan.xz, plan.tris, position, lines, bounds, floorOf, false, nearRoute)
  const info: TerrainFitInfo = { points: stats.points, stuck: stats.stuck, refinePoints: stats.refine.length, nearWanted: stats.nearWanted ?? 0, added: 0, rounds: 0 }
  if (!refine) return { plan, position, info }
  // Where no triangle can follow the road the point gets a vertex of its own (terrain-refine.ts). A vertex lifts or lowers the
  // ground around it, so a second look at the refined mesh catches what the first round's neighbours moved
  let out: Float32Array | undefined
  const nPlanned = plan.kind.length
  for (let round = 0; round < REFINE_ROUNDS && stats.refine.length; round++) {
    const r = yield* refineTriangles(plan.xz, plan.tris, out ?? position, stats.refine, nPlanned)
    if (!r.added) break
    const n0 = plan.kind.length
    const n1 = r.xz.length / 2
    const grow = <T extends Uint8Array | Int32Array | Float32Array>(a: T, fill: number): T => {
      const b = new (a.constructor as new (n: number) => T)(n1)
      b.set(a)
      b.fill(fill, n0)
      return b
    }
    plan.xz = r.xz
    // J13b: back to Delaunay before the next look (a 1 -> 3 split fans blades along a road that runs toward a corner)
    plan.tris = (yield* legalizeDelaunaySteps(r.xz, r.tris)).tris
    plan.kind = grow(plan.kind, VERTEX_REFINE)
    plan.line = grow(plan.line, -1)
    plan.sample = grow(plan.sample, 0)
    plan.off = grow(plan.off, 0)
    out = r.position
    info.added += r.added
    info.rounds = round + 1
    if (round + 1 < REFINE_ROUNDS) stats = yield* conformRoads(plan.xz, plan.tris, out, lines, bounds, floorOf, true, nearRoute, REFINE_FAR_LATER)
  }
  // J13b: a last lowering pass over the refined mesh (a vertex of a later round could tip a triangle a point already passed)
  // J13b: slivers (thin steep blades, the refinement's fans) flip to the other diagonal where that makes a better pair, before
  // the last lowering pass looks at the mesh, and once more after it (lowering can tip a thin triangle)
  const pos = out ?? position
  const f1 = yield* flipSliversSteps(plan.xz, plan.tris, pos)
  plan.tris = f1.tris
  // J13b: what no flip fixed eases: a bank vertex (no rim, shore or carriageway row) steps toward its neighbours' height
  const movable = (i: number) => {
    if (i < plan.nBorder) return false
    const k = plan.kind[i]
    if (k === VERTEX_SHORE || k === VERTEX_BORDER) return false
    if (k !== VERTEX_ROW) return true
    const l = lines[plan.line[i]]
    return !!l && Math.abs(plan.off[i]) > STRIP_HALF_M[l.cls] + 0.3
  }
  const e1 = f1.stats.left ? (yield* easeSliversSteps(plan.xz, plan.tris, pos, movable)) : { eased: 0, left: 0 }
  if ((out && info.added) || f1.stats.flipped || e1.eased) {
    const last = yield* conformRoads(plan.xz, plan.tris, pos, lines, bounds, floorOf, false, nearRoute)
    info.stuck = last.stuck
  }
  const f2 = yield* flipSliversSteps(plan.xz, plan.tris, pos, .05)
  plan.tris = f2.tris
  info.slivers = { bad: f1.stats.bad, flipped: f1.stats.flipped + f2.stats.flipped, eased: e1.eased, left: f2.stats.left }
  return { plan, position: pos, info }
}
