// What one chunk of the streaming world is built from, gathered from its decoded tiles
// (tile-store.ts, mvt-decode.ts): house footprints, water, other roads, places, fields,
// bridges and tunnels, churches, plus the ground class and DEM lookups shared by all chunks.
// Runtime fetches for this preview. The plan (decision §8) bakes tiles offline instead.

import type { LocalProjection } from '../shared/projection'
import type { Footprint } from '../shared/buildings'
import type { RoadLine } from '../shared/roads'
import type { Place } from '../shared/towns'
import type { FieldPolygon } from '../shared/fields'
import type { BrunnelLine } from '../shared/structures'
import type { ChurchPoint, DecodedTile, Lake, PeakPoint, Waterway } from './mvt-decode'
import type { RailLine } from '../shared/rails'

export type { ChurchPoint, Lake, Waterway } from './mvt-decode'

export type LoadPhase = 'terrain' | 'map' | 'build'

export interface LoadProgress {
  phase: LoadPhase
  done: number
  total: number
}

/** One chunk's data (its tiles: its own ground and a margin around it) */
export interface WorldData {
  proj: LocalProjection
  /** DEM height at a local point, metres above the origin, aligned on the route's heights; null off the tiles */
  demAt: (x: number, z: number) => number | null
  /** Ground class code at a local point (GROUND_CODE / BUILDING_CODE, 0 = unknown) */
  groundAt: (x: number, z: number) => number
  /** Buildings whose middle is on this chunk's own ground */
  buildings: Footprint[]
  waterways: Waterway[]
  lakes: Lake[]
  /** Other roads (transportation layer), local metres */
  roads: RoadLine[]
  /** Named places (city, town, village, hamlet), deduplicated */
  places: Place[]
  /** Farmland, vineyards and orchards on this chunk's own ground; meadows (for grass tufts) */
  fields: FieldPolygon[]
  meadows: FieldPolygon[]
  /** Bridge and tunnel ways (any road class), for our route's stretches and the portals */
  brunnels: Array<BrunnelLine & { cls: string }>
  /** Railways from the chunk's tiles (each tile's own pieces; the chunk draws the segments on its ground) */
  rails: RailLine[]
  /** Places of worship on this chunk's own ground */
  churches: ChurchPoint[]
  /** Named peaks and saddles (OMT mountain_peak), owned by this chunk */
  peaks: PeakPoint[]
  /** The sea's level in the local frame (0 m, aligned like the DEM) */
  seaY: number
  /** False when the vector tiles didn't load: the world shows terrain only */
  osmOk: boolean
}

/**
 * A chunk's data from its decoded tiles. Things that are drawn once (houses, fields, churches)
 * go to the chunk owning their ground (`owns`); lines and places stay whole for every chunk
 * that reads them (side roads, signs, rivers are cut per chunk where they are drawn)
 */
export function chunkData(tiles: ReadonlyArray<{ tile: DecodedTile }>, base: Pick<WorldData, 'proj' | 'demAt' | 'groundAt' | 'seaY'>, owns: (x: number, z: number) => boolean): WorldData {
  const buildings: Footprint[] = []
  const waterways: Waterway[] = []
  const lakes: Lake[] = []
  const roads: RoadLine[] = []
  const places: Place[] = []
  const fields: FieldPolygon[] = []
  const meadows: FieldPolygon[] = []
  const brunnels: Array<BrunnelLine & { cls: string }> = []
  const churches: ChurchPoint[] = []
  const rails: RailLine[] = []
  const peaks: PeakPoint[] = []
  const seenHouse = new Set<string>()
  for (const { tile: d } of tiles) {
    // A small house near a tile edge sits whole in both tiles' buffers: keep one
    for (const b of d.buildings) {
      let cx = 0
      let cz = 0
      for (const [x, z] of b.ring) { cx += x; cz += z }
      cx /= b.ring.length
      cz /= b.ring.length
      const key = `${Math.round(cx)}:${Math.round(cz)}`
      if (seenHouse.has(key) || !owns(cx, cz)) continue
      seenHouse.add(key)
      buildings.push(b)
    }
    waterways.push(...d.waterways)
    lakes.push(...d.lakes)
    roads.push(...d.roads)
    for (const f of d.fields) if (owns(f.ring[0][0], f.ring[0][1])) fields.push(f)
    meadows.push(...d.meadows)
    brunnels.push(...d.brunnels)
    rails.push(...(d.rails ?? []))
    for (const ch of d.churches) if (owns(ch.x, ch.z) && !churches.some((q) => Math.hypot(q.x - ch.x, q.z - ch.z) < 15)) churches.push(ch)
    for (const pk of d.peaks ?? []) if (owns(pk.x, pk.z) && !peaks.some((q) => Math.hypot(q.x - pk.x, q.z - pk.z) < 30)) peaks.push(pk)
    // A place near a tile edge comes in both tiles: keep one per name
    for (const p of d.places) if (!places.some((q) => q.name === p.name && Math.hypot(q.x - p.x, q.z - p.z) < 300)) places.push(p)
  }
  return { ...base, buildings, waterways, lakes, roads, places, fields, meadows, brunnels, churches, rails, peaks, osmOk: tiles.length > 0 }
}

/** The minimap's lines from a tile's data (roads by class, rivers, lake outlines) */
export interface MapLines {
  major: Array<ReadonlyArray<readonly [number, number]>>
  minor: Array<ReadonlyArray<readonly [number, number]>>
  rivers: Array<ReadonlyArray<readonly [number, number]>>
  lakes: Array<ReadonlyArray<readonly [number, number]>>
}

const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary'])

export function mapLinesOf(d: Pick<WorldData, 'roads' | 'waterways' | 'lakes'>): MapLines {
  return {
    major: d.roads.filter((r) => MAJOR.has(r.cls)).map((r) => r.points),
    minor: d.roads.filter((r) => !MAJOR.has(r.cls) && r.cls !== 'path').map((r) => r.points),
    rivers: d.waterways.map((w) => w.points),
    lakes: d.lakes.map((l) => l.rings[0] ?? []),
  }
}
