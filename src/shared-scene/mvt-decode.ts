// Decoding one OpenMapTiles z14 vector tile into what the 3D world is built from: a ground
// class raster, house footprints, water, roads, places, fields, bridges and tunnels, churches.
// No DOM: it runs in the tile worker (tiles.worker.ts) or, without workers, on the main thread.

import { VectorTile, classifyRings } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import type { TileId } from '../engine/tile-math'
import type { LocalProjection } from '../shared/projection'
import { BUILDING_CODE, GROUND_CODE, GROUND_LAYER_ORDER, WATERWAY_WIDTH_M, buildingInfo, fillRings, groundOf, isStillWater } from '../shared/mvt-classes'
import { tileKey, tileToLngLat } from '../shared/tiles'
import type { Footprint } from '../shared/buildings'
import { roadSpec, type RoadLine } from '../shared/roads'
import type { Place } from '../shared/towns'
import type { FieldKind, FieldPolygon } from '../shared/fields'
import type { BrunnelLine } from '../shared/structures'
import { tileCutFlags, type WaterPiece } from '../shared/water'
import { clipToSquare, isDrawnRail, type RailLine } from '../shared/rails'

/** Pixels per side of a ground class raster (one per z14 tile, about 6.5 m a pixel at 45° N) */
export const RASTER_PX = 256

export interface Waterway {
  points: Array<[number, number]>
  width: number
  /** Tagged intermittent: a dry bed in a dry biome's dry months (wadis, outback creeks) */
  intermittent?: boolean
}

/** A piece of still water from one tile (OpenMapTiles class ocean: the sea), its tile cuts flagged */
export type Lake = WaterPiece

/** A place of worship (OpenMapTiles poi) */
export interface ChurchPoint {
  x: number
  z: number
  name: string
}

export interface DecodedTile {
  raster: Uint8Array
  buildings: Footprint[]
  waterways: Waterway[]
  lakes: Lake[]
  roads: RoadLine[]
  places: Place[]
  fields: FieldPolygon[]
  meadows: FieldPolygon[]
  brunnels: Array<BrunnelLine & { cls: string }>
  /** Railways (main lines and spurs), each cut to this tile's square */
  rails: RailLine[]
  churches: ChurchPoint[]
  /** OMT mountain_peak: peaks, volcanoes and saddles (cols) with name and elevation */
  peaks: PeakPoint[]
}

const PLACE_CLASSES = new Set(['city', 'town', 'village', 'hamlet'])
const FIELD_SUBCLASS: Record<string, FieldKind> = { farmland: 'farmland', farm: 'farmland', vineyard: 'vineyard', orchard: 'orchard', plant_nursery: 'orchard' }
const MEADOW_SUBCLASS = new Set(['meadow', 'grassland', 'grass', 'village_green', 'recreation_ground'])

/** A named high point from OMT's mountain_peak layer: a summit or a saddle (a col) */
export interface PeakPoint {
  x: number
  z: number
  name: string
  /** Metres, null when untagged */
  ele: number | null
  cls: 'peak' | 'saddle' | 'volcano'
}

