// World v2 terrain sampler (job J9), pure: the height of the DRAWN cell terrain (the carved, road-pulled
// triangulation) at any point, so a house stands on the ground the rider sees and not on the raw DEM.
//
// Triangles are binned into a 32 m hash (counting sort into typed arrays, in pieces), a query tests the
// few triangles of its bin and interpolates barycentrically. Outside the cell's triangles the caller's
// fallback answers (the same height function the terrain vertices came from).
import { pause, type Steps } from '../shared/steps'

const BIN_M = 32

export class TerrainSampler {
  private readonly xz: ArrayLike<number>
  private readonly y: (i: number) => number
  private readonly tris: ArrayLike<number>
  private readonly x0: number
  private readonly z0: number
  private readonly nx: number
  private readonly nz: number
  private start = new Int32Array(0)
  private list = new Int32Array(0)
  private readonly fallback: (x: number, z: number) => number

  /** `xz`: x,z pairs; `y(i)`: height of vertex i; `tris`: vertex index triples; `bounds`: the area the bins cover */
  constructor(xz: ArrayLike<number>, y: (i: number) => number, tris: ArrayLike<number>, bounds: { minX: number; maxX: number; minZ: number; maxZ: number }, fallback: (x: number, z: number) => number) {
    this.xz = xz
    this.y = y
    this.tris = tris
    this.fallback = fallback
    this.x0 = bounds.minX - BIN_M
    this.z0 = bounds.minZ - BIN_M
    this.nx = Math.ceil((bounds.maxX - bounds.minX) / BIN_M) + 3
    this.nz = Math.ceil((bounds.maxZ - bounds.minZ) / BIN_M) + 3
  }

  /** Bin the triangles (two passes, each a piece per ~1k triangles) */
  *index(): Steps<void> {
    const { xz, tris, nx, nz } = this
    const nt = Math.floor(tris.length / 3)
    const count = new Int32Array(nx * nz + 1)
    const range = (t: number, out: number[]) => {
      let a = Infinity
      let b = -Infinity
      let c = Infinity
      let d = -Infinity
      for (let k = 0; k < 3; k++) {
        const v = tris[3 * t + k]
        const x = xz[2 * v]
        const z = xz[2 * v + 1]
        if (x < a) a = x
        if (x > b) b = x
        if (z < c) c = z
        if (z > d) d = z
      }
      out[0] = Math.max(0, Math.floor((a - this.x0) / BIN_M))
      out[1] = Math.min(nx - 1, Math.floor((b - this.x0) / BIN_M))
      out[2] = Math.max(0, Math.floor((c - this.z0) / BIN_M))
      out[3] = Math.min(nz - 1, Math.floor((d - this.z0) / BIN_M))
    }
    const r = [0, 0, 0, 0]
    for (let t = 0; t < nt; t++) {
      if (pause(t, 1024)) yield
      range(t, r)
      for (let i = r[0]; i <= r[1]; i++) for (let j = r[2]; j <= r[3]; j++) count[j * nx + i + 1]++
    }
    for (let i = 0; i < nx * nz; i++) count[i + 1] += count[i]
    this.start = count
    const fill = count.slice(0, nx * nz)
    this.list = new Int32Array(count[nx * nz])
    for (let t = 0; t < nt; t++) {
      if (pause(t, 1024)) yield
      range(t, r)
      for (let i = r[0]; i <= r[1]; i++) for (let j = r[2]; j <= r[3]; j++) this.list[fill[j * nx + i]++] = t
    }
  }

