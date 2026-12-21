// The world engine's ground (E4): the one way anything outside a cell reads the ground. The vehicle's camera, the rider rig,
// the race rig, the traffic and road probes, the dev hooks and the WorldHandle ask this module for a height, a road, a
// surface or water at a point; none of them reaches into a cell's userData any more. It owns:
//
// - the live cell table (LiveGroundCells): one typed GroundCell per live cell (its drawn-terrain sampler, its DEM, its
//   terrain and road meshes, its ring), keyed by the tile as one integer, set when a cell goes live and dropped when it is
//   freed. groundCellOf() is the deps adapter, the only place that reads a cell group's userData for the ground;
//   the cell builders still write it at build time (a cell may read its own data, cell-builder.ts);
// - the warm-cell cache: a query remembers the last tile it answered and the table's epoch, so a point in the same cell
//   as the last one costs the tile maths and one compare, no Map lookup, no CellId object and no key string;
// - the contract (plan §1): heightAt (the drawn terrain, else the DEM, NaN when nothing is known), roadAt, surfaceAt,
//   waterAt; plus what the engine's own readers had as closures before E4: drawnAt (the sampler only: the race rig's
//   liveHeight), demAt (the DEM only: the opening's rise, the elevation audit) and floorAt (the live cell's DEM, 0 where
//   no tile is held, -Infinity where no cell is live: the chase camera's floor and the ride's "no ground" wait).
//
// How it relates to the vehicle's track ground (vehicle.ts TrackGround): the bike follows a map-matched track, so its grade
// and rolling resistance are read at metres s along that track (TrackFollower owns s; the track's heights are the road
// network's profile, not this point query). A free vehicle (E6 plane, a car off the route) asks GroundQuery at its x, z.
// The two never duplicate each other: the track's grade is not re-derived from heightAt.
//
// Pure TypeScript (three.js types only): the raycasts the probes still need are ground-ray.ts.
import type { Mesh, Object3D } from 'three'
import type { LocalProjection } from '../shared/projection'
import { SURFACES, type Surface } from '../shared/surface'
import type { WorldCoverClass } from '../shared/landcover'
import { cellIndex, cellIndexOf, type CellId } from '../v2/cells'
import type { RoadHit } from '../v2/road-network'
import { roadSurfaceId } from '../v2/road-surface'
import { STRIP_HALF_M } from '../v2/cell-terrain'

/** roadAt's search radius when the caller gives none, metres (the road probes' 6 m) */
export const ROAD_NEAR_M = 6

/** The drawn terrain of a cell (TerrainSampler): NaN or the DEM where its triangles do not reach */
export interface HeightSampler {
  heightAt(x: number, z: number): number
}

/** A live cell's DEM (cell-dem.ts CellDem): groundAt is 0 where no Terrarium tile is held, tryDemAt NaN */
export interface GroundDem {
  groundAt(x: number, z: number): number
  tryDemAt(x: number, z: number): number
}

/** What the ground knows about one live cell, read once when it goes live */
export interface GroundCell {
  readonly ring: 0 | 1
  /** The drawn terrain (null when the cell built no sampler: no buildings and no trees) */
  readonly sampler: HeightSampler | null
  /** The cell's DEM (null while the cell has no data) */
  readonly dem: GroundDem | null
  /** The terrain and road meshes (the probes compare the drawn meshes; null when the cell drew none) */
  readonly terrain: Mesh | null
  readonly roads: Mesh | null
}

/** The session road network as the ground reads it (road-network.ts RoadNetwork) */
export interface GroundRoads {
  roadAt(x: number, z: number, maxM: number): RoadHit | null
  wayOf(wayId: number): { k: string; surface?: string } | null
}

/** The water bodies the cells registered (water-registry.ts WaterRegistry) */
export interface GroundWater {
  waterAt(x: number, z: number): { level: number } | null
}

/** Off the road: the WorldCover class at the point, by name */
export type OffRoad = 'trees' | 'shrub' | 'grass' | 'crop' | 'built' | 'bare' | 'snow' | 'water' | 'wetland' | 'mangrove' | 'moss' | 'unknown'
/** A road's own surface on its strip, else the ground cover */
export type GroundSurface = Surface | OffRoad

const COVER: Readonly<Record<number, OffRoad>> = { 10: 'trees', 20: 'shrub', 30: 'grass', 40: 'crop', 50: 'built', 60: 'bare', 70: 'snow', 80: 'water', 90: 'wetland', 95: 'mangrove', 100: 'moss' }

/** The live cells by tile integer, with an epoch that moves on every change (the queries' warm cache keys on it) */
export class LiveGroundCells {
  private readonly byIndex = new Map<number, GroundCell>()
  private version = 0

  get epoch(): number {
    return this.version
  }

  get size(): number {
    return this.byIndex.size
  }

  set(cell: CellId, c: GroundCell): void {
    this.byIndex.set(cellIndex(cell), c)
    this.version++
  }

  delete(cell: CellId): void {
    if (this.byIndex.delete(cellIndex(cell))) this.version++
  }

