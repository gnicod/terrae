// World v2 placement rules (job J9), pure: where a house, church, landmark or set piece may stand in a cell.
//
// Every rule reads data the cell already has: ALL its roads (the clearance rule of lib/world3d/road-clearance.ts
// over the profiled road lines, strip half-widths from cell-terrain), the J8 water registry (nothing in the
// water, nothing on the 6 m shore easing), the drawn terrain (terrain-sampler.ts) for ground heights, and
// bridge decks (a footprint over a deck is dropped whatever the height). The builder (components/world-v2/
// cell-buildings.ts) calls these in slicer pieces.
import { clearOfHouses, rectCorners, type Rect } from '../shared/buildings'
import { RoadClearance, type ClearanceBox } from '../shared/road-clearance'
import type { Track } from '../shared/route-track'
import type { TileId } from '../engine/tile-math'
import { tileFraction } from '../shared/tiles'
import { STRIP_HALF_M } from './cell-terrain'
import type { ProfileClass } from './road-profile'
import { RIVER_BANK_M, SHORE_EASE_M } from './water-carve'

/** A house front may touch a street's edge (v1 HOUSE_SIDE_SLACK_M): only deeper than this counts */
export const HOUSE_SIDE_SLACK_M = 0.8
/** The roof eaves reach this far beyond the walls (the widest style overhang is 1.3 m, resort chalets) */
export const EAVES_M = 1.3
/** Wall to strip edge: a nudged house stands this clear of the drawn road */
export const WALL_GAP_M = 0.6
/** A footprint is moved at most this far to clear a road, else dropped */
export const MAX_NUDGE_M = 3
/** A river: the water plus this beyond it is off limits (the bank easing is for walking, not for walls) */
export const RIVER_MARGIN_M = 2

/** What the placement reads of a profiled road line (a road-network NetLine has all of it) */
export interface RoadLine {
  cls: ProfileClass
  sx: ArrayLike<number>
  sz: ArrayLike<number>
  profile: { y: ArrayLike<number>; kind: ArrayLike<string>; dive?: boolean }
}

function track(x: number[], y: number[], z: number[]): Track {
  const n = x.length
  const s = new Float64Array(n)
  for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
  return { n, s, x: Float64Array.from(x), y: Float64Array.from(y), z: Float64Array.from(z), baseAlt: 0, total: s[n - 1] ?? 0, truncated: false, routeTotal: s[n - 1] ?? 0 }
}

export const EMPTY_TRACK: Track = track([], [], [])

/** Runs of consecutive samples whose kind passes `pick`, as tracks of at least two samples; `flat` zeroes their heights */
export function runsOf(line: RoadLine, pick: (kind: string) => boolean, flat = false): Track[] {
  const out: Track[] = []
  let x: number[] = []
  let y: number[] = []
  let z: number[] = []
  const flush = () => {
    if (x.length >= 2) out.push(track(x, y, z))
    x = []
    y = []
    z = []
  }
  const n = Math.min(line.sx.length, line.sz.length, line.profile.y.length)
  for (let i = 0; i < n; i++) {
    if (!pick(line.profile.kind[i])) {
      flush()
      continue
    }
    x.push(line.sx[i])
    y.push(flat ? 0 : line.profile.y[i])
    z.push(line.sz[i])
  }
  flush()
  return out
}

/** The road-clearance rule over all of a cell's roads, plus a deck rule for bridges */
export class CellClearance {
  readonly rc: RoadClearance
  private readonly decks: RoadClearance

  constructor(box: ClearanceBox) {
    this.rc = new RoadClearance(EMPTY_TRACK, [], box)
    this.decks = new RoadClearance(EMPTY_TRACK, [], box)
  }

  /** Index one road line: its visible samples (a tunnel is underground) as side corridors, its bridge runs as decks */
  addLine(line: RoadLine): void {
    const half = STRIP_HALF_M[line.cls]
    const cars = line.cls !== 'path'
    this.rc.addSides(runsOf(line, (k) => k !== 'tunnel').map((t) => ({ track: t, half, cars })))
    // Include both transition spans, even for a single bridge sample.
    // A tunnel on either side still stays underground.
    const kinds = line.profile.kind
    if (Array.from(kinds).includes('bridge')) {
      for (let i = 1; i < kinds.length; i++) {
        if (kinds[i] === 'tunnel' || kinds[i - 1] === 'tunnel') continue
        if (kinds[i] !== 'bridge' && kinds[i - 1] !== 'bridge') continue
        const deck = track([line.sx[i - 1], line.sx[i]], [0, 0], [line.sz[i - 1], line.sz[i]])
        this.decks.addSides([{ track: deck, half, cars }])
      }
    }
  }