export function decodeTile(buf: ArrayBuffer, tile: TileId, proj: LocalProjection): DecodedTile {
  const tk = tileKey(tile)
  const vt = new VectorTile(new PbfReader(new Uint8Array(buf)))
  const raster = new Uint8Array(RASTER_PX * RASTER_PX)
  const local = (extent: number) => (p: { x: number; y: number }): [number, number] => {
    const [lng, lat] = tileToLngLat(tile, p.x, p.y, extent)
    return proj.toLocal(lng, lat)
  }
  for (const name of GROUND_LAYER_ORDER) {
    const layer = vt.layers[name]
    if (!layer) continue
    const scale = RASTER_PX / layer.extent
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i)
      if (f.type !== 3) continue
      const g = groundOf(name, f.properties)
      if (!g) continue
      fillRings(raster, RASTER_PX, f.loadGeometry(), scale, GROUND_CODE[g])
    }
  }
  const lakes: Lake[] = []
  const water = vt.layers.water
  if (water) {
    for (let i = 0; i < water.length; i++) {
      const f = water.feature(i)
      if (f.type !== 3 || !isStillWater(f.properties)) continue
      const toL = local(water.extent)
      // Tile-cut edges are flagged: they are not shores (water.ts groups a lake's pieces)
      const intermittent = f.properties.intermittent === 1
      for (const poly of classifyRings(f.loadGeometry())) lakes.push({ rings: poly.map((ring) => ring.map(toL)), sea: f.properties.class === 'ocean', cut: poly.map((ring) => tileCutFlags(ring, water.extent)), id: `${tk}#${lakes.length}`, ...(intermittent ? { intermittent } : {}) })
    }
  }
  const buildings: Footprint[] = []
  const bl = vt.layers.building
  if (bl) {
    const scale = RASTER_PX / bl.extent
    for (let i = 0; i < bl.length; i++) {
      const f = bl.feature(i)
      if (f.type !== 3) continue
      const info = buildingInfo(f.properties)
      const geom = f.loadGeometry()
      fillRings(raster, RASTER_PX, geom, scale, BUILDING_CODE)
      if (!info) continue
      const toL = local(bl.extent)
      for (const poly of classifyRings(geom)) {
        const outer = poly[0]
        if (!outer || outer.length < 4) continue
        const ring = outer.map(toL)
        if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop()
        buildings.push({ ring, levels: info.levels, ...(info.source === 'height' ? { height: info.height } : {}), ...(info.source !== 'default' ? { tagged: true } : {}) })
      }
    }
  }
  const waterways: Waterway[] = []
  const ww = vt.layers.waterway
  if (ww) {
    for (let i = 0; i < ww.length; i++) {
      const f = ww.feature(i)
      if (f.type !== 2) continue
      const cls = typeof f.properties.class === 'string' ? f.properties.class : ''
      const width = WATERWAY_WIDTH_M[cls]
      if (!width || f.properties.brunnel === 'tunnel') continue
      const toL = local(ww.extent)
      const intermittent = f.properties.intermittent === 1
      for (const line of f.loadGeometry()) if (line.length >= 2) waterways.push({ points: line.map(toL), width, ...(intermittent ? { intermittent } : {}) })
    }
  }
  // The tile's own square (no buffer) in local metres: fields are laid only inside it
  const corners = [tileToLngLat(tile, 0, 0, 1), tileToLngLat(tile, 1, 1, 1)].map(([lng, lat]) => proj.toLocal(lng, lat))
  const clip = { minX: Math.min(corners[0][0], corners[1][0]), maxX: Math.max(corners[0][0], corners[1][0]), minZ: Math.min(corners[0][1], corners[1][1]), maxZ: Math.max(corners[0][1], corners[1][1]) }
  const fields: FieldPolygon[] = []
  const meadows: FieldPolygon[] = []
  const lc = vt.layers.landcover
  if (lc) {
    const toL = local(lc.extent)
    for (let i = 0; i < lc.length; i++) {
      const f = lc.feature(i)
      if (f.type !== 3) continue
      const sub = typeof f.properties.subclass === 'string' ? f.properties.subclass : ''
      const cls = typeof f.properties.class === 'string' ? f.properties.class : ''
      const kind = FIELD_SUBCLASS[sub] ?? (cls === 'farmland' ? 'farmland' : undefined)
      const meadow = !kind && (MEADOW_SUBCLASS.has(sub) || (cls === 'grass' && !sub))
      if (!kind && !meadow) continue
      for (const poly of classifyRings(f.loadGeometry())) {
        if (!poly[0] || poly[0].length < 4) continue
        const fp: FieldPolygon = { kind: kind ?? 'farmland', ring: poly[0].map(toL), holes: poly.slice(1).map((r) => r.map(toL)), clip }
        if (kind) fields.push(fp)
        else meadows.push(fp)
      }
    }
  }
  const roads: RoadLine[] = []
  const brunnels: Array<BrunnelLine & { cls: string }> = []
  const rails: RailLine[] = []
  const tr = vt.layers.transportation
  if (tr) {
    const toL = local(tr.extent)
    for (let i = 0; i < tr.length; i++) {
      const f = tr.feature(i)
      if (f.type !== 2) continue
      const cls = typeof f.properties.class === 'string' ? f.properties.class : ''
      const surface = typeof f.properties.surface === 'string' ? f.properties.surface : ''
      const subclass = typeof f.properties.subclass === 'string' ? f.properties.subclass : ''
      // Railways: each tile's piece cut to its own square (drawn once), bridges and tunnels kept apart
      if (isDrawnRail(cls, subclass, typeof f.properties.service === 'string' ? f.properties.service : '')) {
        for (const line of f.loadGeometry()) {
          for (const piece of clipToSquare(line, tr.extent)) rails.push({ points: piece.map(toL), narrow: subclass === 'narrow_gauge', bridge: f.properties.brunnel === 'bridge', tunnel: f.properties.brunnel === 'tunnel' })
        }
        continue
      }
      if (!roadSpec(cls, surface, false, subclass)) continue
      const brunnel = f.properties.brunnel
      if (brunnel === 'tunnel' || brunnel === 'bridge') {
        for (const line of f.loadGeometry()) if (line.length >= 2) brunnels.push({ points: line.map(toL), kind: brunnel, cls })
      }
      // Tunnels are not drawn as roads (only their portals)
      if (brunnel === 'tunnel') continue
      for (const line of f.loadGeometry()) if (line.length >= 2) roads.push({ points: line.map(toL), cls, surface, subclass, bridge: f.properties.brunnel === 'bridge', oneway: f.properties.oneway === 1 || f.properties.oneway === -1 })
    }
  }
  const places: Place[] = []
  const pl = vt.layers.place
  if (pl) {
    const toL = local(pl.extent)
    for (let i = 0; i < pl.length; i++) {
      const f = pl.feature(i)
      const cls = typeof f.properties.class === 'string' ? f.properties.class : ''
      const name = typeof f.properties.name === 'string' ? f.properties.name : ''
      if (f.type !== 1 || !PLACE_CLASSES.has(cls) || !name) continue
      const p = f.loadGeometry()[0]?.[0]
      if (!p) continue
      const [x, z] = toL(p)
      places.push({ name, cls: cls as Place['cls'], x, z })
    }
  }
  const churches: ChurchPoint[] = []
  const poi = vt.layers.poi
  if (poi) {
    const toL = local(poi.extent)
    for (let i = 0; i < poi.length; i++) {
      const f = poi.feature(i)
      if (f.type !== 1 || f.properties.class !== 'place_of_worship') continue
      const name = typeof f.properties.name === 'string' ? f.properties.name : ''
      const p = f.loadGeometry()[0]?.[0]
      if (!p) continue
      const [x, z] = toL(p)
      churches.push({ x, z, name })
    }
  }
  const peaks: PeakPoint[] = []
  const mp = vt.layers.mountain_peak
  if (mp) {
    const toL = local(mp.extent)
    for (let i = 0; i < mp.length; i++) {
      const f = mp.feature(i)
      const cls = f.properties.class
      if (f.type !== 1 || (cls !== 'peak' && cls !== 'saddle' && cls !== 'volcano')) continue
      const name = typeof f.properties.name === 'string' ? f.properties.name : ''
      const p = f.loadGeometry()[0]?.[0]
      if (!p) continue
      const [x, z] = toL(p)
      const ele = typeof f.properties.ele === 'number' ? f.properties.ele : null
      peaks.push({ x, z, name, ele, cls })
    }
  }
  return { raster, buildings, waterways, lakes, roads, places, fields, meadows, brunnels, churches, rails, peaks }
}
