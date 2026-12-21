// World v2 cell blob (job J14), CLIENT side: a decoded BlobContent back into what the cell builder reads (a DecodedTile in the
// session frame, SliceWays, the solved profiles, a blended DEM). Nothing is fetched, profiled or solved here. Points go through
// the tile frame tables (blob-frame.ts), which run the live decode's own arithmetic, so a tile-unit point lands on the same
// metres the vector-tile decoder gave it.
import { runSync } from '../shared/steps'
import type { LocalProjection } from '../shared/projection'
import { tileFraction, tileToLngLat } from '../shared/tiles'
import type { CellDem } from '../v2/cell-dem'
import type { TileId } from '../engine/tile-math'
import { DEM_NAN, QUANT, demValue, type BlobContent, type BlobLake, type BlobWay } from '../v2/cell-blob'
import type { SolvedWay } from '../v2/road-network'
import type { Footprint } from '../shared/buildings'
import type { FieldPolygon } from '../shared/fields'
import type { Place } from '../shared/towns'
import type { WorldExtra } from '../shared-scene/extras-source'
import type { DecodedTile, Lake } from '../shared-scene/mvt-decode'
import { tileFrame, RAIL_SCALE, type TileFrame } from './blob-frame'
import type { SliceWay } from './cell-data'
import type { LocalCrossing } from './extras-data'

const PLACE_CLASSES: Place['cls'][] = ['city', 'town', 'village', 'hamlet']
const PEAK_CLASSES = ['peak', 'saddle', 'volcano'] as const
const FIELD_KINDS = ['farmland', 'vineyard', 'orchard'] as const

/** Tile frames by tile key, shared by the cells of a session (each holds two tables of about 6000 numbers) */
export class FrameCache {
  private readonly frames = new Map<string, TileFrame>()
  private readonly proj: LocalProjection
  constructor(proj: LocalProjection) {
    this.proj = proj
  }

  of(tile: { z: number; x: number; y: number }): TileFrame {
    const k = `${tile.z}/${tile.x}/${tile.y}`
    let f = this.frames.get(k)
    if (!f) {
      // The oldest go first once the session has seen a lot of tiles
      if (this.frames.size >= 120) this.frames.delete(this.frames.keys().next().value as string)
      this.frames.set(k, (f = tileFrame(tile, this.proj)))
    }
    return f
  }
}

export const emptyTile = (): DecodedTile => ({ raster: new Uint8Array(0), buildings: [], waterways: [], lakes: [], roads: [], places: [], fields: [], meadows: [], brunnels: [], rails: [], churches: [], peaks: [] })

function pts(f: TileFrame, a: Int32Array, scale = 1): Array<[number, number]> {
  const out: Array<[number, number]> = new Array(a.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = [f.x(a[2 * i] / scale), f.z(a[2 * i + 1] / scale)]
  return out
}

function lakeOf(f: TileFrame, l: BlobLake): Lake {
  const t = f.tile
  return {
    rings: l.rings.map((r) => pts(f, r)),
    sea: l.sea,
    cut: l.cut.map((c) => Array.from(c, (b) => b === 1)),
    id: `${t.z}/${t.x}/${t.y}#${l.idx}`,
    ...(l.intermittent ? { intermittent: true } : {}),
  }
}

function sliceWay(w: BlobWay, proj: LocalProjection): SliceWay {
  const n = w.lng.length
  const lng = new Float64Array(n)
  const lat = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    lng[i] = w.lng[i] / 1e6
    lat[i] = w.lat[i] / 1e6
    const p = proj.toLocal(lng[i], lat[i])
    x[i] = p[0]
    z[i] = p[1]
  }
  const way: SliceWay = {
    id: w.id,
    k: w.k,
    name: w.name || undefined,
    ref: w.ref || undefined,
    surface: w.surface || undefined,
    ow: (w.ow > 0 ? 1 : w.ow < 0 ? -1 : 0) as 1 | -1 | 0,
    roundabout: w.roundabout,
    osm: Array.from(w.osm),
    lng,
    lat,
    x,
    z,
  }
  if (w.br) way.br = 1
  if (w.tu) way.tu = 1
  if (!Number.isNaN(w.layer)) way.layer = w.layer
  return way
}

