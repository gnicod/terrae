// "How far is this point from the road?", two ways:
// - RouteIndex: exact, against every track sample, for short range questions (≤ ~60 m):
//   flattening, corridor culling, keeping trees and houses off the road
// - DistanceField: a 40 m raster of the distance to the road (chamfer transform), for the
//   km-scale questions (which grid points, which tiles, the far ring's seam) where exact
//   doesn't matter and millions of lookups must stay cheap

import type { Track } from './route-track'

export interface Nearest {
  /** Distance to the nearest sample, metres (Infinity when none within the search radius) */
  d: number
  /** Index of that sample, -1 when none */
  i: number
}

export class RouteIndex {
  // Each query visits only occupied rows. Preserve the original west-to-east,
  // then south-to-north cell order for ties on parallel lanes and hairpins.
  private readonly columns = new Map<number, { z: number; samples: number[] }[]>()
  private readonly track: Pick<Track, 'n' | 'x' | 'z' | 's'>
  private readonly cell: number
  private minColumn = Infinity
  private maxColumn = -Infinity

  constructor(track: Pick<Track, 'n' | 'x' | 'z' | 's'>, cell = 20) {
    this.track = track
    this.cell = cell
    const bins = new Map<number, Map<number, number[]>>()
    for (let i = 0; i < track.n; i++) {
      const x = Math.floor(track.x[i] / cell), z = Math.floor(track.z[i] / cell)
      let col = bins.get(x)
      if (!col) {
        bins.set(x, col = new Map())
        this.minColumn = Math.min(this.minColumn, x)
        this.maxColumn = Math.max(this.maxColumn, x)
      }
      let samples = col.get(z)
      if (!samples) col.set(z, samples = [])
      samples.push(i)
    }
    for (const [x, col] of bins) {
      this.columns.set(x, Array.from(col, ([z, samples]) => ({ z, samples })).sort((a, b) => a.z - b.z))
    }
  }

  /**
   * Nearest track sample within maxR metres. Wide searches grow outward (a sample found within
   * the square searched so far, nearer than its half-width, is the nearest: nothing outside it
   * can be nearer), so a 2 km search near the road costs what a 60 m one does
   */
  nearest(x: number, z: number, maxR = 60): Nearest {
    if (maxR > 160) {
      for (let r = 80; r < maxR; r *= 4) {
        const n = this.nearestIn(x, z, r)
        if (n.i >= 0 && n.d <= r - this.cell) return n
      }
    }
    return this.nearestIn(x, z, maxR)
  }

  private nearestIn(x: number, z: number, maxR: number): Nearest {
    const c = this.cell
    const r = Math.ceil(maxR / c)
    const cx = Math.floor(x / c)
    const cz = Math.floor(z / c)
    let best = maxR * maxR
    let bi = -1
    const t = this.track
    const end = Math.min(cx + r, this.maxColumn)
    for (let a = Math.max(cx - r, this.minColumn); a <= end; a++) {
      const col = this.columns.get(a)
      if (!col || col[0].z > cz + r || col[col.length - 1].z < cz - r) continue
      const xGap = Math.max(0, a * c - x, x - (a + 1) * c)
      if (xGap * xGap >= best) continue
      let lo = 0, hi = col.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (col[mid].z < cz - r) lo = mid + 1
        else hi = mid
      }
      for (let b = lo; b < col.length && col[b].z <= cz + r; b++) {
        const arr = col[b].samples
        for (let q = 0; q < arr.length; q++) {
          const i = arr[q]
          const dx = t.x[i] - x
          const dz = t.z[i] - z
          const d = dx * dx + dz * dz
          if (d < best) {
            best = d
            bi = i
          }
        }
      }
    }
    return bi < 0 ? { d: Infinity, i: -1 } : { d: Math.sqrt(best), i: bi }
  }

  /**
   * Distance to the road as a polyline (segments between samples), not just to the
   * samples: needed under ~4 m where the 4 m sample spacing would matter
   */
  distanceToLine(x: number, z: number, maxR = 60): Nearest {
    return this.project(x, z, maxR)
  }

  /** Return the perpendicular foot for placement. A nearest sample alone
   * can be several metres down the street from the closest point. */
  project(x: number, z: number, maxR = 60): Nearest & { x: number; z: number } {
    const n = this.nearest(x, z, maxR + this.track.s[1])
    if (n.i < 0) return { ...n, x, z }
    const t = this.track
    let px = t.x[n.i]
    let pz = t.z[n.i]
    let best = n.d
    for (const j of [n.i - 1, n.i]) {
      if (j < 0 || j + 1 >= t.n) continue
      const ax = t.x[j]
      const az = t.z[j]
      const bx = t.x[j + 1]
      const bz = t.z[j + 1]
      const vx = bx - ax
      const vz = bz - az
      const len2 = vx * vx + vz * vz
      const u = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / len2)) : 0
      const d = Math.hypot(ax + vx * u - x, az + vz * u - z)
      if (d < best) {
        best = d
        px = ax + vx * u
        pz = az + vz * u
      }
    }
    return best <= maxR ? { d: best, i: n.i, x: px, z: pz } : { d: Infinity, i: -1, x, z }
  }
}

