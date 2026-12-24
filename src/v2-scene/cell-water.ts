// World v2 cell water (job J8): the lakes, the sea and the rivers of one cell.
//
//   sources   still water: the cell tile's MVT water polygons (lakes, ponds, reservoirs, ocean). Water the
//             tile only has in its ground raster and that no polygon or waterway explains (a river polygon,
//             a lake missing from the water layer) is vectorised from the raster mask (runs of 256 px rows, one
//             pixel about 6.5 m): `source` says which was used. Rivers: the waterway lines, as ribbons as wide
//             as the raster water around them (never narrower than the OSM class width)
//   levels    one per body for the session (lib/world-v2/water-registry.ts): the first cell to solve a body
//             decides, a river is monotone downhill along the flow
//   ground    the DEM carved under and beside the water (lib/world-v2/water-carve.ts), extra terrain vertices
//             along shores and banks so the 6 m ease has vertices to live on (planTerrain `water`)
//   surface   one merged mesh per cell (still bodies: shore points + a world snapped grid, Delaunay; river
//             ribbons), at the registry level, the v1 water material
// Copies of v1 ideas: world-chunk.ts water block (attributes, ribbon, riverFlow) and lib/world3d/water.ts
// (waterMeshSteps); v1 itself stays untouched.
import * as THREE from 'three'
import Delaunator from 'delaunator'
import { pause, stepLabel, wait, type Steps } from '../shared/steps'
import { tileFraction, tileToLngLat } from '../shared/tiles'
import { riverMesh, type SceneryWorker } from '../shared/scenery-mesh'
import type { LocalProjection } from '../shared/projection'
import { GROUND_CODE, fillRings } from '../shared/mvt-classes'
import { biomeAt } from '../shared/biome'
import { waterColour, type WaterContext } from '../shared/water-colour'
import { WATER_COLOUR_IDS } from '../shared/water-palette'
import { RASTER_PX } from '../shared-scene/mvt-decode'
import { WaterShape, percentileLevel, segmentPoints, type Pt, type WaterPieceLike } from '../v2/water-geom'
import { WaterRegistry } from '../v2/water-registry'
import { carveHeight, RIVER_BANK_M, RiverIndex, type RiverRun } from '../v2/water-carve'
import type { CellId } from '../v2/cells'
import type { CellData } from './cell-data'
import { BEACH_STRIP_M, BEACH_REACH_M, beachWeight, REFL_REACH_M, ReflGrid, isBeachShore, mottle, reflAt, reflVertex, type ReflCtx, type ReflSample } from '../v2/water-paint'

type Bounds = { minX: number; minZ: number; maxX: number; maxZ: number }

const PIECE_MS = 1.5
/** Water this far outside the cell still matters (the surface overlaps, the ground eases, rows reach) */
const GROW_M = 60
/** Extra terrain vertices along a shore: step and offsets (metres) */
const SHORE_STEP_M = 14
const SHORE_OFFSETS = [-6, -3, 0, 3, 6]
const LAKE_OFFSETS = [-20, -11, -5, -2, 0, 2, 5, 11, 20]
/** Lattice points this close to a shore / river centre line are left out */
export const SHORE_CLEAR_M = 13
/** The water surface grid (world snapped), metres */
const GRID_M = 48
/** Raster components smaller than this many pixels are not water bodies */
const MIN_COMPONENT_PX = 40
/** Waterway points stamp this radius out of the raster fallback (a river is a ribbon, not a still body) */
const WATERWAY_EXCLUDE_M = 60
const RIVER_STEP_M = 10
const MAX_HALF_M = 60
/** Extra terrain vertices per cell, at most (a coast of a hundred km is thinned) */
const MAX_EXTRA = 9000

export interface CellWaterBody {
  level: number
  sea: boolean
  shape: WaterShape
  /** P9: colour class index (WATER_COLOUR_IDS), one per lake for the session (the registry's) */
  cls: number
}

export interface CellWater {
  bodies: CellWaterBody[]
  rivers: RiverRun[]
  riverIndex: RiverIndex | null
  /** Where the still water came from: 'mvt', 'raster' (vectorised mask) or 'mvt+raster' */
  source: 'mvt' | 'raster' | 'mvt+raster' | 'rivers' | 'none'
  mvtPieces: number
  rasterPieces: number
  /** P9: intermittent water left to the ground's dry bed (water the cell did not draw), and the classes read (index -> count of bodies + rivers) */
  dryBeds: number
  classes: Record<string, number>
  extra: Float64Array
  avoid: Float64Array
  /** The DEM carved by this cell's water and the water the session knew near it at the build */
  carve(dem: number, x: number, z: number): number
  /** The signature of that known water (WaterRegistry.signatureNear) */
  known: string
  /** Has the water the session knows near the cell changed since so that it carves a watched point (watch) differently? */
  stale(): boolean
  /** The points whose carve stale() compares (the border vertices: what a neighbour shares) and the DEM there */
  watch(xz: ArrayLike<number>, n: number, dem: (x: number, z: number) => number): void
}

export interface WaterEnv {
  proj: LocalProjection
  registry: WaterRegistry
  /** P9: does the ground look at (x, z) paint water as a dry bed (a dry biome in its dry months)? Absent = never */
  dryBedAt?: (x: number, z: number) => boolean
}

/** Glacier ice within this of the water counts (v1 looks out to 10 km; v2 only holds the cell's tile and its held neighbours) */
const ICE_REACH_M = 10000
const ICE_STRIDE_PX = 8

/** Ice pixels (every ICE_STRIDE_PX) of the cell's tile and its held neighbours, x then z in session metres */
export function iceSamples(data: CellData, cell: CellId, proj: LocalProjection): Float64Array {
  const out: number[] = []
  const scan = (raster: Uint8Array, c: CellId) => {
    if (raster.length < RASTER_PX * RASTER_PX) return
    const map = tileMapper(c, proj)
    for (let y = ICE_STRIDE_PX / 2; y < RASTER_PX; y += ICE_STRIDE_PX) {
      for (let x = ICE_STRIDE_PX / 2; x < RASTER_PX; x += ICE_STRIDE_PX) {
        if (raster[y * RASTER_PX + x] !== GROUND_CODE.ice) continue
        const p = map(x / RASTER_PX, y / RASTER_PX)
        out.push(p[0], p[1])
      }
    }
  }
  if (data.mvtOk) scan(data.mvt.raster, cell)
  for (const n of data.rasterNear ?? []) scan(n.raster, { z: cell.z, x: cell.x + n.dx, y: cell.y + n.dy } as CellId)
  return Float64Array.from(out)
}

