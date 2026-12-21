// World v2 S2b terrain diet, pure. The rider rides the route: what stands beyond DIET_NEAR_M of it is never seen closer, so the R0
// lattice is coarser there from the cell's first build (no swap, no pop, no rebuild). The level is decided per DIET_PITCH_M square of
// the world (its centre's distance to the route), so a cell built twice gets the same mesh. Rows, shores and refinement along the
// roads are not touched (the road conform keeps roadBad and junctionBad at 0); the border band keeps the full lattice so the ground
// meets its neighbour with the same facets. ?w3dpop=off returns today's grid.

import { runSync, type Steps } from '../shared/steps'

/** Within this distance of the route the R0 lattice keeps its 40 m */
export const DIET_NEAR_M = 700
/** Beyond this, one more step: 120 m in R0, 160 m in R1 */
export const DIET_FAR_M = 1500
/** The squares the distance is asked on (world-anchored) */
export const DIET_PITCH_M = 80
/** Lattice points within this distance of the cell's border keep the full lattice */
export const DIET_EDGE_M = 100

/** The diet levels of a cell's squares, as the worker receives them (structured-clone friendly) */
export interface TerrainDiet {
  /** World index of the first square (floor(minX / pitch), floor(minZ / pitch)) */
  i0: number
  j0: number
  nx: number
  nz: number
  pitch: number
  /** 0 = full lattice, 1 = beyond DIET_NEAR_M, 2 = beyond DIET_FAR_M; index (j - j0) * nx + (i - i0) */
  level: Uint8Array
  edgeM: number
}

/** The level of each square of the cell: `routeDist` answers Infinity beyond maxR */
export function terrainDiet(b: { minX: number; minZ: number; maxX: number; maxZ: number }, routeDist: (x: number, z: number, maxR: number) => number, pitch = DIET_PITCH_M): TerrainDiet {
  return runSync(terrainDietSteps(b, routeDist, pitch))
}

export function* terrainDietSteps(b: Parameters<typeof terrainDiet>[0], routeDist: Parameters<typeof terrainDiet>[1], pitch = DIET_PITCH_M): Steps<TerrainDiet> {
  const i0 = Math.floor(b.minX / pitch)
  const j0 = Math.floor(b.minZ / pitch)
  const nx = Math.floor(b.maxX / pitch) - i0 + 1
  const nz = Math.floor(b.maxZ / pitch) - j0 + 1
  const level = new Uint8Array(nx * nz)
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if ((j * nx + i + 1) % 32 === 0) yield
      const d = routeDist((i0 + i + 0.5) * pitch, (j0 + j + 0.5) * pitch, DIET_FAR_M)
      level[j * nx + i] = d > DIET_FAR_M ? 2 : d > DIET_NEAR_M ? 1 : 0
    }
  }
  return { i0, j0, nx, nz, pitch, level, edgeM: DIET_EDGE_M }
}

/** The level at a point (0 outside the mask) */
export function dietLevelAt(d: TerrainDiet, x: number, z: number): number {
  const i = Math.floor(x / d.pitch) - d.i0
  const j = Math.floor(z / d.pitch) - d.j0
  if (i < 0 || j < 0 || i >= d.nx || j >= d.nz) return 0
  return d.level[j * d.nx + i]
}

const mod = (a: number, n: number) => ((a % n) + n) % n

/**
 * Does the lattice point (gi, gj) of a `grid` lattice stay? Full within DIET_NEAR_M of the route and within `edgeM` of the border
 * (`bd`); beyond, the 40 m R0 lattice keeps every second point (80 m, R1's) and past DIET_FAR_M every third (120 m); R1's 80 m
 * lattice keeps every second point past DIET_FAR_M (160 m). World indices: neighbours thin the same points
 */
export function keepLattice(d: TerrainDiet | undefined, gi: number, gj: number, grid: number, bd: number): boolean {
  if (!d || bd < d.edgeM) return true
  const lv = dietLevelAt(d, gi * grid, gj * grid)
  if (lv === 0) return true
  const step = dietStep(grid, lv)
  return mod(gi, step) === 0 && mod(gj, step) === 0
}

/** The diet's lattice step at a level (1 = the full lattice): a fine lattice (< 60 m) keeps one in 2 then 3, a coarse one 1 then 2 */
export function dietStep(grid: number, lv: number): number {
  if (lv <= 0) return 1
  return grid < 60 ? (lv === 1 ? 2 : 3) : lv === 2 ? 2 : 1
}

/** The diet level a lattice point is thinned at (0 = full: near the route, or within the border band) */
export function latticeLevel(d: TerrainDiet | undefined, x: number, z: number, bd: number): number {
  return !d || bd < d.edgeM ? 0 : dietLevelAt(d, x, z)
}

/** F2 bank candidates beyond DIET_NEAR_M keep one in four (twice the pitch), picked by their world pitch square (cell-banks.ts bankPoint jitters inside it) */
export function keepBank(d: TerrainDiet | undefined, x: number, z: number, pitch: number): boolean {
  if (!d || pitch <= 0) return true
  if (dietLevelAt(d, x, z) === 0) return true
  return mod(Math.floor(x / pitch), 2) === 0 && mod(Math.floor(z / pitch), 2) === 0
}
