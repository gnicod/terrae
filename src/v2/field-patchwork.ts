// World v2 S7 field patchwork, pure: a per-cell parcel index. The farmland polygons of a cell's tile are rasterised (even-odd, holes
// respected) into a grid of PARCEL_STEP_M squares holding the parcel number (Uint16, 0 = no parcel), and a second byte grid holds the
// distance to the nearest parcel edge in metres (capped at EDGE_CAP_M) so the tone can wash out softly at the edges. A vertex asks
// `idAt` / `edgeAt` in O(1). Built once per cell build and reused by every repaint; the grids die with the cell.
//
// Seeds. A parcel's tone is hashed from `parcelSeed`, never from the cell. A polygon that crosses a tile border is cut per tile, so
// two cells see two pieces of one field with different canonical starts. The seed therefore comes from where the piece crosses the
// tile's own border lines (the lines are the neighbour's too, and the crossing is the same point in both pieces, to 4 m bins); a
// piece that crosses none is whole and is seeded by its canonical start (F4's ringKey, world metres to a quarter metre). A field
// spanning three or four tiles can still disagree (rare, see the S7 notes); a crossing the clip cut by a rounding step flips a bin
// in a few percent of border fields.
//
// Edges. Only edges inside the trusted window count: the tile buffer is about 27 m, so past TRUST_M outside the cell's square a
// parcel is cut by the data, not by the field, and its cut must not wash the tone. The rasteriser is edge-driven (one crossing list
// per row from the edges, no per-row pass over every edge) and uses module scratch buffers, so a build allocates only its grids.
import { canonicalRing, h32, ringKey } from './field-lines'

type Pt = readonly [number, number]

/** R0 (the rider's own cells): 12 m texels, bilinear in the fragment, so the wash and the soft edge hide the step (8 m cost 4.5 ms a full farm cell, 12 m about 2) */
export const PARCEL_STEP_M = 12
/** R1 (painted, far from the rider) takes a coarser raster */
export const PARCEL_STEP_R1_M = 24
export const EDGE_CAP_M = 40
/** The grid reaches this far past the cell's square (the window a vertex of the skirt may ask in) */
export const PARCEL_MARGIN_M = 32
/** Edges farther than this outside the cell's square are the data's cut, not the field's */
export const TRUST_M = 20
/** Crossings of the tile border lines are binned to this */
const CROSS_BIN_M = 4

export interface PatchPoly {
  ring: ReadonlyArray<Pt>
  holes: ReadonlyArray<ReadonlyArray<Pt>>
  /** The tile's own square (no buffer), local metres */
  clip: { minX: number; minZ: number; maxX: number; maxZ: number }
}

export interface ParcelGrid {
  readonly minX: number
  readonly minZ: number
  /** Square size, metres */
  readonly step: number
  readonly nx: number
  readonly nz: number
  readonly ids: Uint16Array
  /** Distance to the nearest edge per square, metres (0..EDGE_CAP_M), 255 outside the trusted window cap */
  readonly edge: Uint8Array
  /** Seed per parcel number (index 0 unused) */
  readonly seeds: Uint32Array
  /** Parcels held */
  readonly count: number
  /** Build time, ms */
  readonly ms: number
  /** Parcel number at a point, 0 where none */
  idAt(x: number, z: number): number
  /** Distance from a point to the nearest edge, metres, 0..EDGE_CAP_M (bilinear over the grid) */
  edgeAt(x: number, z: number): number
  contains(x: number, z: number): boolean
}

/** The stable seed of a polygon (see the header): same field, same seed, whichever cell asks */
export function parcelSeed(p: PatchPoly): number {
  const ring = canonicalRing(p.ring)
  if (ring.length < 3) return 0
  const c = p.clip
  // Lines in a fixed order: the x lines, then the z lines
  const lines: Array<[number, number]> = [[0, c.minX], [0, c.maxX], [1, c.minZ], [1, c.maxZ]]
  for (const [axis, v] of lines) {
    let best = Infinity
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]
      const b = ring[(i + 1) % ring.length]
      const da = a[axis] - v
      const db = b[axis] - v
      if (da === db || (da < 0) === (db < 0) || da === 0 || db === 0) continue
      const o = axis === 0 ? a[1] + ((b[1] - a[1]) * da) / (da - db) : a[0] + ((b[0] - a[0]) * da) / (da - db)
      if (o < best) best = o
    }
    if (best !== Infinity) return h32(h32(Math.round(v * 4), axis + 7), Math.floor(best / CROSS_BIN_M))
  }
  return ringKey(ring)
}