  /**
   * Does the footprint (with its eaves) reach a carriageway or lie on a bridge deck? Exact against the road
   * corridors (RoadClearance.hitRect), over the ground's height range under the footprint
   */
  footBlocked(rect: Rect, ground: (x: number, z: number) => number, slack = HOUSE_SIDE_SLACK_M, height = 12): boolean {
    const hw = rect.w / 2 + EAVES_M
    const hd = rect.d / 2 + EAVES_M
    let lo = Infinity
    let hi = -Infinity
    for (const a of [-1, 0, 1]) {
      for (const b of [-1, 0, 1]) {
        const x = rect.cx + a * hw * rect.ux - b * hd * rect.uz
        const z = rect.cz + a * hw * rect.uz + b * hd * rect.ux
        const g = ground(x, z)
        if (g < lo) lo = g
        if (g > hi) hi = g
      }
    }
    if (this.rc.hitRect(rect.cx, rect.cz, rect.ux, rect.uz, hw, hd, lo - 0.5, hi + height, slack) !== null) return true
    // A deck is flat at 0 here: any footprint over its strip (plus a metre) goes, the ground below does not matter
    return this.decks.hitRect(rect.cx, rect.cz, rect.ux, rect.uz, hw, hd, -1, 1, -1) !== null
  }
}

/** What the placement asks of the J8 water registry */
export interface WaterProbe {
  anyWaterIn(minX: number, minZ: number, maxX: number, maxZ: number): boolean
  /** Still-only probes skip the river scan. River margins use the separate footprint grid. */
  waterAt(x: number, z: number, stillOnly?: boolean): { level: number; still: boolean; sea?: boolean } | null
  riverNear(x: number, z: number, reach?: number): { d: number; level: number; half: number } | null
}

/**
 * Is the footprint in the water or on its shore? Still water (lake, sea) and its 6 m easing: no sample of the
 * footprint grown by SHORE_EASE_M may be in it. A river: no sample of the footprint within its half width
 * (plus a small margin) of the centre line. A cheap reject first (no water anywhere near)
 */
export function waterBlocked(reg: WaterProbe, rect: Rect): boolean {
  const reach = SHORE_EASE_M + RIVER_BANK_M + 2
  let minX = Infinity
  let minZ = Infinity
  let maxX = -Infinity
  let maxZ = -Infinity
  for (const [x, z] of rectCorners(rect)) {
    minX = Math.min(minX, x)
    maxX = Math.max(maxX, x)
    minZ = Math.min(minZ, z)
    maxZ = Math.max(maxZ, z)
  }
  if (!reg.anyWaterIn(minX - reach, minZ - reach, maxX + reach, maxZ + reach)) return false
  const grid = (grow: number, hit: (x: number, z: number) => boolean) => {
    const W = rect.w + 2 * grow
    const D = rect.d + 2 * grow
    const nw = Math.max(1, Math.ceil(W / 3))
    const nd = Math.max(1, Math.ceil(D / 3))
    for (let i = 0; i <= nw; i++) {
      for (let j = 0; j <= nd; j++) {
        const a = -0.5 * W + (W * i) / nw
        const b = -0.5 * D + (D * j) / nd
        if (hit(rect.cx + a * rect.ux - b * rect.uz, rect.cz + a * rect.uz + b * rect.ux)) return true
      }
    }
    return false
  }
  if (grid(SHORE_EASE_M, (x, z) => reg.waterAt(x, z, true)?.still === true)) return true
  return grid(0, (x, z) => {
    const r = reg.riverNear(x, z, 40)
    return r !== null && r.d <= r.half + RIVER_MARGIN_M
  })
}