/** A DEM on the blob's grid, bilinear between its points; NaN where a corner has no Terrarium */
export function blobDem(c: BlobContent, proj: LocalProjection): CellDem {
  const d = c.dem
  const share = c.meta.hiresQuarters / 4
  const coarseOk = c.meta.coarseOk
  if (!d) {
    return { demAt: () => 0, groundAt: () => 0, tryDemAt: () => NaN, hiresShare: share, coarseOk }
  }
  return gridDem(c.meta.cell, proj, d.n, d.margin, d.q, share, coarseOk)
}

/**
 * The blob's DEM function over a grid `q` of (n + 2 margin + 1)^2 quantised heights. A live cell that borders baked cells reads its
 * heights through the same function (J16), so the border they share agrees: its nodes are `fill`ed when first read (DEM_UNSET)
 */
export const DEM_UNSET = -2147483647

export function gridDem(cell: TileId, proj: LocalProjection, n: number, margin: number, q: Int32Array, share: number, coarseOk: boolean, fill?: (i: number, j: number) => number): CellDem {
  const d = { n, margin }
  const side = d.n + 2 * d.margin + 1
  const last = side - 1
  const node = (i: number, j: number): number => {
    const k = j * side + i
    const v = q[k]
    if (v !== DEM_UNSET || !fill) return v
    return (q[k] = fill(i, j))
  }
  const at = (x: number, z: number): number => {
    const [lng, lat] = proj.toLngLat(x, z)
    const { u, v } = tileFraction(lng, lat, cell)
    const gx = u * d.n + d.margin
    const gy = v * d.n + d.margin
    if (!(gx >= 0 && gy >= 0 && gx <= last && gy <= last)) return NaN
    const i = Math.min(last - 1, Math.floor(gx))
    const j = Math.min(last - 1, Math.floor(gy))
    const fx = gx - i
    const fy = gy - j
    const a = node(i, j)
    const b = node(i + 1, j)
    const e = node(i, j + 1)
    const f = node(i + 1, j + 1)
    if (a === DEM_NAN || b === DEM_NAN || e === DEM_NAN || f === DEM_NAN) return NaN
    const top = demValue(a) + (demValue(b) - demValue(a)) * fx
    const bot = demValue(e) + (demValue(f) - demValue(e)) * fx
    return top + (bot - top) * fy
  }
  const demAt = (x: number, z: number): number => {
    const h = at(x, z)
    return h === h ? h : 0
  }
  return { demAt, groundAt: demAt, tryDemAt: at, hiresShare: share, coarseOk }
}

export interface Unpacked {
  mvt: DecodedTile
  mvtOk: boolean
  mvtNear: DecodedTile[]
  rasterNear: Array<{ dx: number; dy: number; raster: Uint8Array }>
  roadsOk: boolean
  ways: SliceWay[]
  solved: Map<number, SolvedWay>
  nodes: Array<[number, number]>
  dem: CellDem
  extras: WorldExtra[]
  crossings: LocalCrossing[]
}

export function unpackCell(c: BlobContent, proj: LocalProjection, frames: FrameCache, ring0: boolean): Unpacked {
  return runSync(unpackCellSteps(c, proj, frames, ring0))
}

function* project<T, R>(values: readonly T[], convert: (v: T) => R): Generator<void, R[]> {
  const out: R[] = []
  for (let i = 0; i < values.length; i++) {
    if (i && i % 96 === 0) yield
    out.push(convert(values[i]))
  }
  return out
}