  /** The triangle under (x, z) with its barycentric weights, or false (J13 conform pass); `out` is [ia, ib, ic, wa, wb, wc, triangle] */
  locate(x: number, z: number, out: number[]): boolean {
    const i = Math.floor((x - this.x0) / BIN_M)
    const j = Math.floor((z - this.z0) / BIN_M)
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || this.list.length === 0) return false
    // The conform pass walks along roads: the last triangle found usually holds the next point. Strictly inside it is the
    // only answer (the triangles do not overlap), so the hint never changes the result
    if (this.hint >= 0 && this.hint * 3 < this.tris.length && this.test(this.hint, x, z, out, 1e-6)) return true
    const b = j * this.nx + i
    for (let k = this.start[b]; k < this.start[b + 1]; k++) {
      const t = this.list[k]
      if (this.test(t, x, z, out, -1e-6)) {
        this.hint = t
        return true
      }
    }
    return false
  }

  private hint = -1

  private test(t: number, x: number, z: number, out: number[], e: number): boolean {
    const { xz, tris } = this
    const ia = tris[3 * t]
    const ib = tris[3 * t + 1]
    const ic = tris[3 * t + 2]
    const det = (xz[2 * ib + 1] - xz[2 * ic + 1]) * (xz[2 * ia] - xz[2 * ic]) + (xz[2 * ic] - xz[2 * ib]) * (xz[2 * ia + 1] - xz[2 * ic + 1])
    if (Math.abs(det) < 1e-9) return false
    const u = ((xz[2 * ib + 1] - xz[2 * ic + 1]) * (x - xz[2 * ic]) + (xz[2 * ic] - xz[2 * ib]) * (z - xz[2 * ic + 1])) / det
    const v = ((xz[2 * ic + 1] - xz[2 * ia + 1]) * (x - xz[2 * ic]) + (xz[2 * ia] - xz[2 * ic]) * (z - xz[2 * ic + 1])) / det
    const w = 1 - u - v
    if (u < e || v < e || w < e) return false
    out[0] = ia
    out[1] = ib
    out[2] = ic
    out[3] = u
    out[4] = v
    out[5] = w
    out[6] = t
    return true
  }

  /** The height of vertex i (GP3 geomorph reads it after locate) */
  heightOf(i: number): number {
    return this.y(i)
  }

  /** The vertex indices of the triangle under (x, z), or null (the road probe's diagnosis) */
  triangleAt(x: number, z: number): [number, number, number] | null {
    const i = Math.floor((x - this.x0) / BIN_M)
    const j = Math.floor((z - this.z0) / BIN_M)
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || this.list.length === 0) return null
    const b = j * this.nx + i
    const { xz, tris } = this
    for (let k = this.start[b]; k < this.start[b + 1]; k++) {
      const t = this.list[k]
      const ia = tris[3 * t]
      const ib = tris[3 * t + 1]
      const ic = tris[3 * t + 2]
      const det = (xz[2 * ib + 1] - xz[2 * ic + 1]) * (xz[2 * ia] - xz[2 * ic]) + (xz[2 * ic] - xz[2 * ib]) * (xz[2 * ia + 1] - xz[2 * ic + 1])
      if (Math.abs(det) < 1e-9) continue
      const u = ((xz[2 * ib + 1] - xz[2 * ic + 1]) * (x - xz[2 * ic]) + (xz[2 * ic] - xz[2 * ib]) * (z - xz[2 * ic + 1])) / det
      const v = ((xz[2 * ic + 1] - xz[2 * ia + 1]) * (x - xz[2 * ic]) + (xz[2 * ia] - xz[2 * ic]) * (z - xz[2 * ic + 1])) / det
      if (u < -1e-6 || v < -1e-6 || 1 - u - v < -1e-6) continue
      return [ia, ib, ic]
    }
    return null
  }

  /** The drawn terrain's height at (x, z); the fallback outside the triangles */
  heightAt(x: number, z: number): number {
    const i = Math.floor((x - this.x0) / BIN_M)
    const j = Math.floor((z - this.z0) / BIN_M)
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || this.list.length === 0) return this.fallback(x, z)
    const b = j * this.nx + i
    const { xz, tris } = this
    for (let k = this.start[b]; k < this.start[b + 1]; k++) {
      const t = this.list[k]
      const ia = tris[3 * t]
      const ib = tris[3 * t + 1]
      const ic = tris[3 * t + 2]
      const ax = xz[2 * ia]
      const az = xz[2 * ia + 1]
      const bx = xz[2 * ib]
      const bz = xz[2 * ib + 1]
      const cx = xz[2 * ic]
      const cz = xz[2 * ic + 1]
      const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
      if (Math.abs(det) < 1e-9) continue
      const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / det
      const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / det
      const w = 1 - u - v
      const e = -1e-6
      if (u < e || v < e || w < e) continue
      return u * this.y(ia) + v * this.y(ib) + w * this.y(ic)
    }
    return this.fallback(x, z)
  }
}