/** Km to the nearest ice sample, 0.1 km steps, null beyond ICE_REACH_M (v1 iceKm's contract) */
export function iceKmAt(ice: Float64Array, x: number, z: number): number | null {
  let best = Infinity
  for (let i = 0; i < ice.length; i += 2) best = Math.min(best, Math.hypot(ice[i] - x, ice[i + 1] - z))
  return best <= ICE_REACH_M ? Math.round(best / 100) / 10 : null
}

/** The colour class index of water at (x, z), altitude `alt` (v2 heights are true altitudes): v1's waterColour on v1's inputs */
export function waterClassIndex(proj: LocalProjection, ice: Float64Array, x: number, z: number, alt: number, kind: WaterContext['kind'], areaKm2?: number): number {
  if (kind === 'sea') return 0
  const [lng, lat] = proj.toLngLat(x, z)
  const b = biomeAt(lng, lat, alt)
  const c = waterColour({ kind, altitudeM: alt, glacierKm: iceKmAt(ice, x, z), rockClass: b.rockClass ?? null, biome: b.biome, dryness: b.dryness, areaKm2 })
  return Math.max(0, WATER_COLOUR_IDS.indexOf(c))
}

const overlaps = (b: [number, number, number, number], r: Bounds, grow: number) => !(b[0] > r.maxX + grow || b[2] < r.minX - grow || b[1] > r.maxZ + grow || b[3] < r.minZ - grow)

/** A watched point carved this much differently by the water known now: the cell is stale (create-world-v2 DRIFT_TOL_M) */
const STALE_M = 0.02
const STALE_TIGHT_M = 0.004

/** `segmentPoints` of a long shore in chunks of 150 segments, `again` letting the caller yield between them (a river bank was one 14 ms piece) */
function* shorePoints(segs: ReturnType<WaterShape['shoreSegs']>, step: number, again: () => Steps<void>): Steps<ReturnType<typeof segmentPoints>> {
  const out: ReturnType<typeof segmentPoints> = []
  for (let k = 0; k < segs.length; k += 150) {
    for (const p of segmentPoints(segs.slice(k, k + 150), step)) out.push(p)
    yield* again()
  }
  return out
}

function boxOfRings(rings: ReadonlyArray<ReadonlyArray<Pt>>): [number, number, number, number] {
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const r of rings) {
    for (const p of r) {
      if (p[0] < minX) minX = p[0]
      if (p[0] > maxX) maxX = p[0]
      if (p[1] < minZ) minZ = p[1]
      if (p[1] > maxZ) maxZ = p[1]
    }
  }
  return [minX, minZ, maxX, maxZ]
}

/**
 * The raster's ground code at a session point: the cell's tile, else the held neighbour's (J13: two cells measure a river's
 * width at their shared border from the same pixels, so its trough and the ground beside it agree; 0 where no raster is held)
 */
export function rasterCodeAt(raster: Uint8Array, cell: CellId, proj: LocalProjection, x: number, z: number, near?: ReadonlyArray<{ dx: number; dy: number; raster: Uint8Array }>): number {
  const [lng, lat] = proj.toLngLat(x, z)
  const { u, v } = tileFraction(lng, lat, cell)
  if (u >= 0 && u < 1 && v >= 0 && v < 1) return raster[Math.floor(v * RASTER_PX) * RASTER_PX + Math.floor(u * RASTER_PX)]
  if (!near) return 0
  const dx = Math.floor(u)
  const dy = Math.floor(v)
  const n = near.find((e) => e.dx === dx && e.dy === dy)
  if (!n || n.raster.length < RASTER_PX * RASTER_PX) return 0
  return n.raster[Math.min(RASTER_PX - 1, Math.floor((v - dy) * RASTER_PX)) * RASTER_PX + Math.min(RASTER_PX - 1, Math.floor((u - dx) * RASTER_PX))]
}

/** Pixel corner (u, v in 0..1 of the tile) to session metres, bilinear between the tile's four corners */
function tileMapper(cell: CellId, proj: LocalProjection): (u: number, v: number) => Pt {
  const c = [
    proj.toLocal(...tileToLngLat(cell, 0, 0, 1)),
    proj.toLocal(...tileToLngLat(cell, 1, 0, 1)),
    proj.toLocal(...tileToLngLat(cell, 0, 1, 1)),
    proj.toLocal(...tileToLngLat(cell, 1, 1, 1)),
  ]
  return (u, v) => [
    (1 - v) * ((1 - u) * c[0][0] + u * c[1][0]) + v * ((1 - u) * c[2][0] + u * c[3][0]),
    (1 - v) * ((1 - u) * c[0][1] + u * c[1][1]) + v * ((1 - u) * c[2][1] + u * c[3][1]),
  ]
}

/**
 * The water of the raster that no MVT lake and no waterway explains, as pieces: 4-connected components of the
 * mask, each a union of row runs (one ring per run; an edge between two water pixels of the component is
 * flagged as a cut, not a shore). Pure; the caller yields between components through the steps
 */
