// World v2 far rings (job J6): which ground the far rings need around the RIDER, never around a route.
// R2 is the z10 DEM cells (about 27 km a side) within 20 km of the rider; R3 is the horizon ring (the
// v1 polar plan of lib/world3d/horizon.ts) centred where the rings were last built. Pure maths, no three.js.
//
// The rings are rebuilt (in the background, one build at a time) when `recentre` says so: the rider is
// more than RECENTRE_M from the last build's centre, or a z10 cell came within R2_REACH_M that the build
// does not hold. A cell that fell out of reach is only dropped at the next rebuild, so a rider hovering at
// a 20 km line never makes a rebuild of its own.
import { horizonPlan, type HorizonPlan } from '../shared/horizon'
import type { LocalProjection } from '../shared/projection'

/** DEM zoom of the far terrain cells (about 150 m a pixel at 45 degrees N) */
export const R2_ZOOM = 10
/** The far terrain reaches this far from the rider (a square, metres) */
export const R2_REACH_M = 20000
/** The rings are rebuilt after the rider moved this far from the last build's centre, metres */
export const RECENTRE_M = 5000
/** A build draws this far from its centre, so the rider has the full reach on every side until the next rebuild */
export const R2_CLIP_M = R2_REACH_M + RECENTRE_M

export interface FarTileId {
  z: number
  x: number
  y: number
}

export interface FarCell extends FarTileId {
  key: string
  /** Bounding box in the session frame, metres */
  minX: number
  minZ: number
  maxX: number
  maxZ: number
  /** West, south, east, north in degrees */
  west: number
  south: number
  east: number
  north: number
}

export interface FarPlan {
  /** Where this plan was made (the rider, session frame) */
  centre: { x: number; z: number }
  /** R2: the z10 cells within R2_REACH_M of the centre, nearest first */
  cells: FarCell[]
  /** R3: the horizon ring plan, centred on `centre` */
  horizon: HorizonPlan
  /** Metres a build draws around the centre (R2_CLIP_M) */
  clipM: number
}

const tileLng = (x: number, z: number) => (x / 2 ** z) * 360 - 180
const tileLat = (y: number, z: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) * 180) / Math.PI

export const farKey = (z: number, x: number, y: number) => `${z}/${x}/${y}`

/** The slippy tile of a lng/lat at a zoom */
export function tileOfLngLat(lng: number, lat: number, z: number): FarTileId {
  const n = 2 ** z
  const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  const x = Math.floor(((lng + 180) / 360) * n)
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  return { z, x: Math.max(0, Math.min(n - 1, x)), y: Math.max(0, Math.min(n - 1, y)) }
}

/** A tile with its lng/lat edges and its bounding box in the session frame */
export function farCellOf(id: FarTileId, proj: LocalProjection): FarCell {
  const west = tileLng(id.x, id.z)
  const east = tileLng(id.x + 1, id.z)
  const north = tileLat(id.y, id.z)
  const south = tileLat(id.y + 1, id.z)
  const pts = [proj.toLocal(west, north), proj.toLocal(east, north), proj.toLocal(west, south), proj.toLocal(east, south)]
  return {
    ...id,
    key: farKey(id.z, id.x, id.y),
    minX: Math.min(...pts.map((p) => p[0])),
    maxX: Math.max(...pts.map((p) => p[0])),
    minZ: Math.min(...pts.map((p) => p[1])),
    maxZ: Math.max(...pts.map((p) => p[1])),
    west,
    south,
    east,
    north,
  }
}

/** The tiles of a zoom whose box meets the square of half-side `halfM` around (x, z), nearest first */
export function tilesInSquare(x: number, z: number, halfM: number, zoom: number, proj: LocalProjection): FarCell[] {
  const corners = [proj.toLngLat(x - halfM, z - halfM), proj.toLngLat(x + halfM, z - halfM), proj.toLngLat(x - halfM, z + halfM), proj.toLngLat(x + halfM, z + halfM)]
  const a = tileOfLngLat(Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[1])), zoom)
  const b = tileOfLngLat(Math.max(...corners.map((c) => c[0])), Math.min(...corners.map((c) => c[1])), zoom)
  const out: Array<{ c: FarCell; d: number }> = []
  for (let ty = a.y; ty <= b.y; ty++) {
    for (let tx = a.x; tx <= b.x; tx++) {
      const c = farCellOf({ z: zoom, x: tx, y: ty }, proj)
      if (c.maxX < x - halfM || c.minX > x + halfM || c.maxZ < z - halfM || c.minZ > z + halfM) continue
      out.push({ c, d: Math.hypot((c.minX + c.maxX) / 2 - x, (c.minZ + c.maxZ) / 2 - z) })
    }
  }
  return out.sort((p, q) => p.d - q.d).map((o) => o.c)
}

/** The far rings around a rider position (session frame) */
export function farPlan(pos: { x: number; z: number }, proj: LocalProjection, geo: { terrainDensity: number; drawDistance: number }): FarPlan {
  return {
    centre: { x: pos.x, z: pos.z },
    cells: tilesInSquare(pos.x, pos.z, R2_REACH_M, R2_ZOOM, proj),
    horizon: horizonPlan(geo),
    clipM: R2_CLIP_M,
  }
}

/** What `recentre` compares the rider with: the last build's centre and the z10 cells it holds */
export interface FarState {
  x: number
  z: number
  cells: ReadonlySet<string>
}

