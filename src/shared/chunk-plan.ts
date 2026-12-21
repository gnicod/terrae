// Streaming the world along the route: the route is cut into chunks (5 km legs), and only a
// window of them around the rider is built (the next 15 km and the last 3 km), so a 150 km
// ride keeps the memory of a short one. Pure (no three.js).
//
// Seams: every piece of ground belongs to exactly one chunk, the chunk of the route sample
// nearest to it (a labelled distance raster, the same in every build). A chunk triangulates
// its own ground plus a margin around it and keeps the triangles it owns, so two chunks that
// meet share the same vertices, heights and normals along the join. Where the route comes back
// near itself (hairpins, an out-and-back, a loop that finishes at its start) the chunks whose
// ground touches the rider's are built too: no hole ever opens beside the road.

import { trackBounds, type Bounds } from './route-index'
import type { Track } from './route-track'

/** Length of a chunk along the route, metres */
export const CHUNK_M = 5000
/** The window: chunks reaching this far ahead of the rider are built... */
export const AHEAD_M = 15000
/** ... and this far behind (the chase and drone cameras sit behind the rider) */
export const BEHIND_M = 3000
/** Chunks owning ground this close to the rider are built too (hairpins above, loops, out-and-backs) */
export const NEAR_R_M = 3000
/** ... and before riding starts, those within this */
export const START_NEAR_R_M = 1700
/** A chunk leaves only when it is this much further out than the window (no build-dispose ping-pong at an edge) */
export const KEEP_SLACK_M = 600
/** Riding starts when the ground from this far behind the rider to this far ahead is built */
export const START_BEHIND_M = 400
export const START_AHEAD_M = 1500
/** Chunks behind the rider are built after the ground this far ahead */
export const BEHIND_WAIT_M = 5000
/** A tail shorter than this joins the chunk before it (no 300 m chunk at the finish) */
export const MIN_TAIL_M = 1500
/** Reach of the owner raster: the corridor terrain (1.5 km) and its margins */
export const OWNER_PAD_M = 2100
/** Owner raster cell, metres */
export const OWNER_CELL_M = 40
/** Ground this far from the route is corridor ground (the far ring is beyond) */
export const NEIGHBOUR_REACH_M = 1600

export interface ChunkRange {
  k: number
  /** Metres along the route, [s0, s1) */
  s0: number
  s1: number
}

/** The route cut into chunks of `chunkM` (whole multiples, so corridor rows and grid cells fall the same way in every chunk) */
export function chunkRanges(total: number, chunkM = CHUNK_M, minTail = MIN_TAIL_M): ChunkRange[] {
  const out: ChunkRange[] = []
  if (!(total > 0)) return [{ k: 0, s0: 0, s1: Math.max(0, total) }]
  for (let s0 = 0; s0 < total; s0 += chunkM) out.push({ k: out.length, s0, s1: Math.min(total, s0 + chunkM) })
  if (out.length > 1 && out[out.length - 1].s1 - out[out.length - 1].s0 < minTail) {
    out.pop()
    out[out.length - 1].s1 = total
  }
  return out
}

/** The chunk holding metres s (clamped to the route) */
export function chunkAt(ranges: readonly ChunkRange[], s: number): number {
  for (const r of ranges) if (s < r.s1) return r.k
  return ranges.length - 1
}

/** Chunks overlapping [a, b] */
export function chunksOver(ranges: readonly ChunkRange[], a: number, b: number): number[] {
  return ranges.filter((r) => r.s1 > a && r.s0 <= b).map((r) => r.k)
}

/** ChunkOwners as plain data (typed arrays travel to and from a worker) */
export interface ChunkOwnersData {
  cell: number
  nx: number
  nz: number
  bounds: Bounds
  label: Int16Array
  dist: Float32Array
}

/**
 * Who owns the ground: a raster of the nearest route sample's chunk (and the distance to it),
 * a two-pass chamfer carrying labels. Ties go to the earliest sample (a later pass merged onto
 * an earlier one, laps: the ground is the first pass's)
 */
export class ChunkOwners {
  readonly cell: number
  readonly nx: number
  readonly nz: number
  readonly bounds: Bounds
  readonly ranges: readonly ChunkRange[]
  private readonly label: Int16Array
  private readonly dist: Float32Array