export function* rasterPieces(raster: Uint8Array, cell: CellId, proj: LocalProjection, lakes: ReadonlyArray<{ rings: Pt[][] }> | null, waterways: ReadonlyArray<{ points: Pt[]; width: number; intermittent?: boolean }>): Steps<Array<WaterPieceLike & { id: string }>> {
  const W = RASTER_PX
  if (raster.length < W * W) return []
  const map = tileMapper(cell, proj)
  const a = map(0, 0)
  const b = map(1, 0)
  const pxM = Math.hypot(b[0] - a[0], b[1] - a[1]) / W
  stepLabel.now = 'water mask'
  const mask = new Uint8Array(W * W)
  let count = 0
  for (let i = 0; i < mask.length; i++) {
    if (raster[i] === GROUND_CODE.water) {
      mask[i] = 1
      count++
    }
  }
  if (count < MIN_COMPONENT_PX) return []
  yield
  stepLabel.now = 'water exclude'
  // Out: pixels near a waterway (river water)
  const reach = Math.ceil(WATERWAY_EXCLUDE_M / pxM)
  const inv = (x: number, z: number): [number, number] => {
    const [lng, lat] = proj.toLngLat(x, z)
    const { u, v } = tileFraction(lng, lat, cell)
    return [u * W, v * W]
  }
  // Out: pixels inside a lake polygon (the polygons are filled into a mask in pixel space: no per-pixel tests)
  if (lakes && lakes.length) {
    const lakeMask = new Uint8Array(W * W)
    let n = 0
    for (const l of lakes) {
      fillRings(lakeMask, W, l.rings.map((r) => r.map((p) => { const [x, y] = inv(p[0], p[1]); return { x, y } })), 1, 1)
      if (pause(++n, 8)) yield
    }
    for (let i = 0; i < mask.length; i++) if (lakeMask[i]) mask[i] = 0
  }
  for (const ww of waterways) {
    for (let q = 0; q < ww.points.length; q++) {
      const p = ww.points[q]
      const steps = q === 0 ? 1 : Math.max(1, Math.ceil(Math.hypot(p[0] - ww.points[q - 1][0], p[1] - ww.points[q - 1][1]) / (pxM * 3)))
      for (let s = 1; s <= steps; s++) {
        const o = q === 0 ? p : ww.points[q - 1]
        const t = s / steps
        const [fx, fz] = inv(q === 0 ? p[0] : o[0] + (p[0] - o[0]) * t, q === 0 ? p[1] : o[1] + (p[1] - o[1]) * t)
        const cx = Math.floor(fx)
        const cy = Math.floor(fz)
        for (let dy = -reach; dy <= reach; dy++) {
          const yy = cy + dy
          if (yy < 0 || yy >= W) continue
          for (let dx = -reach; dx <= reach; dx++) {
            const xx = cx + dx
            if (xx >= 0 && xx < W && dx * dx + dy * dy <= reach * reach) mask[yy * W + xx] = 0
          }
        }
      }
    }
  }
  yield
  // Components
  stepLabel.now = 'water comps'
  const comp = new Int32Array(W * W).fill(-1)
  const stack = new Int32Array(W * W)
  const sizes: number[] = []
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || comp[i] >= 0) continue
    const id = sizes.length
    let sp = 0
    let size = 0
    stack[sp++] = i
    comp[i] = id
    while (sp) {
      const j = stack[--sp]
      size++
      const x = j % W
      const y = (j - x) / W
      if (x > 0 && mask[j - 1] && comp[j - 1] < 0) {
        comp[j - 1] = id
        stack[sp++] = j - 1
      }
      if (x < W - 1 && mask[j + 1] && comp[j + 1] < 0) {
        comp[j + 1] = id
        stack[sp++] = j + 1
      }
      if (y > 0 && mask[j - W] && comp[j - W] < 0) {
        comp[j - W] = id
        stack[sp++] = j - W
      }
      if (y < W - 1 && mask[j + W] && comp[j + W] < 0) {
        comp[j + W] = id
        stack[sp++] = j + W
      }
    }
    sizes.push(size)
    if (pause(sizes.length, 8)) yield
  }
  yield
  stepLabel.now = 'water rings'
  const out: Array<WaterPieceLike & { id: string }> = []
  // A tile keeps a buffer past its square: a run on the tile's edge reaches 2 px past it, so a point on the border is inside from both tiles
  const U = (v: number) => (v === 0 ? -2 : v === W ? W + 2 : v) / W
  const keep = sizes.map((s) => s >= MIN_COMPONENT_PX)
  const rings: Pt[][][] = sizes.map(() => [])
  const cuts: boolean[][][] = sizes.map(() => [])
  for (let y = 0; y < W; y++) {
    if (pause(y, 16)) yield
    let x = 0
    while (x < W) {
      const id = comp[y * W + x]
      if (id < 0 || !keep[id]) {
        x++
        continue
      }
      let x1 = x
      while (x1 + 1 < W && comp[y * W + x1 + 1] === id) x1++
      // Ring: top edge west to east, east side down, bottom edge east to west, west side up. Top and bottom
      // are split where the pixel across is the same component (a cut) or not (a shore)
      const pts: Pt[] = []
      const cut: boolean[] = []
      const across = (px: number, py: number) => py < 0 || py >= W || comp[py * W + px] === id
      const edge = (from: number, to: number, ey: number, across_y: number) => {
        const dir = to >= from ? 1 : -1
        let start = from
        let state = across(dir > 0 ? from : from - 1, across_y)
        for (let k = from; k !== to; k += dir) {
          const px = dir > 0 ? k : k - 1
          const st = across(px, across_y)
          if (st !== state) {
            pts.push(map(U(start), U(ey)))
            cut.push(state)
            start = k
            state = st
          }
        }
        pts.push(map(U(start), U(ey)))
        cut.push(state)
      }
      edge(x, x1 + 1, y, y - 1)
      // East side
      pts.push(map(U((x1 + 1)), U(y)))
      cut.push(x1 === W - 1)
      edge(x1 + 1, x, y + 1, y + 1)
      pts.push(map(U(x), U((y + 1))))
      cut.push(x === 0)
      rings[id].push(pts)
      cuts[id].push(cut)
      x = x1 + 1
    }
  }
  const tk = `${cell.z}/${cell.x}/${cell.y}`
  sizes.forEach((_, id) => {
    if (keep[id] && rings[id].length) out.push({ rings: rings[id], cut: cuts[id], id: `r${tk}#${id}` })
  })
  return out
}

/** Resample a polyline every <= step metres */
function resample(pts: ReadonlyArray<Pt>, step: number): Pt[] {
  const out: Pt[] = []
  for (let q = 0; q < pts.length; q++) {
    if (q === 0) {
      out.push([pts[0][0], pts[0][1]])
      continue
    }
    const a = pts[q - 1]
    const b = pts[q]
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step))
    for (let s = 1; s <= n; s++) out.push([a[0] + ((b[0] - a[0]) * s) / n, a[1] + ((b[1] - a[1]) * s) / n])
  }
  return out
}

/** Smooth a series with a 3-tap box, `rounds` times */
function box3(v: number[], rounds: number): number[] {
  let cur = v.slice()
  for (let r = 0; r < rounds; r++) {
    const next = cur.slice()
    for (let i = 0; i < cur.length; i++) next[i] = (cur[Math.max(0, i - 1)] + cur[i] + cur[Math.min(cur.length - 1, i + 1)]) / 3
    cur = next
  }
  return cur
}