export interface Bounds {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

/** The track's bounding box grown by `pad` metres */
export function trackBounds(track: Track, pad = 0): Bounds {
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (let i = 0; i < track.n; i++) {
    minX = Math.min(minX, track.x[i])
    maxX = Math.max(maxX, track.x[i])
    minZ = Math.min(minZ, track.z[i])
    maxZ = Math.max(maxZ, track.z[i])
  }
  return { minX: minX - pad, minZ: minZ - pad, maxX: maxX + pad, maxZ: maxZ + pad }
}

export class DistanceField {
  readonly cell: number
  readonly nx: number
  readonly nz: number
  readonly bounds: Bounds
  private readonly d: Float32Array

  constructor(track: Track, pad: number, cell = 40) {
    this.cell = cell
    this.bounds = trackBounds(track, pad)
    this.nx = Math.max(2, Math.ceil((this.bounds.maxX - this.bounds.minX) / cell) + 1)
    this.nz = Math.max(2, Math.ceil((this.bounds.maxZ - this.bounds.minZ) / cell) + 1)
    const d = new Float32Array(this.nx * this.nz).fill(Infinity)
    this.d = d
    const { minX, minZ } = this.bounds
    // Seeds: exact distance from each sample to the cell centres around it
    for (let i = 0; i < track.n; i += 2) {
      const gx = Math.round((track.x[i] - minX) / cell)
      const gz = Math.round((track.z[i] - minZ) / cell)
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          const ix = gx + a
          const iz = gz + b
          if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) continue
          const v = Math.hypot(minX + ix * cell - track.x[i], minZ + iz * cell - track.z[i])
          const k = iz * this.nx + ix
          if (v < d[k]) d[k] = v
        }
      }
    }
    // Two-pass chamfer (3x3, 1 and √2 cell weights)
    const c1 = cell
    const c2 = cell * Math.SQRT2
    const nx = this.nx
    for (let iz = 0; iz < this.nz; iz++) {
      for (let ix = 0; ix < nx; ix++) {
        const k = iz * nx + ix
        let v = d[k]
        if (ix > 0) v = Math.min(v, d[k - 1] + c1)
        if (iz > 0) {
          v = Math.min(v, d[k - nx] + c1)
          if (ix > 0) v = Math.min(v, d[k - nx - 1] + c2)
          if (ix < nx - 1) v = Math.min(v, d[k - nx + 1] + c2)
        }
        d[k] = v
      }
    }
    for (let iz = this.nz - 1; iz >= 0; iz--) {
      for (let ix = nx - 1; ix >= 0; ix--) {
        const k = iz * nx + ix
        let v = d[k]
        if (ix < nx - 1) v = Math.min(v, d[k + 1] + c1)
        if (iz < this.nz - 1) {
          v = Math.min(v, d[k + nx] + c1)
          if (ix < nx - 1) v = Math.min(v, d[k + nx + 1] + c2)
          if (ix > 0) v = Math.min(v, d[k + nx - 1] + c2)
        }
        d[k] = v
      }
    }
  }

  /** The raster as plain data (for the worker: DistanceField.fromData) */
  toData(): DistanceFieldData {
    return { cell: this.cell, nx: this.nx, nz: this.nz, bounds: { ...this.bounds }, d: this.d }
  }

  /** A field from its plain data (no track: the worker's copy) */
  static fromData(data: DistanceFieldData): DistanceField {
    const f = Object.create(DistanceField.prototype) as DistanceField
    Object.assign(f, { cell: data.cell, nx: data.nx, nz: data.nz, bounds: data.bounds, d: data.d })
    return f
  }

  /** Approximate distance to the road (bilinear); Infinity outside the field */
  at(x: number, z: number): number {
    const fx = (x - this.bounds.minX) / this.cell
    const fz = (z - this.bounds.minZ) / this.cell
    if (fx < 0 || fz < 0 || fx > this.nx - 1 || fz > this.nz - 1) return Infinity
    const ix = Math.min(this.nx - 2, Math.floor(fx))
    const iz = Math.min(this.nz - 2, Math.floor(fz))
    const tx = fx - ix
    const tz = fz - iz
    const k = iz * this.nx + ix
    const d = this.d
    const top = d[k] + (d[k + 1] - d[k]) * tx
    const bot = d[k + this.nx] + (d[k + this.nx + 1] - d[k + this.nx]) * tx
    return top + (bot - top) * tz
  }
}

/** A DistanceField as plain data */
export interface DistanceFieldData {
  cell: number
  nx: number
  nz: number
  bounds: Bounds
  d: Float32Array
}
