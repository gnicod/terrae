// World v2 cell blob (job J14), BAKE side: one cell's solved inputs (the CellData a CellDataStore assembled, the road network
// profiled over the whole corridor, the ground grids and the extras feed) into a BlobContent that cell-blob.ts encodes. The
// client side is blob-unpack.ts. Node or browser; no DOM, no three.js.
//
// Geometry goes back into the cell's own frame (tile units) by inverting the session projection, then is projected again by the
// client with the live decode's arithmetic; every inversion is checked (PACK_TOLERANCE_M), a failure throws and the bake stops.
import type { TileId } from '../engine/tile-math'
import type { LocalProjection } from '../shared/projection'
import { classAt, colourAt } from '../shared/row-runs'
import { satReference } from '../shared/sat-tint'
import { tileToLngLat } from '../shared/tiles'
import type { TintGrid } from '../shared/world-tint'
import { cellBounds, type CellBounds, type CellId } from '../v2/cells'
import {
  BAND_PX,
  DEM_NAN,
  QUANT,
  RASTER_SIDE,
  quantHeight,
  bandMask,
  demQuant,
  emptyContent,
  type BlobBuilding,
  type BlobContent,
  type BlobGroundLayer,
  type BlobLake,
  type BlobWay,
} from '../v2/cell-blob'
import { KIND_CODES } from '../v2/road-network'
import type { Lake } from '../shared-scene/mvt-decode'
import { tileFrame, PACK_TOLERANCE_M, RAIL_SCALE, type TileFrame } from './blob-frame'
import type { CellData } from './cell-data'
import type { ExtrasData } from './extras-data'
import type { GroundData } from './ground-sources'

/** Extras and crossings within this of the cell are kept (a feature near a border belongs to both cells) */
export const FEATURE_GROW_M = 60
/** Ground windows reach this far beyond the cell (the look reads a little past a border, the tint averages 3 x 3 cells) */
export const GROUND_GROW_M = 120
/** Resolution of the blended DEM: cells per cell side (256: 7-10 m), and the margin kept beyond the cell on every side, in cells (about 150 m). 128 is 0.12-0.18 m p95 off along the roads but builds 5-15 % more terrain triangles (the mesh follows the DEM roughness), so it is opt-in: --dem-n 128 --dem-margin 8 */
export const DEM_N = 256
export const DEM_MARGIN = 16
const PLACE_CLASSES = ['city', 'town', 'village', 'hamlet']
const PEAK_CLASSES = ['peak', 'saddle', 'volcano']
const FIELD_KINDS = ['farmland', 'vineyard', 'orchard']

export interface PackOptions {
  demN?: number
  demMargin?: number
  /** The ground grids of the session (the bake runs a GroundData over its fetchers); null: no ground section */
  ground?: GroundData | null
  /** The extras feed; null: none */
  extras?: ExtrasData | null
  /** The tint reference of the whole route (blob-bake-route.ts): every cell of a route carries the same one */
  satRef?: [number, number, number, number] | null
}

function check(label: string, want: number, got: number): void {
  if (!(Math.abs(want - got) <= PACK_TOLERANCE_M)) throw new Error(`blob pack: ${label} moved ${Math.abs(want - got)} m going into the tile frame and back`)
}

/** Local points to tile-unit integers, each checked by sending it back */
function toUnits(f: TileFrame, pts: ReadonlyArray<readonly [number, number]>, scale = 1): Int32Array {
  const out = new Int32Array(pts.length * 2)
  for (let i = 0; i < pts.length; i++) {
    const [px, py] = f.toTile(pts[i][0], pts[i][1])
    const a = Math.round(px * scale)
    const b = Math.round(py * scale)
    out[2 * i] = a
    out[2 * i + 1] = b
    if (scale === 1) {
      check('x', pts[i][0], f.x(a))
      check('z', pts[i][1], f.z(b))
    } else {
      // Rails: at 1/scale of a unit, about a centimetre
      if (Math.abs(pts[i][0] - f.x(a / scale)) > 0.02 || Math.abs(pts[i][1] - f.z(b / scale)) > 0.02) throw new Error('blob pack: a rail point moved over 2 cm')
    }
  }
  return out
}