/**
 * The water of a cell: pieces and rivers, their levels from the session registry (the first cell to meet a body
 * solves it), the terrain vertices and carve that go with them. Returns null when the cell has no water at all
 */
export function* prepareWater(data: CellData, cell: CellId, bounds: Bounds, env: WaterEnv): Steps<CellWater | null> {
  const { proj, registry } = env
  const dem = data.dem
  const mvt = data.mvtOk ? data.mvt : null
  if (!mvt) return null
  let mark = performance.now()
  const tick = function* () {
    if (performance.now() - mark > PIECE_MS) {
      yield
      mark = performance.now()
    }
  }

  // --- still water pieces: the tile's polygons, then what only the raster knows
  stepLabel.now = 'water raster'
  type Piece = WaterPieceLike & { id: string }
  const pieces: Piece[] = []
  let mvtPieces = 0
  let dryBeds = 0
  // P9: a dry biome's dry months turn water into a bed (v1 dryBed): the ground look paints it, no surface and no carve here
  const dryRing = (rings: ReadonlyArray<ReadonlyArray<Pt>>) => !!env.dryBedAt && !!rings[0]?.length && env.dryBedAt(rings[0][0][0], rings[0][0][1])
  for (const l of mvt.lakes) {
    if (!overlaps(boxOfRings(l.rings), bounds, GROW_M)) continue
    if (l.intermittent && !l.sea && dryRing(l.rings)) {
      dryBeds++
      continue
    }
    pieces.push({ rings: l.rings, cut: l.cut, sea: l.sea, id: l.id ?? `m${cell.z}/${cell.x}/${cell.y}#${pieces.length}` })
    mvtPieces++
  }
  const fromRaster = yield* rasterPieces(mvt.raster, cell, proj, mvt.lakes.length ? mvt.lakes : null, mvt.waterways)
  let rasterCount = 0
  for (const p of fromRaster) {
    if (!overlaps(boxOfRings(p.rings), bounds, GROW_M)) continue
    // Raster-only water in a dry-bed place is the bed the ground paints (v1 draws no water without a polygon or a waterway)
    if (dryRing(p.rings)) {
      dryBeds++
      continue
    }
    pieces.push(p)
    rasterCount++
  }

  // --- levels, bodies
  stepLabel.now = 'water levels'
  // The neighbours' water polygons, to link this cell's lakes to the rest of theirs
  const links = (data.mvtNear ?? []).flatMap((t) => t.lakes.filter((l) => !l.sea))
  const byBody = new Map<number, { level: number; sea: boolean; pieces: Piece[]; id: number }>()
  for (const p of pieces) {
    yield* tick()
    const shape = new WaterShape([p])
    const solve = (): number | null => {
      const h: number[] = []
      const pts = segmentPoints(shape.shoreSegs(), 20)
      const stride = Math.max(1, Math.floor(pts.length / 240))
      for (let k = 0; k < pts.length; k += stride) {
        // The base DEM stands in where the fine tiles are not there yet: a body must not wait for them
        // (a neighbour would carve it, this cell would not)
        const v = dem.tryDemAt(pts[k].x, pts[k].z)
        h.push(Number.isFinite(v) ? v : dem.groundAt(pts[k].x, pts[k].z))
      }
      if (h.length < 4) {
        // No usable shore (all tile cuts, or no DEM there yet): the surface itself, inside the piece
        for (let i = 0; i < 12; i++) {
          for (let j = 0; j < 12; j++) {
            const x = shape.minX + ((shape.maxX - shape.minX) * (i + 0.5)) / 12
            const z = shape.minZ + ((shape.maxZ - shape.minZ) * (j + 0.5)) / 12
            if (!shape.inside(x, z)) continue
            const v = dem.tryDemAt(x, z)
            h.push(Number.isFinite(v) ? v : dem.groundAt(x, z))
          }
        }
      }
      return h.length >= 4 ? percentileLevel(h) : null
    }
    const r = registry.lake([p], p.sea ? 'sea' : 'lake', solve, links)
    if (!r) continue
    let g = byBody.get(r.body)
    if (!g) byBody.set(r.body, (g = { level: r.level, sea: !!p.sea, pieces: [], id: r.body }))
    g.pieces.push(p)
  }
  const bodies: CellWaterBody[] = []
  // P9 colour classes: v1's waterColour on the ice this cell's tiles show; a lake keeps the class its first cell gave it
  let iceCache: Float64Array | null = null
  const ice = () => (iceCache ??= iceSamples(data, cell, proj))
  const classes: Record<string, number> = {}
  const count = (c: number) => {
    const id = WATER_COLOUR_IDS[c]
    classes[id] = (classes[id] ?? 0) + 1
  }
  for (const g of byBody.values()) {
    const shape = new WaterShape(g.pieces)
    const cls = g.sea
      ? 0
      : registry.bodyColour(g.id, (box) => {
          const w = Math.max(shape.maxX - shape.minX, box ? box[2] - box[0] : 0)
          const d = Math.max(shape.maxZ - shape.minZ, box ? box[3] - box[1] : 0)
          return waterClassIndex(proj, ice(), (shape.minX + shape.maxX) / 2, (shape.minZ + shape.maxZ) / 2, g.level, 'lake', (w * d * 0.6) / 1e6)
        })
    count(cls)
    bodies.push({ level: g.level, sea: g.sea, shape, cls })
    yield* tick()
  }

  // --- rivers
  stepLabel.now = 'water rivers'
  const rivers: RiverRun[] = []
  const stillAt = (x: number, z: number) => bodies.some((b) => b.shape.inside(x, z)) || registry.waterAt(x, z, true)?.still === true
  const raster = mvt.raster
  const grown = { minX: bounds.minX - GROW_M, minZ: bounds.minZ - GROW_M, maxX: bounds.maxX + GROW_M, maxZ: bounds.maxZ + GROW_M }
  for (const ww of mvt.waterways) {
    yield* tick()
    if (!overlaps(boxOfRings([ww.points]), bounds, GROW_M)) continue
    if (ww.intermittent && env.dryBedAt && env.dryBedAt(ww.points[0][0], ww.points[0][1])) {
      dryBeds++
      continue
    }
    const dense = resample(ww.points, RIVER_STEP_M)
    // Split where the line runs into still water
    const runs: Pt[][] = []
    let cur: Pt[] = []
    let scanned = 0
    for (const p of dense) {
      if (pause(++scanned, 64)) yield* tick()
      if (stillAt(p[0], p[1])) {
        if (cur.length) runs.push(cur)
        cur = []
      } else cur.push(p)
    }
    if (cur.length) runs.push(cur)
    for (const run of runs) {
      if (run.length < 3) continue
      yield* tick()
      const raw: number[] = []
      for (const p of run) {
        if (pause(raw.length, 64)) yield* tick()
        const v = dem.tryDemAt(p[0], p[1])
        raw.push(Number.isFinite(v) ? v : dem.groundAt(p[0], p[1]))
      }
      // Half width: as wide as the raster water around it, never under the class width
      const base = ww.width / 2
      const half: number[] = []
      for (let i = 0; i < run.length; i++) {
        if (pause(i, 32)) yield* tick()
        const p = run[i]
        const a = run[Math.max(0, i - 1)]
        const b = run[Math.min(run.length - 1, i + 1)]
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1
        const nx = -(b[1] - a[1]) / l
        const nz = (b[0] - a[0]) / l
        const reach = (sign: number) => {
          let ext = 0
          for (let d = 3; d <= MAX_HALF_M; d += 3) {
            if (rasterCodeAt(raster, cell, proj, p[0] + sign * nx * d, p[1] + sign * nz * d, data.rasterNear) === GROUND_CODE.water) ext = d
            else break
          }
          return ext
        }
        const l1 = reach(1)
        const l2 = reach(-1)
        half.push(Math.max(base, l1 > 0 && l2 > 0 ? (l1 + l2) / 2 : Math.min(l1, l2)))
      }
      const smoothHalf = box3(half, 2).map((h) => Math.max(base, Math.min(MAX_HALF_M, h)))
      const levels = registry.river(run, raw, smoothHalf, !!ww.intermittent)
      // In flow order (downhill along the array), whichever way OSM drew it
      const order = levels[0] >= levels[levels.length - 1] ? run.map((_, i) => i) : run.map((_, i) => run.length - 1 - i)
      // Keep the stretches near the cell as runs of their own
      let part: number[] = []
      const flush = () => {
        if (part.length >= 2) {
          rivers.push({
            x: Float64Array.from(part.map((k) => run[k][0])),
            z: Float64Array.from(part.map((k) => run[k][1])),
            level: Float32Array.from(part.map((k) => levels[k])),
            half: Float32Array.from(part.map((k) => smoothHalf[k])),
            cls: waterClassIndex(proj, ice(), run[part[part.length >> 1]][0], run[part[part.length >> 1]][1], levels[part[part.length >> 1]], ww.width >= 8 ? 'river' : 'stream'),
          })
          count(rivers[rivers.length - 1].cls ?? 0)
        }
        part = []
      }
      for (const k of order) {
        const p = run[k]
        if (p[0] >= grown.minX && p[0] <= grown.maxX && p[1] >= grown.minZ && p[1] <= grown.maxZ) part.push(k)
        else flush()
      }
      flush()
    }
  }
  // J13b seams: the water the session knows near the cell (the neighbours' pieces and river lines) carves it too, so a border
  // vertex both cells share is carved alike; `known` tells the world when that water changed after the build
  const reach = MAX_HALF_M + RIVER_BANK_M
  const near = registry.carveSourcesNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, reach)
  const ownPieces = new Set<WaterPieceLike>(pieces)
  const others = near.pieces.filter((q) => !q.src || !ownPieces.has(q.src))
  const staleM = data.tightSeams ? STALE_TIGHT_M : STALE_M
  const known = registry.signatureNear(bounds.minX - reach, bounds.minZ - reach, bounds.maxX + reach, bounds.maxZ + reach)
  if (!bodies.length && !rivers.length && !others.length && !near.runs.length) return null
  // The river index and every shore are their own pieces: this step was one 20-25 ms piece at Alpe and Paris (J12)
  yield
  mark = performance.now()
  const riverIndex = rivers.length ? new RiverIndex(rivers) : null
  // The carve reads the registry only (first solve wins there, this cell's own water included): a cell's own run of a river is
  // as wide as its tile's raster says, its neighbour's from another tile, so own + registry carved the shared border two ways
  const carveRivers = near.runs.length ? new RiverIndex(near.runs) : null
  yield* tick()

  // --- terrain vertices and lattice clearances
  stepLabel.now = 'water vertices'
  const extra: number[] = []
  const avoid: number[] = []
  let points = 0
  for (const b of bodies) {
    const all = b.shape.shoreSegs()
    yield* tick()
    const segs = all.filter((s) => overlaps([Math.min(s.ax, s.bx), Math.min(s.az, s.bz), Math.max(s.ax, s.bx), Math.max(s.az, s.bz)], bounds, 20))
    yield* tick()
    let len = 0
    for (const s of segs) len += Math.hypot(s.bx - s.ax, s.bz - s.az)
    // A very long shore in one cell is thinned to stay inside the vertex budget
    const offsets = b.sea ? SHORE_OFFSETS : LAKE_OFFSETS
    const step = Math.max(SHORE_STEP_M, (len * offsets.length) / (MAX_EXTRA / 2))
    for (const p of yield* shorePoints(segs, step, tick)) {
      for (const o of offsets) extra.push(p.x + p.nx * o, p.z + p.nz * o)
      if (pause(++points, 250)) yield* tick()
    }
    for (const s of segs) avoid.push(s.ax, s.az, s.bx, s.bz)
    yield* tick()
  }
  for (const r of rivers) {
    const wide = r.half[0] * 2 >= 8
    const stride = wide ? 1 : 2
    for (let i = 0; i < r.x.length; i += stride) {
      if (pause(++points, 250)) yield* tick()
      const a = Math.max(0, i - 1)
      const c = Math.min(r.x.length - 1, i + 1)
      const l = Math.hypot(r.x[c] - r.x[a], r.z[c] - r.z[a]) || 1
      const nx = -(r.z[c] - r.z[a]) / l
      const nz = (r.x[c] - r.x[a]) / l
      const h = r.half[i]
      const offs = wide ? [0, h * 0.5, h, h + 2.5, h + 5.5] : [0, h + 3]
      for (const o of offs) {
        extra.push(r.x[i] + nx * o, r.z[i] + nz * o)
        if (o > 0) extra.push(r.x[i] - nx * o, r.z[i] - nz * o)
      }
      if (i + 1 < r.x.length) avoid.push(r.x[i], r.z[i], r.x[i + 1], r.z[i + 1])
    }
    yield* tick()
  }
  if (extra.length > MAX_EXTRA * 2) extra.length = MAX_EXTRA * 2
  // Bodies: this cell's own (a piece whose OSM id another tile registered first is not stored again, and that tile's clip of it
  // may stop short of this cell) and every piece the registry knows; one body has one level, so both cells carve a border alike
  const carveBodies = [...bodies.map((b) => ({ level: b.level, shape: b.shape, sea: b.sea })), ...others.map((q) => ({ level: q.level, shape: q.shape, sea: !q.src }))]
  let seen = known
  let changed = false
  let watched: { xz: Float64Array; n: number; dem: Float32Array; carved: Float32Array } | null = null
  const source: CellWater['source'] = bodies.length ? (mvtPieces && rasterCount ? 'mvt+raster' : rasterCount ? 'raster' : 'mvt') : rivers.length ? 'rivers' : 'none'
  return {
    bodies,
    rivers,
    riverIndex,
    source,
    mvtPieces,
    rasterPieces: rasterCount,
    dryBeds,
    classes,
    extra: Float64Array.from(extra),
    avoid: Float64Array.from(avoid),
    carve: (d, x, z) => carveHeight(d, x, z, carveBodies, carveRivers),
    known,
    // A new signature alone is not a change: a neighbour registering its own river far from the border moves no shared vertex.
    // The carve is made again from what the registry knows now and read at the watched points; the same heights: still fresh
    stale: () => {
      const sig = registry.signatureNear(bounds.minX - reach, bounds.minZ - reach, bounds.maxX + reach, bounds.maxZ + reach)
      if (sig === seen) return changed
      seen = sig
      if (!watched) return (changed = true)
      const now = registry.carveSourcesNear(bounds.minX, bounds.minZ, bounds.maxX, bounds.maxZ, reach)
      const nb = [...bodies.map((b) => ({ level: b.level, shape: b.shape, sea: b.sea })), ...now.pieces.filter((q) => !q.src || !ownPieces.has(q.src)).map((q) => ({ level: q.level, shape: q.shape, sea: !q.src }))]
      const nr = now.runs.length ? new RiverIndex(now.runs) : null
      const w = watched
      for (let i = 0; i < w.n; i++) {
        if (Math.abs(carveHeight(w.dem[i], w.xz[2 * i], w.xz[2 * i + 1], nb, nr) - w.carved[i]) > staleM) return (changed = true)
      }
      return (changed = false)
    },
    watch: (xz, n, demAt) => {
      const dem = new Float32Array(n)
      const carved = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        dem[i] = demAt(xz[2 * i], xz[2 * i + 1])
        carved[i] = carveHeight(dem[i], xz[2 * i], xz[2 * i + 1], carveBodies, carveRivers)
      }
      watched = { xz: Float64Array.from({ length: 2 * n }, (_, k) => xz[k]), n, dem, carved }
    },
  }
}