  get(cell: CellId): GroundCell | undefined {
    return this.byIndex.get(cellIndex(cell))
  }

  at(index: number): GroundCell | undefined {
    return this.byIndex.get(index)
  }
}

/** The cell group fields the builder writes (cell-builder.ts); read here once per live cell, nowhere else */
interface CellGroundFields {
  sampler?: HeightSampler
  terrainMesh?: Mesh
  roads?: Mesh
}

/**
 * The deps adapter: a built cell group to its GroundCell. `dem` is the cell's data DEM, or the one it had before
 * (a rebuild without data keeps the old data live, as the cell data map did)
 */
export function groundCellOf(group: Object3D, ring: 0 | 1, dem: GroundDem | null): GroundCell {
  const u = group.userData as CellGroundFields
  return { ring, sampler: u.sampler ?? null, dem, terrain: u.terrainMesh ?? null, roads: u.roads ?? null }
}

export interface GroundQuery {
  /** The drawn terrain of the live cell, else its DEM; NaN when nothing is known */
  heightAt(x: number, z: number): number
  /** The nearest road within maxM (default ROAD_NEAR_M): its profile height, kind, class and distance */
  roadAt(x: number, z: number, maxM?: number): RoadHit | null
  /** The surface under a point: the road's own on its strip, else the ground cover */
  surfaceAt(x: number, z: number): GroundSurface
  /** The water surface height, null on dry ground */
  waterAt(x: number, z: number): number | null
}

/** The query plus what the engine's own readers need of the live cells */
export interface LiveGround extends GroundQuery {
  /** The drawn terrain only (NaN off the sampler or with no live cell) */
  drawnAt(x: number, z: number): number
  /** The live cell's DEM only (NaN where no tile or no cell) */
  demAt(x: number, z: number): number
  /** The live cell's DEM with 0 where no tile is held; -Infinity where no cell is live (the camera floor skips it) */
  floorAt(x: number, z: number): number
  /** The live cell under a point (warm cache), undefined when none */
  cellAt(x: number, z: number): GroundCell | undefined
  /** The table the cell stream's hooks keep */
  readonly cells: LiveGroundCells
  /** Table lookups made so far (the warm-cache test reads it) */
  readonly lookups: number
}

export interface GroundDeps {
  proj: LocalProjection
  roads: GroundRoads
  water: GroundWater
  /** The WorldCover class at a point (ground-sources.ts landcoverAt), 0 unknown; surfaceAt's off-road answer */
  coverAt?(x: number, z: number): WorldCoverClass
  /** The table to read (a fresh one when omitted) */
  cells?: LiveGroundCells
}

export function createGroundQuery(d: GroundDeps): LiveGround {
  const { proj, roads, water } = d
  const cells = d.cells ?? new LiveGroundCells()
  // The warm cell: the tile last asked, the table's epoch then, and the answer (undefined is an answer too)
  let lastIndex = -1
  let lastEpoch = -1
  let last: GroundCell | undefined
  let lookups = 0
  const cellAt = (x: number, z: number): GroundCell | undefined => {
    const i = cellIndexOf(x, z, proj)
    if (i === lastIndex && cells.epoch === lastEpoch) return last
    lookups++
    lastIndex = i
    lastEpoch = cells.epoch
    last = cells.at(i)
    return last
  }
  const demAt = (x: number, z: number): number => cellAt(x, z)?.dem?.tryDemAt(x, z) ?? NaN
  const drawnAt = (x: number, z: number): number => {
    const sm = cellAt(x, z)?.sampler
    return sm ? sm.heightAt(x, z) : NaN
  }
  const heightAt = (x: number, z: number): number => {
    const c = cellAt(x, z)
    if (!c) return NaN
    if (c.sampler) {
      const h = c.sampler.heightAt(x, z)
      if (Number.isFinite(h)) return h
    }
    return c.dem?.tryDemAt(x, z) ?? NaN
  }
  const floorAt = (x: number, z: number): number => cellAt(x, z)?.dem?.groundAt(x, z) ?? -Infinity
  const roadAt = (x: number, z: number, maxM = ROAD_NEAR_M): RoadHit | null => roads.roadAt(x, z, maxM)
  const surfaceAt = (x: number, z: number): GroundSurface => {
    const hit = roads.roadAt(x, z, ROAD_NEAR_M)
    if (hit && hit.d <= STRIP_HALF_M[hit.cls]) {
      const way = roads.wayOf(hit.wayId)
      return SURFACES[roadSurfaceId(way?.surface, hit.cls, way?.k ?? '')] ?? 'asphalt'
    }
    return COVER[d.coverAt?.(x, z) ?? 0] ?? 'unknown'
  }
  const waterAt = (x: number, z: number): number | null => water.waterAt(x, z)?.level ?? null
  return {
    heightAt, roadAt, surfaceAt, waterAt, drawnAt, demAt, floorAt, cellAt, cells,
    get lookups() { return lookups },
  }
}
