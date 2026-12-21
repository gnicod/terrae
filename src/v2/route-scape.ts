// World v2 ambient soundscape along the route (job P11): v1's per-chunk Soundscape, baked from the live cells as they come.
//
// v1 bakes one byte per 50 m of its route per chunk (lib/world3d/soundscape.ts bakeSoundscape) from the chunk's own lookups. v2 has no
// route chunks: its data arrives as cells while the rider goes. RouteScape keeps ONE Soundscape for the whole route, unknown (0) until a
// cell holds the stretch, and runs v1's own pure bakeSoundscape over the steps a cell touches whenever it arrives (or is replaced, R1 -> R0).
// Pure: no THREE, no DOM. The cell adapter (components/world-v2/scape-feed.ts) turns a CellData + its CellWater into a ScapeCell.
import type { Track } from '../shared/route-track'
import { tangentAt, trackAt } from '../shared/route-track'
import { bakeSoundscape, LAKE_REACH_M, RIVER_REACH_M, SCAPE_STEP_M, SEA_REACH_M, scapeAtS, type Soundscape } from '../shared/soundscape'
import type { CellBounds } from './cells'

/** v1 world-chunk builtUpAt: this many buildings in the 5 x 5 block of BUILT_CELL_M cells around the point make it built-up (or a residential ground) */
export const BUILT_CELL_M = 45
export const BUILT_MIN_BUILDINGS = 3
export const RESIDENTIAL_CODE = 5
/** The widest reach any lookup asks for: a cell's data counts for steps this far outside its bounds */
const REACH_M = Math.max(LAKE_REACH_M, SEA_REACH_M, RIVER_REACH_M)
const key = (cx: number, cz: number) => (cx + 50000) * 100000 + cz + 50000

/** What one live cell tells about its sound (the adapter builds it from the cell's tile, buildings and water) */
export interface ScapeCell {
  bounds: CellBounds
  /** One point (x, z) per building footprint, flat */
  buildings: ArrayLike<number>
  /** The ground code inside the cell's bounds (mvt-classes GROUND_CODE; 0 where unknown) */
  ground(x: number, z: number): number
  /** Distances from this cell's own water, Infinity beyond maxR: any lake or the sea, the sea, the river centre lines */
  shoreDist(x: number, z: number, maxR: number): number
  seaDist(x: number, z: number, maxR: number): number
  riverDist(x: number, z: number, maxR: number): number
}

interface Held {
  cell: ScapeCell
  /** Building counts per BUILT_CELL_M cell */
  counts: Map<number, number>
}

export class RouteScape {
  readonly track: Track
  readonly soundscape: Soundscape
  private readonly cells = new Map<string, Held>()
  /** Step i is known once a cell holds its position */
  private readonly known: Uint8Array
  private readonly px: Float64Array
  private readonly pz: Float64Array
  private readonly nx: Float64Array
  private readonly nz: Float64Array
  private fed = { cells: 0, rebaked: 0, lastMs: 0 }

  constructor(track: Track) {
    this.track = track
    const n = Math.max(1, Math.ceil(track.total / SCAPE_STEP_M))
    this.soundscape = { s0: 0, flags: new Uint8Array(n) }
    this.known = new Uint8Array(n)
    this.px = new Float64Array(n)
    this.pz = new Float64Array(n)
    this.nx = new Float64Array(n)
    this.nz = new Float64Array(n)
    this.locate(0, n - 1)
  }

  /** Where the route is at the middle of steps lo..hi now: the overlay track settles onto its roads as cells arrive */
  private locate(lo: number, hi: number): void {
    if (this.track.n < 2) return
    for (let i = lo; i <= hi; i++) {
      const s = Math.min(this.track.total, (i + 0.5) * SCAPE_STEP_M)
      const p = trackAt(this.track, s)
      const [tx, tz] = tangentAt(this.track, s)
      this.px[i] = p.x
      this.pz[i] = p.z
      this.nx[i] = tz
      this.nz[i] = -tx
    }
  }

  stats() {
    let k = 0
    for (const v of this.known) k += v
    return { ...this.fed, steps: this.known.length, known: k }
  }