function lakeOf(f: TileFrame, l: Lake): BlobLake {
  const idx = Number(l.id?.split('#')[1] ?? 0)
  return {
    idx,
    sea: l.sea,
    intermittent: l.intermittent === true,
    rings: l.rings.map((r) => toUnits(f, r)),
    cut: (l.cut ?? l.rings.map((r) => r.map(() => false))).map((c) => Uint8Array.from(c, (b) => (b ? 1 : 0))),
  }
}

/** The solved half of a way's blob entry: the profile as the network holds it after the corridor was solved */
function wayOf(data: CellData, w: CellData['graph']['ways'][number]): BlobWay {
  const sol = data.network.solvedOf(w.id)
  // The geometry the network profiled (the first slice that brought the way), not this cell's slice of it: a way that runs on into a
  // neighbouring road tile is shorter in one cell's payload, and the profile belongs to the long one
  const g = sol ? (sol.given as Partial<typeof w>) : w
  const gl = g.lng && g.lat && g.osm ? (g as { lng: ArrayLike<number>; lat: ArrayLike<number>; osm: ArrayLike<number> }) : w
  const n = gl.lng.length
  const lng = new Int32Array(n)
  const lat = new Int32Array(n)
  for (let i = 0; i < n; i++) {
    lng[i] = Math.round(gl.lng[i] * 1e6)
    lat[i] = Math.round(gl.lat[i] * 1e6)
    // The roads payload is in micro-degrees: a way whose degrees are not is a bug upstream
    if (Math.abs(lng[i] / 1e6 - gl.lng[i]) > 0 || Math.abs(lat[i] / 1e6 - gl.lat[i]) > 0) throw new Error(`blob pack: way ${w.id} has a vertex off the 1e-6 degree grid`)
  }
  const m = sol ? sol.pre.y.length : 0
  const kind = new Uint8Array(m)
  if (sol) for (let i = 0; i < m; i++) kind[i] = Math.max(0, KIND_CODES.indexOf(sol.pre.kind[i]))
  return {
    id: w.id,
    k: w.k,
    name: w.name ?? '',
    ref: w.ref ?? '',
    surface: w.surface ?? '',
    ow: w.ow,
    roundabout: w.roundabout,
    br: w.br === 1,
    tu: w.tu === 1,
    layer: typeof w.layer === 'number' ? w.layer : NaN,
    osm: Float64Array.from(gl.osm),
    lng,
    lat,
    y: sol ? Float32Array.from(sol.pre.y, quantHeight) : new Float32Array(0),
    kind,
    straight: sol ? sol.pre.straight === true : false,
    dive: sol ? sol.pre.dive === true : false,
    raw: sol ? Float32Array.from(sol.raw, quantHeight) : new Float32Array(0),
  }
}

/** The blended DEM of the cell on a regular grid: heights where Terrarium holds, DEM_NAN where it does not */
export function demOf(data: CellData, proj: LocalProjection, n: number, margin: number): { n: number; margin: number; q: Int32Array } {
  const side = n + 2 * margin + 1
  const q = new Int32Array(side * side)
  const cell: TileId = data.cell
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const [lng, lat] = tileToLngLat(cell, (i - margin) / n, (j - margin) / n, 1)
      const [x, z] = proj.toLocal(lng, lat)
      q[j * side + i] = demQuant(data.dem.tryDemAt(x, z))
    }
  }
  return { n, margin, q }
}

