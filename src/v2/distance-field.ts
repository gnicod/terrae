// World v2 distance field (job J4): a raster of the distance from a point to the nearest road EDGE
// (distance to the centre line minus the road's half width, so it is negative on the road), for many
// polylines of different widths. Pure, runs in the world-v2 worker (components/world-v2/world-v2.worker.ts).
//
// Copy of world3d/route-index.ts DistanceField generalised from one track to many lines: seeds are the
// exact distances to the nearby segments (within SEED_CELLS cells, so the first 30 m are exact), then a
// two-pass 3x3 chamfer fills the rest (about 8 % over at the worst angle, which is fine beyond 30 m).
// A per-line offset survives the chamfer because it is added at the seed and propagation only adds steps.

export interface FieldLine {
  x: ArrayLike<number>
  z: ArrayLike<number>
  /** Half the road's width, metres */
  half: number
}

export interface FieldBounds {
  minX: number
  minZ: number
  maxX: number
  maxZ: number
}

export interface FieldInput {
  bounds: FieldBounds
  /** Cell size, metres (default 10) */
  cell?: number
  lines: readonly FieldLine[]
}

export interface DistanceFieldData {
  cell: number
  nx: number
  nz: number
  bounds: FieldBounds
  d: Float32Array
}

export const FIELD_CELL_M = 10
/** Seeds are exact within this many cells of a segment */
const SEED_CELLS = 3
/** A segment wholly outside the bounds seeds this far into them (J13b seams): with SEED_CELLS alone a road 40-60 m past the edge
 *  seeded nothing, the field said "no road" there, and the cell rejected a road its neighbour pulls the shared border to */
export const OUTSIDE_SEED_M = 64

/** Metres to a road edge by class: half the carriageway (a lane is ~3.3 m; a track is narrower) */
export const HALF_WIDTH_M: Record<string, number> = { motorway: 7, primary: 5.5, secondary: 4.5, tertiary: 3.6, residential: 3, path: 1.5 }

export function buildDistanceField(input: FieldInput): DistanceFieldData {
  const cell = input.cell ?? FIELD_CELL_M
  const { minX, minZ, maxX, maxZ } = input.bounds
  const nx = Math.max(2, Math.ceil((maxX - minX) / cell) + 1)
  const nz = Math.max(2, Math.ceil((maxZ - minZ) / cell) + 1)
  const d = new Float32Array(nx * nz).fill(Infinity)
  const R = SEED_CELLS * cell
  for (const line of input.lines) {
    const n = line.x.length
    for (let i = 0; i + 1 < n; i++) {
      const ax = line.x[i]
      const az = line.z[i]
      const bx = line.x[i + 1]
      const bz = line.z[i + 1]
      const outside = Math.max(ax, bx) < minX || Math.min(ax, bx) > maxX || Math.max(az, bz) < minZ || Math.min(az, bz) > maxZ
      const r = outside ? Math.max(R, OUTSIDE_SEED_M) : R
      const ix0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - minX) / cell))
      const ix1 = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + r - minX) / cell))
      const iz0 = Math.max(0, Math.floor((Math.min(az, bz) - r - minZ) / cell))
      const iz1 = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + r - minZ) / cell))
      if (ix0 > ix1 || iz0 > iz1) continue
      const vx = bx - ax
      const vz = bz - az
      const len2 = vx * vx + vz * vz
      for (let iz = iz0; iz <= iz1; iz++) {
        const pz = minZ + iz * cell
        for (let ix = ix0; ix <= ix1; ix++) {
          const px = minX + ix * cell
          const u = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / len2)) : 0
          const v = Math.hypot(ax + vx * u - px, az + vz * u - pz) - line.half
          const k = iz * nx + ix
          if (v < d[k]) d[k] = v
        }
      }
    }
  }
  const c1 = cell
  const c2 = cell * Math.SQRT2
  for (let iz = 0; iz < nz; iz++) {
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
  for (let iz = nz - 1; iz >= 0; iz--) {
    for (let ix = nx - 1; ix >= 0; ix--) {
      const k = iz * nx + ix
      let v = d[k]
      if (ix < nx - 1) v = Math.min(v, d[k + 1] + c1)
      if (iz < nz - 1) {
        v = Math.min(v, d[k + nx] + c1)
        if (ix < nx - 1) v = Math.min(v, d[k + nx + 1] + c2)
        if (ix > 0) v = Math.min(v, d[k + nx - 1] + c2)
      }
      d[k] = v
    }
  }
  return { cell, nx, nz, bounds: { minX, minZ, maxX, maxZ }, d }
}

export class DistanceField {
  readonly cell: number
  readonly nx: number
  readonly nz: number
  readonly bounds: FieldBounds
  private readonly d: Float32Array

  constructor(data: DistanceFieldData) {
    this.cell = data.cell
    this.nx = data.nx
    this.nz = data.nz
    this.bounds = data.bounds
    this.d = data.d
  }

  static build(input: FieldInput): DistanceField {
    return new DistanceField(buildDistanceField(input))
  }

  /** Approximate distance to the nearest road edge (bilinear, negative on a road); Infinity outside the field or with no road near */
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
    if (d[k] === Infinity && d[k + 1] === Infinity && d[k + this.nx] === Infinity && d[k + this.nx + 1] === Infinity) return Infinity
    const top = d[k] + (d[k + 1] - d[k]) * tx
    const bot = d[k + this.nx] + (d[k + this.nx + 1] - d[k + this.nx]) * tx
    return top + (bot - top) * tz
  }
}
