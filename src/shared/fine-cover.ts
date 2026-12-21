// Where the fine terrain (hires-terrain-source.ts, z15) owns the ground (founder, 2026-10-12:
// "elevation correct"). Its tiles are the ones within a reach of the route (tilesAlong), and a
// z15 tile is ~850 m wide, so they hold fine heights well past that reach; the world used them
// only out to 95 % of the reach and Terrarium beyond, 7-10 m off the fine ground (p95, houses
// 300-850 m out on the Alpe and in Barcelona). The cover is the whole planned tile set
// (hires-terrain-source.ts plannedHiresTiles), a pure function of the route, so two chunks meeting read the same ground: full inside it, easing to
// Terrarium over FINE_FADE_M at its outer edge (where no planned tile lies beyond). Pure.

import type { TileId } from '../engine/tile-math'
import type { LocalProjection } from './projection'
import { tileKey } from './tiles'

/** The fine terrain eases out to Terrarium over this width inside the cover's outer edge, metres */
export const FINE_FADE_M = 120
const EARTH_M = 40075016.686

export class FineCover {
  readonly keys: ReadonlySet<string>
  readonly z: number
  private readonly fadeM: number
  /** Per planned tile: which of its 8 neighbours are outside the cover (bit k: NEIGHBOURS[k]) */
  private readonly edges = new Map<string, number>()

  constructor(keys: ReadonlySet<string>, z: number, fadeM = FINE_FADE_M) {
    this.keys = keys
    this.z = z
    this.fadeM = fadeM
  }

  /** The planned tiles intersecting a lng/lat box */
  tilesIn(west: number, south: number, east: number, north: number): TileId[] {
    const a = tileXY(west, north, this.z)
    const b = tileXY(east, south, this.z)
    const out: TileId[] = []
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) {
      for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
        const t = { z: this.z, x, y }
        if (this.keys.has(tileKey(t))) out.push(t)
      }
    }
    return out
  }

  /** 1 well inside the cover, easing to 0 at its outer edge, 0 outside */
  weight(lng: number, lat: number): number {
    const p = tileXY(lng, lat, this.z)
    const x = Math.floor(p.x)
    const y = Math.floor(p.y)
    const key = `${this.z}/${x}/${y}`
    if (!this.keys.has(key)) return 0
    let mask = this.edges.get(key)
    if (mask === undefined) {
      mask = 0
      NEIGHBOURS.forEach(([dx, dy], k) => {
        if (!this.keys.has(`${this.z}/${x + dx}/${y + dy}`)) mask! |= 1 << k
      })
      this.edges.set(key, mask)
    }
    if (mask === 0) return 1
    const fx = p.x - x
    const fy = p.y - y
    let d = Infinity
    NEIGHBOURS.forEach(([dx, dy], k) => {
      if (!(mask! & (1 << k))) return
      const ex = dx < 0 ? fx : dx > 0 ? 1 - fx : 0
      const ey = dy < 0 ? fy : dy > 0 ? 1 - fy : 0
      d = Math.min(d, dx !== 0 && dy !== 0 ? Math.hypot(ex, ey) : dx !== 0 ? ex : ey)
    })
    const tileM = (EARTH_M * Math.cos((lat * Math.PI) / 180)) / 2 ** this.z
    const t = Math.max(0, Math.min(1, (d * tileM) / this.fadeM))
    return t * t * (3 - 2 * t)
  }
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]

/** Fractional slippy tile coordinates of a point */
function tileXY(lng: number, lat: number, z: number): { x: number; y: number } {
  const n = 2 ** z
  const r = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  return { x: ((lng + 180) / 360) * n, y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n }
}

/** A local box (metres) as a lng/lat box: west, south, east, north */
export function lngLatBox(proj: LocalProjection, b: { minX: number; minZ: number; maxX: number; maxZ: number }): [number, number, number, number] {
  const [w, n] = proj.toLngLat(b.minX, b.minZ)
  const [e, s] = proj.toLngLat(b.maxX, b.maxZ)
  return [w, s, e, n]
}