/** S3 (water-paint.ts): what the water surface carries beyond today's attributes: wRefl per vertex and the beach strips of the sea shore */
export interface WaterPaintEnv {
  data: CellData
  cell: CellId
  proj: LocalProjection
  /** Distance (m) from a point to the nearest drawn road's edge; the beach strip stops short of it */
  roadDist?: (x: number, z: number) => number
  /** The beach colour (linear) of the ground here, shingle or sand by the place's rock; absent: no beach strips */
  beachColour?: (out: THREE.Color, x: number, z: number) => void
}

export interface WaterGeometry {
  geometry: THREE.BufferGeometry
  tris: number
  verts: number
  /** S3: shore samples with a reflection, beach strip quads (for the review harness) */
  paint?: { refl: number; band: number; beachQuads: number }
}

/**
 * S3: per terrain vertex, how much of a beach it is (water-paint.ts beachWeight): within 25 m of a sea shore, on ground that rises under 6 %
 * from the waterline. null when no vertex qualifies. `xz` the plan's x, z pairs and `pos` the shape's xyz triples
 */
export function* beachWeights(cw: CellWater, xz: ArrayLike<number>, pos: ArrayLike<number>, n: number): Steps<Float32Array | null> {
  const seas = cw.bodies.filter((b) => b.sea)
  if (!seas.length) return null
  const out = new Float32Array(n)
  let any = false
  let mark = performance.now()
  for (let i = 0; i < n; i++) {
    if (pause(i, 128) && performance.now() - mark > PIECE_MS) {
      yield
      mark = performance.now()
    }
    const x = xz[2 * i]
    const z = xz[2 * i + 1]
    const y = pos[3 * i + 1]
    for (const b of seas) {
      const rise = y - b.level
      if (rise > 3 || rise < -1.5) continue
      const sh = b.shape
      if (x < sh.minX - BEACH_REACH_M || x > sh.maxX + BEACH_REACH_M || z < sh.minZ - BEACH_REACH_M || z > sh.maxZ + BEACH_REACH_M) continue
      const d = sh.shoreDist(x, z, BEACH_REACH_M)
      if (!Number.isFinite(d) || sh.inside(x, z)) continue
      const w = beachWeight(d, rise)
      if (w > out[i]) out[i] = w
    }
    if (out[i] > 0.004) any = true
  }
  return any ? out : null
}

