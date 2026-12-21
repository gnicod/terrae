// World v2 water geometry (job J8), pure: where water is, how far the shore is, the shore as points.
//
// A water body is a set of polygon pieces (an MVT tile clips a lake into pieces, each with a buffer).
// WaterShape answers "inside any piece" and "distance to the real shore" with two small hashes, so a
// terrain vertex costs a handful of edge tests, not the whole outline of a lake. Cut edges (a tile clip,
// not a shore) count for "inside" but never for the shore distance. Even-odd per piece.
// Copies of v1 ideas: world3d/water.ts inWater / lakeLevel / ShoreIndex / segPoints (v1 stays untouched).

export type Pt = [number, number]

export interface WaterPieceLike {
  /** Outer ring then holes, session metres */
  rings: Pt[][]
  /** Per ring, per edge k -> k+1: the edge is a tile clip, not a shore */
  cut?: boolean[][]
  sea?: boolean
}

const ROW_M = 32

export interface ShoreSeg {
  ax: number
  az: number
  bx: number
  bz: number
}

export class WaterShape {
  readonly minX: number
  readonly minZ: number
  readonly maxX: number
  readonly maxZ: number
  /** Edges by z row (every edge, for the inside test) */
  private readonly rows = new Map<number, number[]>()
  /** Real shore edges by 2D bucket */
  private readonly shoreB = new Map<number, number[]>()
  private readonly ex: number[] = []
  private readonly ez: number[] = []
  private readonly fx: number[] = []
  private readonly fz: number[] = []
  private readonly piece: number[] = []
  private readonly isShore: boolean[] = []
  private readonly parity: Uint8Array
  readonly pieces: number

  constructor(pieces: readonly WaterPieceLike[]) {
    this.pieces = pieces.length
    this.parity = new Uint8Array(Math.max(1, pieces.length))
    let minX = Infinity
    let minZ = Infinity
    let maxX = -Infinity
    let maxZ = -Infinity
    pieces.forEach((p, pi) => {
      p.rings.forEach((ring, ri) => {
        const n = ring.length
        for (let i = 0; i < n; i++) {
          const a = ring[i]
          const b = ring[(i + 1) % n]
          if (a[0] < minX) minX = a[0]
          if (a[0] > maxX) maxX = a[0]
          if (a[1] < minZ) minZ = a[1]
          if (a[1] > maxZ) maxZ = a[1]
          const k = this.ex.length
          this.ex.push(a[0])
          this.ez.push(a[1])
          this.fx.push(b[0])
          this.fz.push(b[1])
          this.piece.push(pi)
          const shore = !(p.cut && p.cut[ri] && p.cut[ri][i])
          this.isShore.push(shore)
          const r0 = Math.floor(Math.min(a[1], b[1]) / ROW_M)
          const r1 = Math.floor(Math.max(a[1], b[1]) / ROW_M)
          for (let r = r0; r <= r1; r++) {
            let list = this.rows.get(r)
            if (!list) this.rows.set(r, (list = []))
            list.push(k)
          }
          if (shore) {
            const i0 = Math.floor(Math.min(a[0], b[0]) / ROW_M)
            const i1 = Math.floor(Math.max(a[0], b[0]) / ROW_M)
            for (let ci = i0; ci <= i1; ci++) {
              for (let r = r0; r <= r1; r++) {
                const kk = ci * 1048576 + r
                let list = this.shoreB.get(kk)
                if (!list) this.shoreB.set(kk, (list = []))
                list.push(k)
              }
            }
          }
        }
      })
    })
    this.minX = minX
    this.minZ = minZ
    this.maxX = maxX
    this.maxZ = maxZ
  }

  get empty(): boolean {
    return this.ex.length === 0
  }

  /** Inside any piece */
  inside(x: number, z: number): boolean {
    if (x < this.minX || x > this.maxX || z < this.minZ || z > this.maxZ) return false
    const list = this.rows.get(Math.floor(z / ROW_M))
    if (!list) return false
    const par = this.parity
    if (par.length > 1) par.fill(0)
    else par[0] = 0
    for (const k of list) {
      const zi = this.ez[k]
      const zj = this.fz[k]
      if (zi > z === zj > z) continue
      const xi = this.ex[k]
      const xj = this.fx[k]
      if (x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) par[this.piece[k]] ^= 1
    }
    for (let i = 0; i < par.length; i++) if (par[i]) return true
    return false
  }

  /** Distance to the nearest real shore edge, exact up to `reach` (<= ROW_M), Infinity beyond */
  shoreDist(x: number, z: number, reach = ROW_M): number {
    const ci = Math.floor(x / ROW_M)
    const cj = Math.floor(z / ROW_M)
    const span = Math.ceil(reach / ROW_M)
    let best = Infinity
    for (let a = ci - span; a <= ci + span; a++) {
      for (let c = cj - span; c <= cj + span; c++) {
        const list = this.shoreB.get(a * 1048576 + c)
        if (!list) continue
        for (const k of list) {
          const dx = this.fx[k] - this.ex[k]
          const dz = this.fz[k] - this.ez[k]
          const l2 = dx * dx + dz * dz
          const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - this.ex[k]) * dx + (z - this.ez[k]) * dz) / l2)) : 0
          const d = Math.hypot(x - (this.ex[k] + dx * u), z - (this.ez[k] + dz * u))
          if (d < best) best = d
        }
      }
    }
    return best <= reach ? best : Infinity
  }

  /** Signed distance to the shore: positive inside, negative outside, +-Infinity beyond `reach` */
  signedDist(x: number, z: number, reach = ROW_M): number {
    const d = this.shoreDist(x, z, reach)
    const inn = this.inside(x, z)
    if (!Number.isFinite(d)) return inn ? Infinity : -Infinity
    return inn ? d : -d
  }

  /** Real shore segments (cut edges left out) */
  shoreSegs(): ShoreSeg[] {
    const out: ShoreSeg[] = []
    for (let k = 0; k < this.ex.length; k++) if (this.isShore[k]) out.push({ ax: this.ex[k], az: this.ez[k], bx: this.fx[k], bz: this.fz[k] })
    return out
  }
}

/** Points every `step` metres along the segments, each with the unit normal (left of travel) */
export function segmentPoints(segs: readonly ShoreSeg[], step = 12): Array<{ x: number; z: number; nx: number; nz: number }> {
  const out: Array<{ x: number; z: number; nx: number; nz: number }> = []
  for (const s of segs) {
    const dx = s.bx - s.ax
    const dz = s.bz - s.az
    const len = Math.hypot(dx, dz)
    if (len < 1e-6) continue
    const n = Math.max(1, Math.round(len / step))
    for (let i = 0; i < n; i++) {
      const u = i / n
      out.push({ x: s.ax + dx * u, z: s.az + dz * u, nx: -dz / len, nz: dx / len })
    }
  }
  return out
}

/** A lake's level from DEM heights sampled along its shore: the 20th percentile (robust to noise and dams) */
export function percentileLevel(heights: readonly number[], q = 0.2): number | null {
  const v = heights.filter((h) => Number.isFinite(h)).sort((a, b) => a - b)
  if (!v.length) return null
  return v[Math.floor((v.length - 1) * q)]
}

/** Bounding box [minX, minZ, maxX, maxZ] of rings */
export function ringsBox(rings: ReadonlyArray<ReadonlyArray<Pt>>): [number, number, number, number] {
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const r of rings) {
    for (const [x, z] of r) {
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
  }
  return [minX, minZ, maxX, maxZ]
}