export const farState = (plan: FarPlan): FarState => ({ x: plan.centre.x, z: plan.centre.z, cells: new Set(plan.cells.map((c) => c.key)) })

/**
 * True when the rings should be rebuilt for a rider at `pos`: more than RECENTRE_M from the last
 * centre, or a z10 cell within R2_REACH_M that the last build does not hold. The hysteresis is in what
 * is NOT tested: a cell the build holds but is out of reach again stays (until the next rebuild), so
 * wobbling over a 20 km line triggers once, not on every crossing
 */
export function recentre(prev: FarState | null, pos: { x: number; z: number }, proj: LocalProjection): boolean {
  if (!prev) return true
  if (Math.hypot(pos.x - prev.x, pos.z - prev.z) > RECENTRE_M) return true
  for (const c of tilesInSquare(pos.x, pos.z, R2_REACH_M, R2_ZOOM, proj)) if (!prev.cells.has(c.key)) return true
  return false
}

export interface CoverCell {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
  live: boolean
}

/**
 * How far from the rider (Chebyshev, metres) the near rings (R0 + R1) cover the ground completely:
 * the nearest border of any wanted cell that is not live, or the outer edge of the whole wanted square.
 * The far ground is lowered under this and rises to its true height at its edge
 */
export function nearCoverage(rider: { x: number; z: number }, cells: readonly CoverCell[]): number {
  if (!cells.length) return 0
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  let r = Infinity
  for (const c of cells) {
    minX = Math.min(minX, c.minX)
    minZ = Math.min(minZ, c.minZ)
    maxX = Math.max(maxX, c.maxX)
    maxZ = Math.max(maxZ, c.maxZ)
    if (c.live) continue
    const dx = Math.max(c.minX - rider.x, 0, rider.x - c.maxX)
    const dz = Math.max(c.minZ - rider.z, 0, rider.z - c.maxZ)
    r = Math.min(r, Math.max(dx, dz))
  }
  r = Math.min(r, rider.x - minX, maxX - rider.x, rider.z - minZ, maxZ - rider.z)
  return Math.max(0, r)
}

export interface GridCell extends CoverCell {
  /** The cell's column and row in the z14 grid */
  x: number
  y: number
}

export interface CoverRect {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

/**
 * The largest rectangle of whole cells, holding the rider's cell, in which every cell is live: the
 * far ground is lowered under it and meets the near rings at its edge. A missing cell takes away the
 * side that costs fewest cells, so a row of new cells coming in at the front never lifts the far
 * ground through the live ground behind. Null when the rider's own cell is not live
 */
export function coverRect(centre: { x: number; y: number }, cells: readonly GridCell[]): CoverRect | null {
  if (!cells.length) return null
  const at = new Map<string, GridCell>()
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const c of cells) {
    at.set(`${c.x}/${c.y}`, c)
    x0 = Math.min(x0, c.x)
    y0 = Math.min(y0, c.y)
    x1 = Math.max(x1, c.x)
    y1 = Math.max(y1, c.y)
  }
  for (let guard = 0; guard < 400; guard++) {
    let bad: GridCell | null = null
    for (let y = y0; y <= y1 && !bad; y++) for (let x = x0; x <= x1; x++) {
      const c = at.get(`${x}/${y}`)
      if (!c || !c.live) {
        bad = c ?? { x, y, minX: 0, minZ: 0, maxX: 0, maxZ: 0, live: false }
        break
      }
    }
    if (!bad) break
    // Each side that would leave the bad cell outside, and the live cells it gives up
    const liveIn = (a0: number, b0: number, a1: number, b1: number) => {
      let n = 0
      for (let y = b0; y <= b1; y++) for (let x = a0; x <= a1; x++) if (at.get(`${x}/${y}`)?.live) n++
      return n
    }
    const now = liveIn(x0, y0, x1, y1)
    const badC = bad
    const opts: Array<{ cost: number; apply: () => void }> = []
    if (badC.x + 1 <= centre.x) opts.push({ cost: now - liveIn(badC.x + 1, y0, x1, y1), apply: () => { x0 = badC.x + 1 } })
    if (badC.x - 1 >= centre.x) opts.push({ cost: now - liveIn(x0, y0, badC.x - 1, y1), apply: () => { x1 = badC.x - 1 } })
    if (badC.y + 1 <= centre.y) opts.push({ cost: now - liveIn(x0, badC.y + 1, x1, y1), apply: () => { y0 = badC.y + 1 } })
    if (badC.y - 1 >= centre.y) opts.push({ cost: now - liveIn(x0, y0, x1, badC.y - 1), apply: () => { y1 = badC.y - 1 } })
    if (!opts.length) return null
    opts.sort((a, b) => a.cost - b.cost)
    opts[0].apply()
  }
  if (x0 > x1 || y0 > y1 || x0 > centre.x || x1 < centre.x || y0 > centre.y || y1 < centre.y) return null
  const r: CoverRect = { minX: -Infinity, minZ: -Infinity, maxX: Infinity, maxZ: Infinity }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const c = at.get(`${x}/${y}`)!
    if (x === x0) r.minX = Math.max(r.minX, c.minX)
    if (x === x1) r.maxX = Math.min(r.maxX, c.maxX)
    if (y === y0) r.minZ = Math.max(r.minZ, c.minZ)
    if (y === y1) r.maxZ = Math.min(r.maxZ, c.maxZ)
  }
  return r
}
