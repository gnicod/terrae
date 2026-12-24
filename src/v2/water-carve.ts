// World v2 water carve (job J8), pure: the ground under and beside water, from one level per body.
//
// A lake / the sea is a level; the ground under it is a bowl (L - 0.3 at the shore, L - 1.5 six metres in and beyond) and the bank beside it eases from L - 0.3 to the DEM over 6 m, widening on steep lake banks. A river is
// a trough along its centre line: L - depth inside the half width, a bank easing to the DEM over RIVER_BANK_M.
// The same function gives the height of a border vertex in every cell (the DEM is session-wide), so a
// shore crossing a cell edge never cracks.
import { smoothstep } from './cell-terrain'
import type { WaterShape } from './water-geom'

/** Shore ease, metres (inside and outside) */
export const SHORE_EASE_M = 6
/** Bowl depth at the shore and six metres in */
export const SHORE_DEPTH_M = 0.3
export const BOWL_DEPTH_M = 1.5
export const RIVER_BANK_M = 5

// Keep the shallow underwater shelf and the coast unchanged. A reservoir
// can sit metres below the DEM at its mapped edge. Spread the rise inland
// instead of forcing the entire height change into the first six metres.
export const LAKE_BANK_M = 28

export interface CarveBody {
  sea?: boolean
  level: number
  shape: WaterShape
}

/** A river run: points about 10 m apart with the level and the half width at each */
export interface RiverRun {
  x: Float64Array
  z: Float64Array
  level: Float32Array
  half: Float32Array
  /** P9: the colour class index of this run (cell-water.ts) */
  cls?: number
}

export class RiverIndex {
  private readonly b = new Map<number, Array<{ run: number; i: number }>>()
  private readonly runs: readonly RiverRun[]
  constructor(runs: readonly RiverRun[]) {
    this.runs = runs
    runs.forEach((r, run) => {
      for (let i = 0; i + 1 < r.x.length; i++) {
        const reach = Math.max(r.half[i], r.half[i + 1]) + RIVER_BANK_M
        const i0 = Math.floor((Math.min(r.x[i], r.x[i + 1]) - reach) / 32)
        const i1 = Math.floor((Math.max(r.x[i], r.x[i + 1]) + reach) / 32)
        const j0 = Math.floor((Math.min(r.z[i], r.z[i + 1]) - reach) / 32)
        const j1 = Math.floor((Math.max(r.z[i], r.z[i + 1]) + reach) / 32)
        for (let a = i0; a <= i1; a++) {
          for (let c = j0; c <= j1; c++) {
            const k = a * 1048576 + c
            let list = this.b.get(k)
            if (!list) this.b.set(k, (list = []))
            list.push({ run, i })
          }
        }
      }
    })
  }

  /** The nearest centre line point: distance, level and half width there (null when no segment reaches) */
  nearest(x: number, z: number): { d: number; level: number; half: number } | null {
    const list = this.b.get(Math.floor(x / 32) * 1048576 + Math.floor(z / 32))
    if (!list) return null
    let best: { d: number; level: number; half: number } | null = null
    for (const { run, i } of list) {
      const r = this.runs[run]
      const dx = r.x[i + 1] - r.x[i]
      const dz = r.z[i + 1] - r.z[i]
      const l2 = dx * dx + dz * dz
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - r.x[i]) * dx + (z - r.z[i]) * dz) / l2)) : 0
      const d = Math.hypot(x - (r.x[i] + dx * u), z - (r.z[i] + dz * u))
      const half = r.half[i] + (r.half[i + 1] - r.half[i]) * u
      if (d <= half + RIVER_BANK_M && (!best || d - half < best.d - best.half)) best = { d, level: r.level[i] + (r.level[i + 1] - r.level[i]) * u, half }
    }
    return best
  }
}

/** Ground height at (x, z): the DEM carved by the cell's still bodies and rivers */
export function carveHeight(dem: number, x: number, z: number, bodies: readonly CarveBody[], rivers: RiverIndex | null): number {
  let h = dem
  for (const b of bodies) {
    const s = b.shape
    const reach = b.sea ? SHORE_EASE_M : LAKE_BANK_M
    if (x < s.minX - reach || x > s.maxX + reach || z < s.minZ - reach || z > s.maxZ + reach) continue
    const sd = s.signedDist(x, z, reach)
    const L = b.level
    if (sd >= 0) {
      // Only the first SHORE_EASE_M metres depend on the shore: a tile clips a lake at its buffer, so a vertex
      // far from the shore must not care how far the shore is (two cells would disagree on it)
      const deep = Number.isFinite(sd) ? sd : SHORE_EASE_M
      const bowl = L - (SHORE_DEPTH_M + (BOWL_DEPTH_M - SHORE_DEPTH_M) * smoothstep(0, SHORE_EASE_M, deep))
      // The DEM under a lake is usually the surface itself; the sea floor below the bowl stays as it is
      const v = Math.min(dem, bowl)
      if (v < h) h = v
    } else if (sd > -reach) {
      const t = smoothstep(0, SHORE_EASE_M, -sd)
      const bank = L - SHORE_DEPTH_M + (Math.max(dem, L + 0.25) - (L - SHORE_DEPTH_M)) * t
      // Blend a gently sloped gravel margin back into the real slope.
      // The minimum keeps existing low beaches and never raises terrain.
      const shelf = L - SHORE_DEPTH_M - sd * .28
      const inland = smoothstep(3, reach, -sd)
      const eased = b.sea ? bank : Math.min(bank, shelf + (dem - shelf) * inland)
      if (eased < h) h = eased
    }
  }
  if (rivers) {
    const r = rivers.nearest(x, z)
    if (r) {
      const L = r.level
      const depth = Math.min(1.4, 0.4 + r.half * 0.25)
      let v: number
      if (r.d <= r.half) v = Math.min(dem, L - depth)
      else {
        const t = smoothstep(0, RIVER_BANK_M, r.d - r.half)
        v = L - 0.3 + (Math.max(dem, L + 0.15) - (L - 0.3)) * t
      }
      if (v < h) h = v
    }
  }
  return h
}