export function* unpackCellSteps(c: BlobContent, proj: LocalProjection, frames: FrameCache, ring0: boolean): Generator<void, Unpacked> {
  const cell = c.meta.cell
  const f = frames.of(cell)
  const ways = (yield* project(c.ways, (w) => sliceWay(w, proj)))
  const solved = new Map<number, SolvedWay>()
  for (let i = 0; i < c.ways.length; i++) {
    if (i && i % 512 === 0) yield
    const w = c.ways[i]
    if (w.y.length) solved.set(w.id, { raw: w.raw, y: w.y, kind: w.kind, straight: w.straight, dive: w.dive })
  }
  const nodes = (yield* project(c.nodes, (n): [number, number] => [n.id, n.y]))
  let mvt = emptyTile()
  const mvtNear: DecodedTile[] = []
  const rasterNear: Unpacked['rasterNear'] = []
  if (c.meta.mvtOk && c.raster) {
    const clipA = proj.toLocal(...tileToLngLat(cell, 0, 0, 1))
    const clipB = proj.toLocal(...tileToLngLat(cell, 1, 1, 1))
    const clip = { minX: Math.min(clipA[0], clipB[0]), maxX: Math.max(clipA[0], clipB[0]), minZ: Math.min(clipA[1], clipB[1]), maxZ: Math.max(clipA[1], clipB[1]) }
    const buildings: Footprint[] = (yield* project(c.buildings, (b) => ({
      ring: pts(f, b.ring),
      levels: b.levels / 100,
      ...(b.height >= 0 ? { height: b.height / 100 } : {}),
      ...(b.tagged ? { tagged: true } : {}),
    })))
    const fields: FieldPolygon[] = (yield* project(c.fields, (p) => ({ kind: FIELD_KINDS[p.kind] ?? 'farmland', ring: pts(f, p.ring), holes: p.holes.map((h) => pts(f, h)), clip })))
    mvt = {
      raster: c.raster.own,
      buildings,
      waterways: (yield* project(c.water.waterways, (w) => ({ points: pts(f, w.pts), width: w.width / 1000, ...(w.intermittent ? { intermittent: true } : {}) }))),
      lakes: (yield* project(c.water.lakes, (l) => lakeOf(f, l))),
      roads: [],
      places: (yield* project(c.places, (p) => ({ name: p.name, cls: PLACE_CLASSES[p.cls] ?? 'hamlet', x: f.x(p.x), z: f.z(p.y) }))),
      fields,
      meadows: [],
      brunnels: [],
      rails: (yield* project(c.rails, (r) => ({ points: pts(f, r.pts, RAIL_SCALE), narrow: r.narrow, bridge: r.bridge, tunnel: r.tunnel }))),
      churches: (yield* project(c.churches, (p) => ({ x: f.x(p.x), z: f.z(p.y), name: p.name }))),
      peaks: (yield* project(c.peaks, (p) => ({ x: f.x(p.x), z: f.z(p.y), name: p.name, ele: p.ele, cls: PEAK_CLASSES[p.cls] ?? 'peak' }))),
    }
    if (ring0) {
      for (const nr of c.raster.near) rasterNear.push({ dx: nr.dx, dy: nr.dy, raster: nr.px })
      for (const nw of c.water.near) {
        const t = emptyTile()
        const nf = frames.of({ z: cell.z, x: cell.x + nw.dx, y: cell.y + nw.dy })
        t.lakes = nw.lakes.map((l) => lakeOf(nf, l))
        mvtNear.push(t)
      }
    }
  }
  const extras: WorldExtra[] = (yield* project(c.extras, (e) => {
    const out: WorldExtra = { kind: e.kind as WorldExtra['kind'], id: e.id, tags: Object.fromEntries(e.tags) }
    if (e.point) out.point = proj.toLocal(e.point[0] / 1e7, e.point[1] / 1e7)
    else if (e.line) {
      const line: Array<[number, number]> = []
      for (let i = 0; i < e.line.length; i += 2) line.push(proj.toLocal(e.line[i] / 1e7, e.line[i + 1] / 1e7))
      out.line = line
    }
    return out
  }))
  const crossings: LocalCrossing[] = []
  for (let i = 0; i < c.crossings.length; i += 2) {
    const [x, z] = proj.toLocal(c.crossings[i] / 1e7, c.crossings[i + 1] / 1e7)
    crossings.push({ x, z })
  }
  void QUANT
  return { mvt, mvtOk: c.meta.mvtOk, mvtNear, rasterNear, roadsOk: c.meta.roadsOk, ways, solved, nodes, dem: blobDem(c, proj), extras, crossings }
}