  /** Retain the immutable water and building indices when the rider turns.
   * Each step is classified once, even at a junction on a cell boundary. */
  retrack(track: Track): RouteScape {
    const next = new RouteScape(track)
    for (const [id, held] of this.cells) next.cells.set(id, held)
    next.fed.cells = next.cells.size
    let start = -1
    for (let i = 0; i <= next.known.length; i++) {
      if (i < next.known.length && next.holder(next.px[i], next.pz[i])) {
        next.known[i] = 1
        if (start < 0) start = i
      } else if (start >= 0) {
        next.bake(start, i - 1)
        start = -1
      }
    }
    return next
  }

  /** Keep the bytes of a past stretch but release the tile and its indices. */
  release(id: string): void {
    this.cells.delete(id)
  }

  /** A cell went live (or was replaced under the same key): its stretch and the steps its water or houses reach are baked again */
  addCell(id: string, cell: ScapeCell): void {
    const t0 = performance.now()
    const counts = new Map<number, number>()
    const b = cell.buildings
    for (let i = 0; i + 1 < b.length; i += 2) {
      const k = key(Math.floor(b[i] / BUILT_CELL_M), Math.floor(b[i + 1] / BUILT_CELL_M))
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    this.cells.set(id, { cell, counts })
    this.fed.cells++
    const bb = cell.bounds
    this.locate(0, this.known.length - 1)
    let lo = -1
    let hi = -1
    for (let i = 0; i < this.known.length; i++) {
      const x = this.px[i]
      const z = this.pz[i]
      if (x < bb.minX - REACH_M || x > bb.maxX + REACH_M || z < bb.minZ - REACH_M || z > bb.maxZ + REACH_M) continue
      if (lo < 0) lo = i
      hi = i
      if (x >= bb.minX && x <= bb.maxX && z >= bb.minZ && z <= bb.maxZ) this.known[i] = 1
    }
    if (lo >= 0) this.bake(lo, hi)
    this.fed.lastMs = performance.now() - t0
  }

  /** The cell with the point inside its bounds */
  private holder(x: number, z: number): Held | null {
    for (const h of this.cells.values()) {
      const b = h.cell.bounds
      if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) return h
    }
    return null
  }

  private near(x: number, z: number, r: number): Held[] {
    const out: Held[] = []
    for (const h of this.cells.values()) {
      const b = h.cell.bounds
      if (x >= b.minX - r && x <= b.maxX + r && z >= b.minZ - r && z <= b.maxZ + r) out.push(h)
    }
    return out
  }

  private builtUp(x: number, z: number): boolean {
    const h = this.holder(x, z)
    if (h && h.cell.ground(x, z) === RESIDENTIAL_CODE) return true
    let n = 0
    const cx = Math.floor(x / BUILT_CELL_M)
    const cz = Math.floor(z / BUILT_CELL_M)
    for (const c of this.near(x, z, 2 * BUILT_CELL_M)) {
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) n += c.counts.get(key(cx + i, cz + j)) ?? 0
    }
    return n >= BUILT_MIN_BUILDINGS
  }

  private minDist(x: number, z: number, r: number, pick: (c: ScapeCell) => (x: number, z: number, r: number) => number): number {
    let best = Infinity
    for (const h of this.near(x, z, r)) best = Math.min(best, pick(h.cell)(x, z, r))
    return best
  }

  /** v1's bakeSoundscape over steps lo..hi (inclusive), keeping the byte of every step no cell holds yet at 0 */
  private bake(lo: number, hi: number): void {
    const s0 = lo * SCAPE_STEP_M
    const part = bakeSoundscape(s0, (hi + 1) * SCAPE_STEP_M, {
      at: (s) => {
        const i = Math.min(this.known.length - 1, Math.floor(s / SCAPE_STEP_M))
        return { x: this.px[i], z: this.pz[i], nx: this.nx[i], nz: this.nz[i] }
      },
      builtUp: (x, z) => this.builtUp(x, z),
      shoreDist: (x, z, r) => this.minDist(x, z, r, (c) => c.shoreDist.bind(c)),
      seaDist: (x, z, r) => this.minDist(x, z, r, (c) => c.seaDist.bind(c)),
      riverDist: (x, z, r) => this.minDist(x, z, r, (c) => c.riverDist.bind(c)),
      ground: (x, z) => this.holder(x, z)?.cell.ground(x, z) ?? 0,
    })
    for (let i = lo; i <= hi; i++) {
      this.soundscape.flags[i] = this.known[i] ? part.flags[i - lo] : 0
      this.fed.rebaked++
    }
  }

  /** The bits at a distance along the route (0 where no cell holds the stretch yet) */
  at(s: number): number {
    return scapeAtS(this.soundscape, s)
  }
}