/** The window of a source grid the cell reads: its lng/lat box, and one cell more around it for the 3 x 3 mean */
function windowOf(g: { west: number; north: number; dLng: number; dLat: number; w: number; h: number }, box: { west: number; east: number; south: number; north: number }): { x0: number; y0: number; w: number; h: number } | null {
  const x0 = Math.max(0, Math.floor((box.west - g.west) / g.dLng) - 1)
  const x1 = Math.min(g.w - 1, Math.floor((box.east - g.west) / g.dLng) + 1)
  const y0 = Math.max(0, Math.floor((g.north - box.north) / g.dLat) - 1)
  const y1 = Math.min(g.h - 1, Math.floor((g.north - box.south) / g.dLat) + 1)
  if (x1 < x0 || y1 < y0) return null
  return { x0, y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}

/** The tint reference of a route: what ground-look.ts derives from the first grid to land, taken from the grid under the route's start */
export function routeSatRef(ground: GroundData, lng: number, lat: number): [number, number, number, number] | null {
  const grid = ground.tintGridAt(lng, lat)
  const r = grid ? satReference(grid as TintGrid, 3000) : null
  return r ? [r.chroma[0], r.chroma[1], r.chroma[2], r.lum] : null
}

function groundOf(ground: GroundData, proj: LocalProjection, b: CellBounds, satRef: PackOptions['satRef']): BlobGroundLayer[] {
  const g = GROUND_GROW_M
  const a = proj.toLngLat(b.minX - g, b.minZ - g)
  const c = proj.toLngLat(b.maxX + g, b.maxZ + g)
  const box = { west: Math.min(a[0], c[0]), east: Math.max(a[0], c[0]), south: Math.min(a[1], c[1]), north: Math.max(a[1], c[1]) }
  const out: BlobGroundLayer[] = []
  const corners: Array<[number, number]> = [[box.west, box.north], [box.east, box.north], [box.west, box.south], [box.east, box.south]]
  const kinds = [
    { kind: 1, src: ground.landcover },
    { kind: 2, src: ground.crops },
    { kind: 3, src: ground.forest },
    { kind: 4, src: ground.tint },
  ] as const
  for (const { kind, src } of kinds) {
    const seen = new Set<unknown>()
    for (const [lng, lat] of corners) {
      const grid = src.at(lng, lat) as (TintGrid & { rows: unknown; classes?: string[]; res?: number }) | undefined
      if (!grid || seen.has(grid)) continue
      seen.add(grid)
      const win = windowOf(grid, box)
      if (!win) continue
      const layer: BlobGroundLayer = { kind, west: grid.west, north: grid.north, dLng: grid.dLng, dLat: grid.dLat, ...win, res: grid.res ?? 0, classes: grid.classes ?? [], cls: null, rgb: null, satRef: null }
      if (kind === 4) {
        const rgb = new Uint16Array(win.w * win.h)
        for (let y = 0; y < win.h; y++) for (let x = 0; x < win.w; x++) {
          const v = colourAt(grid.rows as TintGrid['rows'], win.x0 + x, win.y0 + y)
          rgb[y * win.w + x] = v < 0 ? 0xffff : v
        }
        layer.rgb = rgb
        layer.satRef = satRef ?? null
      } else {
        const cls = new Uint8Array(win.w * win.h)
        for (let y = 0; y < win.h; y++) for (let x = 0; x < win.w; x++) cls[y * win.w + x] = classAt(grid.rows as never, win.x0 + x, win.y0 + y)
        layer.cls = cls
      }
      out.push(layer)
    }
  }
  return out.sort((p, q) => p.kind - q.kind || p.west - q.west || q.north - p.north)
}

/** The 1e-7 degree integer of a degree */
const E7 = (v: number) => Math.round(v * 1e7)

export function packCell(data: CellData, proj: LocalProjection, o: PackOptions = {}): BlobContent {
  const cell: CellId = data.cell
  const c = emptyContent({ z: cell.z, x: cell.x, y: cell.y })
  const frame = tileFrame(cell, proj)
  c.meta = { cell: { z: cell.z, x: cell.x, y: cell.y }, mvtOk: data.mvtOk, roadsOk: data.graph.roadsOk, coarseOk: data.dem.coarseOk, hiresQuarters: Math.round(data.dem.hiresShare * 4) }
  c.dem = demOf(data, proj, o.demN ?? DEM_N, o.demMargin ?? DEM_MARGIN)

  // The road graph slice with the solved profiles, and the junction heights of its OSM nodes
  const nodeIds = new Set<number>()
  for (const w of data.graph.ways) {
    c.ways.push(wayOf(data, w))
    for (const id of w.osm) if (id) nodeIds.add(id)
  }
  for (const id of [...nodeIds].sort((a, b) => a - b)) {
    const y = data.network.nodes.get(id)
    if (y !== undefined) c.nodes.push({ id, y: quantHeight(y) })
  }

  if (data.mvtOk) {
    const t = data.mvt
    c.raster = { own: t.raster, near: [] }
    for (const nr of [...(data.rasterNear ?? [])].sort((a, b) => a.dy - b.dy || a.dx - b.dx)) {
      const m = bandMask(nr.dx, nr.dy)
      const px = new Uint8Array(RASTER_SIDE * RASTER_SIDE)
      for (let y = m.y0; y < m.y1; y++) for (let x = m.x0; x < m.x1; x++) px[y * RASTER_SIDE + x] = nr.raster[y * RASTER_SIDE + x]
      c.raster.near.push({ dx: nr.dx, dy: nr.dy, px })
    }
    for (const b of t.buildings) {
      const lv = Math.round(b.levels * 100)
      if (Math.abs(lv / 100 - b.levels) > 1e-9) throw new Error('blob pack: building levels off the hundredths')
      const ring = toUnits(frame, b.ring)
      const item: BlobBuilding = { ring, levels: lv, height: b.height === undefined ? -1 : Math.round(b.height * 100), tagged: b.tagged === true }
      c.buildings.push(item)
    }
    for (const l of t.lakes) c.water.lakes.push(lakeOf(frame, l))
    for (const w of t.waterways) c.water.waterways.push({ pts: toUnits(frame, w.points), width: Math.round(w.width * 1000), intermittent: w.intermittent === true })
    // The neighbours' still water: their own tile frames
    const nearBy = new Map<string, { dx: number; dy: number; lakes: BlobLake[] }>()
    for (const nt of data.mvtNear ?? []) {
      for (const l of nt.lakes) {
        if (l.sea) continue
        const [z, x, y] = (l.id ?? '').split('#')[0].split('/').map(Number)
        if (!Number.isFinite(x) || z !== cell.z) continue
        const key = `${x - cell.x},${y - cell.y}`
        let e = nearBy.get(key)
        if (!e) nearBy.set(key, (e = { dx: x - cell.x, dy: y - cell.y, lakes: [] }))
        e.lakes.push(lakeOf(tileFrame({ z, x, y }, proj), l))
      }
    }
    c.water.near = [...nearBy.values()].sort((a, b) => a.dy - b.dy || a.dx - b.dx)
    for (const r of t.rails) c.rails.push({ pts: toUnits(frame, r.points, RAIL_SCALE), narrow: r.narrow, bridge: r.bridge, tunnel: r.tunnel })
    // Only the vineyards and orchards: the cell builder lays no farmland polygon (the landcover and crops grids paint it)
    for (const f of t.fields) {
      if (f.kind === 'farmland') continue
      c.fields.push({ kind: FIELD_KINDS.indexOf(f.kind), ring: toUnits(frame, f.ring), holes: f.holes.map((h) => toUnits(frame, h)) })
    }
    for (const p of t.peaks) {
      const u = toUnits(frame, [[p.x, p.z]])
      c.peaks.push({ x: u[0], y: u[1], name: p.name, ele: p.ele, cls: PEAK_CLASSES.indexOf(p.cls) })
    }
    for (const p of t.places) {
      const u = toUnits(frame, [[p.x, p.z]])
      c.places.push({ x: u[0], y: u[1], name: p.name, cls: PLACE_CLASSES.indexOf(p.cls) })
    }
    for (const p of t.churches) {
      const u = toUnits(frame, [[p.x, p.z]])
      c.churches.push({ x: u[0], y: u[1], name: p.name })
    }
  }

  const b = cellBounds(cell, proj)
  const g = FEATURE_GROW_M
  if (o.extras) {
    for (const e of o.extras.extrasIn(b.minX - g, b.minZ - g, b.maxX + g, b.maxZ + g)) {
      const tags = Object.entries(e.tags).map(([k, v]) => [k, String(v)] as [string, string])
      if (e.point) {
        const [lng, lat] = proj.toLngLat(e.point[0], e.point[1])
        c.extras.push({ kind: e.kind, id: e.id, point: [E7(lng), E7(lat)], line: null, tags })
      } else if (e.line) {
        const line = new Int32Array(e.line.length * 2)
        e.line.forEach((p, i) => {
          const [lng, lat] = proj.toLngLat(p[0], p[1])
          line[2 * i] = E7(lng)
          line[2 * i + 1] = E7(lat)
        })
        c.extras.push({ kind: e.kind, id: e.id, point: null, line, tags })
      }
    }
    const cr = o.extras.crossingsIn(b.minX - g, b.minZ - g, b.maxX + g, b.maxZ + g)
    const flat = new Int32Array(cr.length * 2)
    cr.forEach((p, i) => {
      const [lng, lat] = proj.toLngLat(p.x, p.z)
      flat[2 * i] = E7(lng)
      flat[2 * i + 1] = E7(lat)
    })
    c.crossings = flat
  }
  if (o.ground) c.ground = groundOf(o.ground, proj, b, o.satRef)
  void DEM_NAN
  void BAND_PX
  void QUANT
  return c
}