  /**
   * `grid`: put the cells on another raster's grid (a route swapped ahead, so that changedChunks
   * compares cell for cell)
   */
  constructor(track: Track, ranges: readonly ChunkRange[], pad = OWNER_PAD_M, cell = OWNER_CELL_M, grid?: { minX: number; minZ: number }, mergeWeights?: Float32Array) {
    this.cell = cell
    this.ranges = ranges
    this.bounds = trackBounds(track, pad)
    if (grid) {
      this.bounds.minX = grid.minX + Math.floor((this.bounds.minX - grid.minX) / cell) * cell
      this.bounds.minZ = grid.minZ + Math.floor((this.bounds.minZ - grid.minZ) / cell) * cell
    }
    this.nx = Math.max(2, Math.ceil((this.bounds.maxX - this.bounds.minX) / cell) + 1)
    this.nz = Math.max(2, Math.ceil((this.bounds.maxZ - this.bounds.minZ) / cell) + 1)
    const n = this.nx * this.nz
    const d = new Float32Array(n).fill(Infinity)
    const lab = new Int16Array(n).fill(-1)
    const { minX, minZ } = this.bounds
    let k = 0
    for (let i = 0; i < track.n; i++) {
      while (k < ranges.length - 1 && track.s[i] >= ranges[k].s1) k++
      // Only the first pass draws a fully merged road. A return sample can
      // fall between outward samples and win the entire 40 m terrain cell.
      if (mergeWeights?.[i] === 1) continue
      const gx = Math.round((track.x[i] - minX) / cell)
      const gz = Math.round((track.z[i] - minZ) / cell)
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const ix = gx + a
          const iz = gz + b
          if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) continue
          const v = Math.hypot(minX + ix * cell - track.x[i], minZ + iz * cell - track.z[i])
          const q = iz * this.nx + ix
          if (v < d[q]) {
            d[q] = v
            lab[q] = k
          }
        }
      }
    }
    const nx = this.nx
    const c1 = cell
    const c2 = cell * Math.SQRT2
    const relax = (q: number, from: number, w: number) => {
      const v = d[from] + w
      if (v < d[q]) {
        d[q] = v
        lab[q] = lab[from]
      }
    }
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const q = iz * nx + ix
        if (ix > 0) relax(q, q - 1, c1)
        if (iz > 0) {
          relax(q, q - nx, c1)
          if (ix > 0) relax(q, q - nx - 1, c2)
          if (ix < nx - 1) relax(q, q - nx + 1, c2)
        }
      }
    }
    for (let iz = this.nz - 1; iz >= 0; iz--) {
      for (let ix = nx - 1; ix >= 0; ix--) {
        const q = iz * nx + ix
        if (ix < nx - 1) relax(q, q + 1, c1)
        if (iz < this.nz - 1) {
          relax(q, q + nx, c1)
          if (ix < nx - 1) relax(q, q + nx + 1, c2)
          if (ix > 0) relax(q, q + nx - 1, c2)
        }
      }
    }
    this.label = lab
    this.dist = d
  }

  /** The raster as plain data (the route swap's worker: ChunkOwners.fromData) */
  toData(): ChunkOwnersData {
    return { cell: this.cell, nx: this.nx, nz: this.nz, bounds: { ...this.bounds }, label: this.label, dist: this.dist }
  }

  static fromData(data: ChunkOwnersData, ranges: readonly ChunkRange[]): ChunkOwners {
    const o = Object.create(ChunkOwners.prototype) as ChunkOwners
    Object.assign(o, { cell: data.cell, nx: data.nx, nz: data.nz, bounds: data.bounds, label: data.label, dist: data.dist, ranges })
    return o
  }

  /**
   * The chunks whose corridor ground differs from `prev`'s (a route swapped ahead): every cell
   * within `reach` of either route whose owner changed names both owners. Needs the same cell
   * size and grid (the constructor's `grid`)
   */
  changedChunks(prev: ChunkOwners, reach = NEIGHBOUR_REACH_M + 300): Set<number> {
    const out = new Set<number>()
    if (prev.cell !== this.cell) throw new Error('owners: other cell size')
    const ox = Math.round((this.bounds.minX - prev.bounds.minX) / this.cell)
    const oz = Math.round((this.bounds.minZ - prev.bounds.minZ) / this.cell)
    // Cells of this raster against prev's
    for (let iz = 0; iz < this.nz; iz++) {
      const pz = iz + oz
      for (let ix = 0; ix < this.nx; ix++) {
        const q = iz * this.nx + ix
        const px = ix + ox
        const inPrev = px >= 0 && pz >= 0 && px < prev.nx && pz < prev.nz
        const pq = inPrev ? pz * prev.nx + px : -1
        const near = this.dist[q] < reach || (pq >= 0 && prev.dist[pq] < reach)
        if (!near) continue
        const a = this.dist[q] < reach ? this.label[q] : -1
        const b = pq >= 0 && prev.dist[pq] < reach ? prev.label[pq] : -1
        if (a === b) continue
        if (a >= 0) out.add(a)
        if (b >= 0) out.add(b)
      }
    }
    // Prev's corridor cells outside this raster: their owners lost that ground
    for (let pz = 0; pz < prev.nz; pz++) {
      const iz = pz - oz
      for (let px = 0; px < prev.nx; px++) {
        const ix = px - ox
        if (ix >= 0 && iz >= 0 && ix < this.nx && iz < this.nz) continue
        const pq = pz * prev.nx + px
        if (prev.dist[pq] < reach && prev.label[pq] >= 0) out.add(prev.label[pq])
      }
    }
    return out
  }

  private cellOf(x: number, z: number): number {
    const ix = Math.round((x - this.bounds.minX) / this.cell)
    const iz = Math.round((z - this.bounds.minZ) / this.cell)
    if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) return -1
    return iz * this.nx + ix
  }

  /** The chunk owning the ground at (x, z), -1 beyond the raster */
  ownerAt(x: number, z: number): number {
    const q = this.cellOf(x, z)
    return q < 0 ? -1 : this.label[q]
  }

  /** Approximate distance to the route (the raster's), Infinity beyond it */
  distAt(x: number, z: number): number {
    const q = this.cellOf(x, z)
    return q < 0 ? Infinity : this.dist[q]
  }

  /** The chunks owning corridor ground within r metres of (x, z) */
  chunksNear(x: number, z: number, r: number): Set<number> {
    const out = new Set<number>()
    const c = this.cell
    const n = Math.ceil(r / c)
    const cx = Math.round((x - this.bounds.minX) / c)
    const cz = Math.round((z - this.bounds.minZ) / c)
    for (let iz = Math.max(0, cz - n); iz <= Math.min(this.nz - 1, cz + n); iz++) {
      for (let ix = Math.max(0, cx - n); ix <= Math.min(this.nx - 1, cx + n); ix++) {
        if ((ix - cx) * (ix - cx) + (iz - cz) * (iz - cz) > n * n) continue
        const q = iz * this.nx + ix
        if (this.label[q] >= 0 && this.dist[q] < NEIGHBOUR_REACH_M) out.add(this.label[q])
      }
    }
    return out
  }

  /**
   * Chunk k's ground grown by `margin` metres, as a fast test, with its bounding box: what a
   * chunk build reads (points, tiles) so that everything near its edge comes out as in the
   * neighbour's build
   */
  region(k: number, margin: number): OwnerRegion {
    const r = Math.max(0, Math.ceil(margin / this.cell))
    let x0 = Infinity
    let x1 = -Infinity
    let z0 = Infinity
    let z1 = -Infinity
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < this.nx; ix++) {
        if (this.label[iz * this.nx + ix] !== k) continue
        if (ix < x0) x0 = ix
        if (ix > x1) x1 = ix
        if (iz < z0) z0 = iz
        if (iz > z1) z1 = iz
      }
    }
    if (x0 > x1) {
      const empty: OwnerRegion = { k, has: () => false, owns: () => false, bounds: { minX: 0, minZ: 0, maxX: -1, maxZ: -1 } }
      return empty
    }
    x0 = Math.max(0, x0 - r)
    z0 = Math.max(0, z0 - r)
    x1 = Math.min(this.nx - 1, x1 + r)
    z1 = Math.min(this.nz - 1, z1 + r)
    const w = x1 - x0 + 1
    const h = z1 - z0 + 1
    // Separable square dilation of the chunk's cells by r
    const own = new Uint8Array(w * h)
    for (let iz = 0; iz < h; iz++) for (let ix = 0; ix < w; ix++) own[iz * w + ix] = this.label[(iz + z0) * this.nx + ix + x0] === k ? 1 : 0
    const tmp = new Uint8Array(w * h)
    for (let iz = 0; iz < h; iz++) {
      let last = -Infinity
      for (let ix = 0; ix < w; ix++) {
        if (own[iz * w + ix]) last = ix
        if (ix - last <= r) tmp[iz * w + ix] = 1
      }
      last = Infinity
      for (let ix = w - 1; ix >= 0; ix--) {
        if (own[iz * w + ix]) last = ix
        if (last - ix <= r) tmp[iz * w + ix] = 1
      }
    }
    const grown = new Uint8Array(w * h)
    for (let ix = 0; ix < w; ix++) {
      let last = -Infinity
      for (let iz = 0; iz < h; iz++) {
        if (tmp[iz * w + ix]) last = iz
        if (iz - last <= r) grown[iz * w + ix] = 1
      }
      last = Infinity
      for (let iz = h - 1; iz >= 0; iz--) {
        if (tmp[iz * w + ix]) last = iz
        if (last - iz <= r) grown[iz * w + ix] = 1
      }
    }
    const { minX, minZ } = this.bounds
    const cell = this.cell
    return {
      k,
      mask: { minX, minZ, cell, x0, z0, w, h, grown },
      bounds: { minX: minX + (x0 - 0.5) * cell, minZ: minZ + (z0 - 0.5) * cell, maxX: minX + (x1 + 0.5) * cell, maxZ: minZ + (z1 + 0.5) * cell },
      has: (x, z) => {
        const ix = Math.round((x - minX) / cell) - x0
        const iz = Math.round((z - minZ) / cell) - z0
        return ix >= 0 && iz >= 0 && ix < w && iz < h && grown[iz * w + ix] === 1
      },
      owns: (x, z) => this.ownerAt(x, z) === k,
    }
  }
}