/** A tile's own: the point lies inside the cell's tile (u, v in 0..1), so exactly one cell draws it */
export function ownsPoint(lng: number, lat: number, cell: TileId): boolean {
  const { u, v } = tileFraction(lng, lat, cell)
  return u >= 0 && u < 1 && v >= 0 && v < 1
}

/** Houses already standing, on a 40 m grid: a new one may not cut into them (v1 clearOfHouses) */
export class Standing {
  private static readonly G = 40
  private readonly grid = new Map<number, Rect[]>()
  count = 0
  private key(gx: number, gz: number) {
    return gx * 65536 + gz
  }
  add(r: Rect): void {
    const k = this.key(Math.floor(r.cx / Standing.G), Math.floor(r.cz / Standing.G))
    const l = this.grid.get(k)
    if (l) l.push(r)
    else this.grid.set(k, [r])
    this.count++
  }
  /** Every footprint standing (the contact pools of the terrain's baked shade read them) */
  all(): Rect[] {
    const out: Rect[] = []
    for (const l of this.grid.values()) out.push(...l)
    return out
  }
  near(r: Rect, extra = 0): Rect[] {
    const reach = Math.max(r.w, r.d) + 30 + extra
    const out: Rect[] = []
    for (let gx = Math.floor((r.cx - reach) / Standing.G); gx <= Math.floor((r.cx + reach) / Standing.G); gx++) {
      for (let gz = Math.floor((r.cz - reach) / Standing.G); gz <= Math.floor((r.cz + reach) / Standing.G); gz++) {
        const l = this.grid.get(this.key(gx, gz))
        if (l) out.push(...l)
      }
    }
    return out
  }
  /** Same bins as near() for a one-metre probe, without allocating a
   * candidate list for every hedge sample. A settlement needs two nearby
   * houses, while clearance uses the actual rotated footprint. */
  blocksPoint(x: number, z: number, pad: number, mode: 'footprint' | 'settlement'): boolean {
    if (!this.count) return false
    const reach = 31 + pad
    const right = Math.floor((x + reach) / Standing.G)
    const bottom = Math.floor((z + reach) / Standing.G)
    let neighbours = 0
    for (let gx = Math.floor((x - reach) / Standing.G); gx <= right; gx++) {
      for (let gz = Math.floor((z - reach) / Standing.G); gz <= bottom; gz++) {
        const bin = this.grid.get(this.key(gx, gz))
        if (!bin) continue
        for (const h of bin) {
          const dx = x - h.cx
          const dz = z - h.cz
          if (mode === 'settlement') {
            const r = pad + Math.max(h.w, h.d) / 2
            if (dx * dx + dz * dz < r * r && ++neighbours >= 2) return true
          } else if (Math.abs(dx * h.ux + dz * h.uz) - h.w / 2 < pad &&
                     Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2 < pad) return true
        }
      }
    }
    return false
  }
  /** The rectangle as is or shrunk until it clears the standing ones, else null */
  clear(r: Rect): Rect | null {
    return clearOfHouses(r, this.near(r))
  }
}

/**
 * The nearest-road view the v1 nudge wants (`distance`) from a distance-to-the-road-edge function: the
 * nearest point is found by stepping back along the field's gradient to about the centre line
 */
export function edgeNearest(edge: (x: number, z: number) => number): (x: number, z: number) => { d: number; x: number; z: number } {
  return (x, z) => {
    const d = edge(x, z)
    if (!(d < WALL_GAP_M + 1)) return { d, x, z }
    const e = 1.5
    let gx = edge(x + e, z) - edge(x - e, z)
    let gz = edge(x, z + e) - edge(x, z - e)
    if (!Number.isFinite(gx) || !Number.isFinite(gz)) return { d, x, z }
    const l = Math.hypot(gx, gz)
    if (l < 1e-6) return { d, x: x - 1, z }
    gx /= l
    gz /= l
    const back = Math.max(0.5, d + 3)
    return { d, x: x - gx * back, z: z - gz * back }
  }
}

/** A point behind the footprint relative to the nearest road (churches slide and are pushed away from it) */
export function awayPoint(edge: (x: number, z: number) => number, x: number, z: number): { x: number; z: number } {
  const n = edgeNearest(edge)(x, z)
  if (n.x === x && n.z === z) return { x: x - 1, z }
  return { x: n.x, z: n.z }
}