const pointInRing = (ring: ReadonlyArray<[number, number]>, x: number, z: number): boolean => {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]
    const [xj, zj] = ring[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

/** The cell's tile context for the reflection samples: terrain, houses (tile footprints near the water) and the raster's ground codes */
function reflContext(env: WaterPaintEnv, level: number, bounds: Bounds): ReflCtx {
  const { data, cell, proj } = env
  const g = REFL_REACH_M + 20
  const houses = (data.mvtOk ? data.mvt.buildings : [])
    .map((b) => {
      let minX = Infinity
      let minZ = Infinity
      let maxX = -Infinity
      let maxZ = -Infinity
      for (const p of b.ring) {
        if (p[0] < minX) minX = p[0]
        if (p[0] > maxX) maxX = p[0]
        if (p[1] < minZ) minZ = p[1]
        if (p[1] > maxZ) maxZ = p[1]
      }
      return { ring: b.ring, minX, minZ, maxX, maxZ, h: b.height ?? b.levels * 3.2 }
    })
    .filter((b) => !(b.minX > bounds.maxX + g || b.maxX < bounds.minX - g || b.minZ > bounds.maxZ + g || b.maxZ < bounds.minZ - g))
  const raster = data.mvtOk ? data.mvt.raster : new Uint8Array(0)
  return {
    level,
    ground: (x, z) => data.dem.groundAt(x, z),
    building: (x, z) => {
      for (const b of houses) if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ && pointInRing(b.ring, x, z)) return b.h
      return 0
    },
    code: (x, z) => (raster.length >= RASTER_PX * RASTER_PX ? rasterCodeAt(raster, cell, proj, x, z, data.rasterNear) : -1),
    woodCode: GROUND_CODE.wood,
    rockCode: GROUND_CODE.rock,
    iceCode: GROUND_CODE.ice,
  }
}