/** A region's grown ground as plain data (the worker rebuilds `has` from it: regionHas) */
export interface RegionMask {
  minX: number
  minZ: number
  cell: number
  x0: number
  z0: number
  w: number
  h: number
  grown: Uint8Array
}

/** `has` for a region's mask */
export function regionHas(m: RegionMask): (x: number, z: number) => boolean {
  return (x, z) => {
    const ix = Math.round((x - m.minX) / m.cell) - m.x0
    const iz = Math.round((z - m.minZ) / m.cell) - m.z0
    return ix >= 0 && iz >= 0 && ix < m.w && iz < m.h && m.grown[iz * m.w + ix] === 1
  }
}

export interface OwnerRegion {
  k: number
  /** The grown ground as data (absent for an empty region) */
  mask?: RegionMask
  /** Inside the chunk's ground grown by the margin */
  has(x: number, z: number): boolean
  /** The chunk's own ground (one owner per point) */
  owns(x: number, z: number): boolean
  bounds: Bounds
}

export interface StreamPlan {
  ranges: readonly ChunkRange[]
  owners: Pick<ChunkOwners, 'chunksNear'>
  /** The route's point at metres s (local x, z) */
  at(s: number): { x: number; z: number }
}

export interface WindowOptions {
  ahead?: number
  behind?: number
  /** Chunks owning ground within this of the rider are built whatever their place on the route */
  nearR?: number
}