let scratchCount = new Int32Array(0)
let scratchX = new Float64Array(0)

/** Fill the rows of the rings (even-odd) with `id`, writing into `ids` */
function fillRings(ids: Uint16Array, nx: number, nz: number, minX: number, minZ: number, rings: ReadonlyArray<ReadonlyArray<Pt>>, id: number, step: number): void {
  let z0 = Infinity
  let z1 = -Infinity
  for (const p of rings[0]) {
    if (p[1] < z0) z0 = p[1]
    if (p[1] > z1) z1 = p[1]
  }
  const j0 = Math.max(0, Math.ceil((z0 - minZ) / step - 0.5))
  const j1 = Math.min(nz - 1, Math.ceil((z1 - minZ) / step - 0.5) - 1)
  if (j1 < j0) return
  const rows = j1 - j0 + 1
  if (scratchCount.length < rows + 1) scratchCount = new Int32Array(rows + 1)
  scratchCount.fill(0, 0, rows + 1)
  let total = 0
  // Pass 1 counts the crossings per row, pass 2 stores them
  for (let pass = 0; pass < 2; pass++) {
    if (pass === 1) {
      let s = 0
      for (let r = 0; r < rows; r++) {
        const n = scratchCount[r]
        scratchCount[r] = s
        s += n
      }
      scratchCount[rows] = s
      total = s
      if (scratchX.length < total) scratchX = new Float64Array(total * 2)
    }
    const fill = pass === 1 ? scratchCount.slice(0, rows) : null
    for (const ring of rings) {
      for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const a = ring[k]
        const b = ring[i]
        if (a[1] === b[1]) continue
        const lo = a[1] < b[1] ? a : b
        const hi = a[1] < b[1] ? b : a
        const ja = Math.max(j0, Math.ceil((lo[1] - minZ) / step - 0.5))
        const jb = Math.min(j1, Math.ceil((hi[1] - minZ) / step - 0.5) - 1)
        for (let j = ja; j <= jb; j++) {
          if (pass === 0) scratchCount[j - j0]++
          else {
            const zc = minZ + (j + 0.5) * step
            scratchX[fill![j - j0]++] = lo[0] + ((zc - lo[1]) * (hi[0] - lo[0])) / (hi[1] - lo[1])
          }
        }
      }
    }
  }
  for (let r = 0; r < rows; r++) {
    const s = scratchCount[r]
    const e = scratchCount[r + 1]
    // Insertion sort: a row holds a handful of crossings
    for (let i = s + 1; i < e; i++) {
      const v = scratchX[i]
      let k = i - 1
      while (k >= s && scratchX[k] > v) {
        scratchX[k + 1] = scratchX[k]
        k--
      }
      scratchX[k + 1] = v
    }
    const row = (j0 + r) * nx
    for (let i = s; i + 1 < e; i += 2) {
      const i0 = Math.max(0, Math.ceil((scratchX[i] - minX) / step - 0.5))
      const i1 = Math.min(nx - 1, Math.ceil((scratchX[i + 1] - minX) / step - 0.5) - 1)
      for (let q = i0; q <= i1; q++) ids[row + q] = id
    }
  }
}

/** 3-4 chamfer distance to the nearest id change inside the trusted window (cells i0..i1, j0..j1), metres capped at EDGE_CAP_M */
function edgeDistance(ids: Uint16Array, nx: number, nz: number, i0: number, i1: number, j0: number, j1: number, step: number): Uint8Array {
  const d = new Uint8Array(nx * nz).fill(255)
  const half = Math.round(step / 2)
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = j * nx + i
      const v = ids[k]
      if ((i < i1 && ids[k + 1] !== v) || (j < j1 && ids[k + nx] !== v) || (i > i0 && ids[k - 1] !== v) || (j > j0 && ids[k - nx] !== v)) d[k] = half
    }
  }
  const o = step
  const g = Math.round(step * 1.414)
  // The cap is 40 m: a distance past it is never read, so the sweeps clamp at 254 and the last pass caps
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = j * nx + i
      let m = d[k]
      if (i > 0 && d[k - 1] + o < m) m = d[k - 1] + o
      if (j > 0) {
        if (d[k - nx] + o < m) m = d[k - nx] + o
        if (i > 0 && d[k - nx - 1] + g < m) m = d[k - nx - 1] + g
        if (i + 1 < nx && d[k - nx + 1] + g < m) m = d[k - nx + 1] + g
      }
      d[k] = m > 254 ? 254 : m
    }
  }
  for (let j = j1; j >= j0; j--) {
    for (let i = i1; i >= i0; i--) {
      const k = j * nx + i
      let m = d[k]
      if (i + 1 < nx && d[k + 1] + o < m) m = d[k + 1] + o
      if (j + 1 < nz) {
        if (d[k + nx] + o < m) m = d[k + nx] + o
        if (i + 1 < nx && d[k + nx + 1] + g < m) m = d[k + nx + 1] + g
        if (i > 0 && d[k + nx - 1] + g < m) m = d[k + nx - 1] + g
      }
      d[k] = m > 254 ? 254 : m
    }
  }
  for (let k = 0; k < d.length; k++) if (d[k] > EDGE_CAP_M) d[k] = EDGE_CAP_M
  return d
}