/**
 * The cell's water surface as one geometry: still bodies (shore points + a world snapped grid + the cell border,
 * Delaunay, triangles kept by their centroid) at their level, river ribbons (left, centre, right per point).
 * `ground(x, z)` is the carved terrain height, for the depth the shader tints by
 */
export function* waterGeometry(cw: CellWater, bounds: Bounds, ground: (x: number, z: number) => number, paint?: WaterPaintEnv, worker?: SceneryWorker): Steps<WaterGeometry | null> {
  stepLabel.now = 'water surface'
  const P: number[] = []
  const D: number[] = []
  const S: number[] = []
  const W: number[] = []
  const F: number[] = []
  const C: number[] = []
  const I: number[] = []
  const R: number[] = []
  const stats = { refl: 0, band: 0, beachQuads: 0 }
  let mark = performance.now()
  const slice = function* () {
    if (performance.now() - mark > PIECE_MS) {
      yield
      mark = performance.now()
    }
  }
  const M = 6
  const inCell = (x: number, z: number) => x >= bounds.minX - M && x <= bounds.maxX + M && z >= bounds.minZ - M && z <= bounds.maxZ + M
  for (const b of cw.bodies) {
    const sh = b.shape
    if (sh.maxX < bounds.minX - M || sh.minX > bounds.maxX + M || sh.maxZ < bounds.minZ - M || sh.minZ > bounds.maxZ + M) continue
    const pts: Pt[] = []
    const shore = sh.shoreSegs()
    yield* slice()
    let sp = 0
    const sps = yield* shorePoints(shore, SHORE_STEP_M, slice)
    for (const p of sps) {
      if (inCell(p.x, p.z)) {
        pts.push([p.x, p.z])
        // The 48 m grid misses narrow inlets. Give the lake shader a
        // measured shallow shelf between the bank and the first grid row.
        if (!b.sea) {
          const offset = sh.inside(p.x + p.nx * 3, p.z + p.nz * 3) ? 8 : -8
          const x = p.x + offset * p.nx, z = p.z + offset * p.nz
          if (inCell(x, z) && sh.inside(x, z) && sh.shoreDist(x, z, 4) >= 4) pts.push([x, z])
        }
      }
      if (pause(++sp, 400)) yield* slice()
    }
    // S3: the land across each shore point near the cell (the reflection) and the beach strip nodes of a sea shore
    let grid: ReflGrid | null = null
    const nodes: Array<{ p: (typeof sps)[number]; lx: number; lz: number; ok: boolean; e: number; col: THREE.Color } | null> = []
    if (paint) {
      const ctx = reflContext(paint, b.level, bounds)
      const R0 = REFL_REACH_M
      const samples: ReflSample[] = []
      const strip = !!b.sea && !!paint.beachColour
      let k2 = 0
      for (const p of sps) {
        if (p.x < bounds.minX - R0 || p.x > bounds.maxX + R0 || p.z < bounds.minZ - R0 || p.z > bounds.maxZ + R0) {
          if (strip) nodes.push(null)
          continue
        }
        const sgn = sh.inside(p.x + p.nx * 3, p.z + p.nz * 3) ? -1 : 1
        const lx = p.nx * sgn
        const lz = p.nz * sgn
        samples.push(reflAt(p.x, p.z, lx, lz, ctx))
        if (strip) {
          let node: (typeof nodes)[number] = null
          if (inCell(p.x, p.z)) {
            const r8 = ctx.ground(p.x + lx * 8, p.z + lz * 8) - b.level
            const r25 = ctx.ground(p.x + lx * BEACH_REACH_M, p.z + lz * BEACH_REACH_M) - b.level
            if (isBeachShore(r8, r25)) {
              const col = new THREE.Color()
              paint.beachColour!(col, p.x, p.z)
              col.multiplyScalar(mottle(p.x, p.z))
              node = { p, lx, lz, ok: true, e: BEACH_STRIP_M, col }
              if (paint.roadDist) {
                // The strip stops short of a road (the road sits over the beach edge there)
                const e = Math.min(BEACH_STRIP_M, paint.roadDist(p.x + lx * BEACH_STRIP_M, p.z + lz * BEACH_STRIP_M) - 0.8)
                node.e = e
                node.ok = e >= 1.2
              }
            }
          }
          nodes.push(node)
        }
        if (pause(++k2, 40)) yield* slice()
      }
      grid = new ReflGrid(samples)
      stats.refl += samples.filter((s) => s.refl > 0.02).length
    }
    // World snapped grid inside the water, away from the shore points
    const gx0 = Math.ceil(bounds.minX / GRID_M)
    const gx1 = Math.floor(bounds.maxX / GRID_M)
    const gz0 = Math.ceil(bounds.minZ / GRID_M)
    const gz1 = Math.floor(bounds.maxZ / GRID_M)
    for (let gi = gx0; gi <= gx1; gi++) {
      if (pause(gi - gx0, 2)) yield* slice()
      for (let gj = gz0; gj <= gz1; gj++) {
        const x = gi * GRID_M
        const z = gj * GRID_M
        if (!sh.inside(x, z)) continue
        if (sh.shoreDist(x, z, GRID_M * 0.35) < GRID_M * 0.35) continue
        pts.push([x, z])
      }
    }
    // The cell border every GRID_M (shared by the neighbour), where inside the water
    const edgePts: Pt[] = []
    for (let t = gx0; t <= gx1; t++) {
      edgePts.push([t * GRID_M, bounds.minZ], [t * GRID_M, bounds.maxZ])
    }
    for (let t = gz0; t <= gz1; t++) {
      edgePts.push([bounds.minX, t * GRID_M], [bounds.maxX, t * GRID_M])
    }
    edgePts.push([bounds.minX, bounds.minZ], [bounds.maxX, bounds.minZ], [bounds.minX, bounds.maxZ], [bounds.maxX, bounds.maxZ])
    let ep = 0
    for (const p of edgePts) {
      if (sh.inside(p[0], p[1]) && sh.shoreDist(p[0], p[1], 8) >= 8) pts.push(p)
      if (pause(++ep, 60)) yield* slice()
    }
    if (pts.length < 3) continue
    yield
    const xz = new Float64Array(pts.length * 2)
    pts.forEach((p, i) => {
      xz[2 * i] = p[0]
      xz[2 * i + 1] = p[1]
    })
    const tri = new Delaunator(xz).triangles
    yield
    const base = P.length / 3
    for (let q = 0; q < pts.length; q++) {
      if (pause(q, 300)) yield* slice()
      const x = xz[2 * q]
      const z = xz[2 * q + 1]
      P.push(x, b.level, z)
      D.push(Math.max(0, Math.min(8, b.level - ground(x, z))))
      S.push(b.sea ? 1 : 0)
      // Still lakes only shade within ~30 m of the shore: a short reach is a quarter of the work (the sea swells out to 60 m)
      const d = sh.shoreDist(x, z, b.sea ? 60 : 32)
      W.push(Number.isFinite(d) ? Math.min(60, d) : 60)
      F.push(0, 0, 0)
      C.push(b.cls)
      if (paint) {
        const rv = reflVertex(grid, x, z)
        R.push(rv[0], rv[1])
        if (rv[0] > 0.05) stats.band++
      }
    }
    for (let t = 0; t < tri.length; t += 3) {
      if (pause(t, 1500)) yield* slice()
      const a = tri[t]
      const c = tri[t + 1]
      const e = tri[t + 2]
      const cx = (xz[2 * a] + xz[2 * c] + xz[2 * e]) / 3
      const cz = (xz[2 * a + 1] + xz[2 * c + 1] + xz[2 * e + 1]) / 3
      if (!inCell(cx, cz) || !sh.inside(cx, cz)) continue
      const ny = (xz[2 * c + 1] - xz[2 * a + 1]) * (xz[2 * e] - xz[2 * a]) - (xz[2 * c] - xz[2 * a]) * (xz[2 * e + 1] - xz[2 * a + 1])
      if (ny >= 0) I.push(base + a, base + c, base + e)
      else I.push(base + a, base + e, base + c)
    }
    // S3 beach strips: a thin ribbon inland of the waterline of a sea shore where the ground is flat, the wet edge (the shader keeps only the
    // band that breathes with the foam). Shore row at the level, inland row on the ground (a few cm over it)
    if (paint && nodes.length) {
      const row = new Map<number, number>()
      const addRow = (k: number): number => {
        const hit = row.get(k)
        if (hit !== undefined) return hit
        const nd = nodes[k]!
        const base0 = P.length / 3
        const bx = nd.p.x + nd.lx * nd.e
        const bz = nd.p.z + nd.lz * nd.e
        P.push(nd.p.x, b.level + 0.05, nd.p.z, bx, Math.max(b.level + 0.05, ground(bx, bz) + 0.09), bz)
        D.push(0, 0)
        S.push(1, 1)
        W.push(-0.01, -(nd.e + 0.01))
        F.push(nd.col.r, nd.col.g, nd.col.b, nd.col.r, nd.col.g, nd.col.b)
        C.push(0, 0)
        R.push(0, 1, 0, 1)
        row.set(k, base0)
        return base0
      }
      for (let k = 0; k + 1 < nodes.length; k++) {
        const a = nodes[k]
        const c = nodes[k + 1]
        if (!a || !c || !a.ok || !c.ok) continue
        if (Math.hypot(a.p.x - c.p.x, a.p.z - c.p.z) > SHORE_STEP_M * 2.2) continue
        const ia = addRow(k)
        const ic = addRow(k + 1)
        I.push(ia, ia + 1, ic, ic, ia + 1, ic + 1)
        stats.beachQuads++
        if (pause(k, 200)) yield* slice()
      }
    }
  }
  // The registry has resolved shared heights. The worker only constructs
  // the immutable ribbons, preserving shore indices and bank alignment.
  const input = { runs: cw.rivers, bounds, paint: !!paint }
  const busy = cw.rivers.reduce((n, r) => n + r.x.length, 0) >= 64
  const result = busy ? yield* wait(worker?.riverMesh?.(input)) : null
  const river = result ?? riverMesh(input)
  if (!I.length && !river.I.length) return null
  const g = new THREE.BufferGeometry()
  const join = (first: number[], second: Float32Array, size: number) => {
    if (!first.length) return new THREE.BufferAttribute(second, size)
    const values = new Float32Array(first.length + second.length)
    values.set(first)
    values.set(second, first.length)
    return new THREE.BufferAttribute(values, size)
  }
  g.setAttribute('position', join(P, river.P, 3))
  g.setAttribute('wDepth', join(D, river.D, 1))
  g.setAttribute('wSea', join(S, river.S, 1))
  g.setAttribute('wShore', join(W, river.W, 1))
  g.setAttribute('wFlow', join(F, river.F, 3))
  g.setAttribute('wClass', join(C, river.C, 1))
  if (paint) g.setAttribute('wRefl', join(R, river.R, 2))
  const ids = I.length ? new Uint32Array(I.length + river.I.length) : river.I
  if (I.length) {
    ids.set(I)
    for (let i = 0; i < river.I.length; i++) ids[I.length + i] = P.length / 3 + river.I[i]
  }
  g.setIndex(new THREE.BufferAttribute(ids, 1))
  g.computeBoundingSphere()
  return { geometry: g, tris: ids.length / 3, verts: (P.length + river.P.length) / 3, ...(paint ? { paint: stats } : {}) }
}