/**
 * The chunks to have built with the rider at metres s, nearest first: the window along the
 * route (behind .. ahead), plus every chunk owning ground within `nearR` of the rider, which is
 * where the route comes back near itself (hairpins above, an out-and-back, a loop's start)
 */
export function requiredChunks(plan: StreamPlan, s: number, { ahead = AHEAD_M, behind = BEHIND_M, nearR = NEAR_R_M }: WindowOptions = {}): number[] {
  const { ranges } = plan
  const prio = new Map<number, number>()
  const want = (k: number, p: number) => {
    const cur = prio.get(k)
    if (cur === undefined || p < cur) prio.set(k, p)
  }
  for (const k of chunksOver(ranges, s - behind, s + ahead)) {
    const r = ranges[k]
    // Along the route from the rider to the chunk (0 for the rider's own); the cameras look
    // ahead, so behind waits for the next 5 km ahead
    want(k, s < r.s0 ? r.s0 - s : s >= r.s1 ? s - r.s1 + BEHIND_WAIT_M : 0)
  }
  // Ground beside the rider from another part of the route: right after the rider's own chunk
  const p = plan.at(s)
  for (const k of plan.owners.chunksNear(p.x, p.z, nearR)) if (!prio.has(k)) want(k, 1)
  return [...prio.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]).map(([k]) => k)
}

/** Chunks kept while loaded (the required set with some slack, so an edge never flickers) */
export function keptChunks(plan: StreamPlan, s: number, o: WindowOptions = {}): Set<number> {
  return new Set(requiredChunks(plan, s, { ahead: (o.ahead ?? AHEAD_M) + KEEP_SLACK_M, behind: (o.behind ?? BEHIND_M) + KEEP_SLACK_M, nearR: (o.nearR ?? NEAR_R_M) + KEEP_SLACK_M }))
}

/** The chunks that must be built before the rider can start at metres s (the ground the cameras see first) */
export function startChunks(plan: StreamPlan, s: number): number[] {
  const set = new Set<number>(chunksOver(plan.ranges, s - START_BEHIND_M, s + START_AHEAD_M))
  const p = plan.at(s)
  for (const k of plan.owners.chunksNear(p.x, p.z, START_NEAR_R_M)) set.add(k)
  return requiredChunks(plan, s).filter((k) => set.has(k))
}

/** What to do now: chunks to build (in order) and loaded chunks to free */
export function streamStep(plan: StreamPlan, s: number, loaded: ReadonlySet<number>, o: WindowOptions = {}): { build: number[]; free: number[] } {
  const build = requiredChunks(plan, s, o).filter((k) => !loaded.has(k))
  const keep = keptChunks(plan, s, o)
  const free = [...loaded].filter((k) => !keep.has(k)).sort((a, b) => a - b)
  return { build, free }
}