/**
 * The parcel grid of a cell: `polys` are the cell tile's farmland polygons, `bounds` the cell's square. Null when no polygon
 * reaches the grid (the cell has no patchwork and asks nothing).
 */
export function buildParcelGrid(polys: ReadonlyArray<PatchPoly>, bounds: { minX: number; minZ: number; maxX: number; maxZ: number }, step: number = PARCEL_STEP_M, now: () => number = () => performance.now()): ParcelGrid | null {
  const t0 = now()
  const minX = bounds.minX - PARCEL_MARGIN_M
  const minZ = bounds.minZ - PARCEL_MARGIN_M
  const nx = Math.ceil((bounds.maxX + PARCEL_MARGIN_M - minX) / step)
  const nz = Math.ceil((bounds.maxZ + PARCEL_MARGIN_M - minZ) / step)
  const maxX = minX + nx * step
  const maxZ = minZ + nz * step
  const ids = new Uint16Array(nx * nz)
  const seeds: number[] = [0]
  for (const p of polys) {
    if (p.ring.length < 4 || seeds.length > 65534) continue
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (const q of p.ring) {
      if (q[0] < x0) x0 = q[0]
      if (q[0] > x1) x1 = q[0]
      if (q[1] < z0) z0 = q[1]
      if (q[1] > z1) z1 = q[1]
    }
    if (x1 < minX || x0 > maxX || z1 < minZ || z0 > maxZ) continue
    fillRings(ids, nx, nz, minX, minZ, [p.ring, ...p.holes], seeds.length, step)
    seeds.push(parcelSeed(p))
  }
  if (seeds.length === 1) return null
  const tx0 = bounds.minX - TRUST_M
  const tx1 = bounds.maxX + TRUST_M
  const tz0 = bounds.minZ - TRUST_M
  const tz1 = bounds.maxZ + TRUST_M
  // Cell centres inside the trusted window, as index ranges
  const ti0 = Math.max(0, Math.ceil((tx0 - minX) / step - 0.5))
  const ti1 = Math.min(nx - 1, Math.floor((tx1 - minX) / step - 0.5))
  const tj0 = Math.max(0, Math.ceil((tz0 - minZ) / step - 0.5))
  const tj1 = Math.min(nz - 1, Math.floor((tz1 - minZ) / step - 0.5))
  const edge = edgeDistance(ids, nx, nz, ti0, ti1, tj0, tj1, step)
  const cell = (x: number, z: number): number => {
    const i = Math.floor((x - minX) / step)
    const j = Math.floor((z - minZ) / step)
    return i < 0 || j < 0 || i >= nx || j >= nz ? -1 : j * nx + i
  }
  const idAt = (x: number, z: number): number => {
    const k = cell(x, z)
    return k < 0 ? 0 : ids[k]
  }
  const edgeAt = (x: number, z: number): number => {
    const fx = (x - minX) / step - 0.5
    const fz = (z - minZ) / step - 0.5
    const i = Math.max(0, Math.min(nx - 2, Math.floor(fx)))
    const j = Math.max(0, Math.min(nz - 2, Math.floor(fz)))
    const tx = Math.max(0, Math.min(1, fx - i))
    const tz = Math.max(0, Math.min(1, fz - j))
    const k = j * nx + i
    const top = edge[k] * (1 - tx) + edge[k + 1] * tx
    const bot = edge[k + nx] * (1 - tx) + edge[k + nx + 1] * tx
    return top * (1 - tz) + bot * tz
  }
  return { minX, minZ, step, nx, nz, ids, edge, seeds: Uint32Array.from(seeds), count: seeds.length - 1, ms: now() - t0, idAt, edgeAt, contains: (x, z) => x >= minX && x < maxX && z >= minZ && z < maxZ }
}
