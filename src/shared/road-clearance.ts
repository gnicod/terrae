// The one road-clearance rule of the 3D world: nothing placed may stand on a carriageway. Our
// route's corridor is its asphalt half-width plus a margin, wider on bends; a side road's is its
// own asphalt (plus a little on roads that carry cars). A point is in the way when it lies inside
// a corridor and between just under the road surface and head height over it (gantries, bridges,
// cables and high tree crowns pass overhead). Every placement path is checked against this rule
// after the build (components/world3d/clearance-sweep.ts); the builders keep their own finer rules.

import type { Track } from './route-track'
import { ROUTE_HALF_M } from './buildings'

/** Our corridor: the asphalt's half-width plus this on a straight */
export const CLEAR_MARGIN_M = 0.6
/** ...plus up to this much more on a tight bend */
export const CLEAR_BEND_M = 1.0
/** In the way between this far under the road surface... */
export const CLEAR_BELOW_M = 0.25
/** ...and this far over it (a gantry's banner, a bridge, a power line, a tree's crown pass over) */
export const CLEAR_ABOVE_M = 4.2
/** Edge furniture (guardrails, murets, snow poles, delineators, bornes, signs) stands at the road's edge by design: it only has to keep off the asphalt, plus this */
export const EDGE_MARGIN_M = 0.15
/** A side road's corridor: its asphalt half-width plus this (roads with cars), paths their half only */
export const SIDE_MARGIN_M = 0.3

export interface ClearanceHit {
  on: 'route' | 'side'
  /** Metres along our route (side: along the side road) */
  s: number
  /** How deep into the corridor, metres */
  by: number
}

export interface SideCorridor {
  track: Track
  half: number
  /** A road that carries cars (a margin beyond the asphalt) or a path (its half only) */
  cars: boolean
}

export interface ClearanceBox {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** One corridor segment: a piece of road between two samples, its corridor half-width and heights */
interface Seg {
  ax: number
  az: number
  vx: number
  vz: number
  l2: number
  y0: number
  y1: number
  /** Corridor half-width */
  c: number
  /** Our route (edge furniture is measured from its asphalt only) */
  route: boolean
  s0: number
  len: number
}

/** The cell grid holding, per cell, the corridor segments that reach it */
const CELL = 4
const ckey = (gx: number, gz: number) => (gx + 500000) * 1000000 + gz + 500000

export class RoadClearance {
  private readonly clear: Float32Array
  private readonly cells = new Map<number, Seg[]>()
  private readonly box: ClearanceBox | null

  /** `box`: only corridors reaching into it are indexed (a chunk's own extent; anything outside reads as clear) */
  constructor(track: Track, sides: readonly SideCorridor[] = [], box: ClearanceBox | null = null) {
    this.box = box
    // Per sample: the corridor's half-width, wider where the road turns (the heading change over ±12 m)
    const n = track.n
    this.clear = new Float32Array(n)
    const step = n > 1 ? track.total / (n - 1) : 4
    const k = Math.max(1, Math.round(12 / Math.max(0.5, step)))
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - k)
      const b = Math.min(n - 1, i + k)
      // A missing approach at an endpoint is straight on. atan2(0,0)
      // would otherwise add a bend margin based on the compass bearing.
      const h1 = Math.atan2(track.z[i] - track.z[a], track.x[i] - track.x[a])
      const h2 = Math.atan2(track.z[b] - track.z[i], track.x[b] - track.x[i])
      let dh = a === i || b === i ? 0 : Math.abs(h2 - h1)
      if (dh > Math.PI) dh = 2 * Math.PI - dh
      const len = Math.max(1, track.s[b] - track.s[a])
      // A 20 m radius bend (hairpin) gets the whole extra
      this.clear[i] = ROUTE_HALF_M + CLEAR_MARGIN_M + CLEAR_BEND_M * Math.min(1, (dh / len) * 20)
    }
    for (let i = 0; i + 1 < n; i++) this.add(track, i, Math.max(this.clear[i], this.clear[i + 1]), true)
    this.addSides(sides)
  }

  /** More side roads, indexed later (world v2 adds a cell's roads in pieces, not in one stall) */
  addSides(sides: readonly SideCorridor[]): void {
    for (const sc of sides) for (let i = 0; i + 1 < sc.track.n; i++) this.add(sc.track, i, sc.half + (sc.cars ? SIDE_MARGIN_M : 0), false)
  }

  private add(t: Track, i: number, c: number, route: boolean): void {
    const box = this.box
    const ax = t.x[i]
    const az = t.z[i]
    const bx = t.x[i + 1]
    const bz = t.z[i + 1]
    if (box && (Math.max(ax, bx) + c < box.minX || Math.min(ax, bx) - c > box.maxX || Math.max(az, bz) + c < box.minZ || Math.min(az, bz) - c > box.maxZ)) return
    const vx = bx - ax
    const vz = bz - az
    const l2 = vx * vx + vz * vz
    const seg: Seg = { ax, az, vx, vz, l2, y0: t.y[i], y1: t.y[i + 1], c, route, s0: t.s[i], len: Math.sqrt(l2) }
    const g0x = Math.floor((Math.min(ax, bx) - c) / CELL)
    const g1x = Math.floor((Math.max(ax, bx) + c) / CELL)
    const g0z = Math.floor((Math.min(az, bz) - c) / CELL)
    const g1z = Math.floor((Math.max(az, bz) + c) / CELL)
    for (let gx = g0x; gx <= g1x; gx++) for (let gz = g0z; gz <= g1z; gz++) {
      // Only the cells the corridor reaches (a diagonal segment's box is mostly empty)
      const cx = (gx + 0.5) * CELL
      const cz = (gz + 0.5) * CELL
      const u = l2 > 0 ? Math.max(0, Math.min(1, ((cx - ax) * vx + (cz - az) * vz) / l2)) : 0
      if (Math.hypot(ax + vx * u - cx, az + vz * u - cz) > c + CELL * 0.75) continue
      const key = ckey(gx, gz)
      const list = this.cells.get(key)
      if (list) list.push(seg)
      else this.cells.set(key, [seg])
    }
  }

  /** Our corridor's half-width at a sample */
  clearAt(i: number): number {
    return this.clear[Math.max(0, Math.min(this.clear.length - 1, i))]
  }

  /** Quick: could anything within `pad` metres of (x, z) be in a corridor (our road or a side road)? */
  near(x: number, z: number, pad: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false
    const gx = Math.floor(x / CELL)
    const gz = Math.floor(z / CELL)
    if (!(pad > 0)) return this.cells.has(ckey(gx, gz))
    // A huge (or broken) reach: assume near and let the exact test decide
    if (!Number.isFinite(pad) || pad > 60) return true
    const r = Math.ceil(pad / CELL)
    for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) if (this.cells.has(ckey(gx + a, gz + b))) return true
    return false
  }

  /** Is the point (x, y, z) in a carriageway's way? null when clear. `edge`: edge furniture (only the asphalt counts on our road); `sideSlack`: metres a side road's corridor is narrowed by (a house front may touch a street's edge) */
  hit(x: number, y: number, z: number, edge = false, sideSlack = 0): ClearanceHit | null {
    return this.hitR(x, y, y, z, 0, edge, sideSlack)
  }

  /**
   * A footprint test: does the oriented rectangle (centre, unit axis u, half sizes) spanning heights
   * yLow..yHigh reach into a carriageway's way? Exact against the corridor segments (no sampling, so a
   * thin path under a big roof cannot slip between samples). `sideSlack` narrows a side road's corridor.
   * Edge furniture keeps the same asphalt margin used by hitR and the final sweep.
   */
  hitRect(cx: number, cz: number, ux: number, uz: number, hw: number, hd: number, yLow: number, yHigh: number, sideSlack = 0, edge = false): ClearanceHit | null {
    if (!Number.isFinite(cx) || !Number.isFinite(cz) || !Number.isFinite(yLow) || !Number.isFinite(yHigh)) return null
    const ex = Math.abs(ux) * hw + Math.abs(uz) * hd
    const ez = Math.abs(uz) * hw + Math.abs(ux) * hd
    const g0x = Math.floor((cx - ex) / CELL)
    const g1x = Math.floor((cx + ex) / CELL)
    const g0z = Math.floor((cz - ez) / CELL)
    const g1z = Math.floor((cz + ez) / CELL)
    const seen = new Set<Seg>()
    let best: ClearanceHit | null = null
    for (let gx = g0x; gx <= g1x; gx++) for (let gz = g0z; gz <= g1z; gz++) {
      const list = this.cells.get(ckey(gx, gz))
      if (!list) continue
      for (let k = 0; k < list.length; k++) {
        const g = list[k]
        if (seen.has(g)) continue
        seen.add(g)
        const c = g.route ? (edge ? ROUTE_HALF_M + EDGE_MARGIN_M : g.c) : g.c - sideSlack
        if (c <= 0) continue
        if (yHigh <= Math.min(g.y0, g.y1) - CLEAR_BELOW_M || yLow >= Math.max(g.y0, g.y1) + CLEAR_ABOVE_M) continue
        // A climbing road can pass under a roof and reach its height
        // farther up the hill. Test only the part inside the vertical band.
        const dy = g.y1 - g.y0
        const a = dy ? (yLow - CLEAR_ABOVE_M - g.y0) / dy : 0
        const b = dy ? (yHigh + CLEAR_BELOW_M - g.y0) / dy : 1
        const start = Math.max(0, Math.min(a, b))
        const end = Math.min(1, Math.max(a, b))
        const x = g.ax - cx + start * g.vx, z = g.az - cz + start * g.vz
        const ax = x * ux + z * uz
        const az = -x * uz + z * ux
        const bx = ax + (end - start) * (g.vx * ux + g.vz * uz)
        const bz = az + (end - start) * (-g.vx * uz + g.vz * ux)
        const d = segRectDist(ax, az, bx, bz, hw, hd)
        if (d >= c) continue
        const by = c - d
        if (!best || by > best.by) best = { on: g.route ? 'route' : 'side', s: g.s0 + start * g.len, by }
      }
    }
    return best
  }

  /**
   * A placement test: does a disc of radius `r` at (x, z), spanning heights yLow..yHigh, reach into
   * a carriageway's way? The builders call it before they place (trees, flowers, props, posts)
   */
  hitR(x: number, yLow: number, yHigh: number, z: number, r: number, edge = false, sideSlack = 0): ClearanceHit | null {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yLow) || !Number.isFinite(yHigh)) return null
    const gx = Math.floor(x / CELL)
    const gz = Math.floor(z / CELL)
    const reach = r > 0 ? Math.min(16, Math.ceil(r / CELL)) : 0
    let best: ClearanceHit | null = null
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
      const list = this.cells.get(ckey(gx + a, gz + b))
      if (!list) continue
      for (let k = 0; k < list.length; k++) {
        const g = list[k]
        let u = g.l2 > 0 ? Math.max(0, Math.min(1, ((x - g.ax) * g.vx + (z - g.az) * g.vz) / g.l2)) : 0
        const dy = g.y1 - g.y0
        const ry = g.y0 + dy * u
        if (yHigh <= ry - CLEAR_BELOW_M || yLow >= ry + CLEAR_ABOVE_M) {
          // A wide crown or boulder may still reach the uphill lane even
          // when its centre clears the surface. Keep point probes exact.
          if (!r || !dy || !g.l2 || yHigh <= Math.min(g.y0, g.y1) - CLEAR_BELOW_M || yLow >= Math.max(g.y0, g.y1) + CLEAR_ABOVE_M) continue
          const edgeY = yHigh <= ry - CLEAR_BELOW_M ? yHigh + CLEAR_BELOW_M : yLow - CLEAR_ABOVE_M
          const t = (edgeY - g.y0) / dy
          if (Math.abs(t - u) * g.len >= r) continue
          u = t
        }
        const dx = g.ax + g.vx * u - x
        const dz = g.az + g.vz * u - z
        const c = (g.route ? (edge ? ROUTE_HALF_M + EDGE_MARGIN_M : g.c) : g.c - sideSlack) + r
        if (c <= 0) continue
        const d2 = dx * dx + dz * dz
        if (d2 >= c * c) continue
        const by = c - Math.sqrt(d2)
        if (!best || by > best.by) best = { on: g.route ? 'route' : 'side', s: g.s0 + g.len * u, by }
      }
    }
    return best
  }
}

/** Distance from the segment (a, b) to the axis-aligned rectangle [-hw, hw] x [-hd, hd] (0 when they touch) */
function segRectDist(ax: number, az: number, bx: number, bz: number, hw: number, hd: number): number {
  const inside = (x: number, z: number) => Math.abs(x) <= hw && Math.abs(z) <= hd
  if (inside(ax, az) || inside(bx, bz)) return 0
  // Liang-Barsky: does the segment cross the rectangle?
  let t0 = 0
  let t1 = 1
  const dx = bx - ax
  const dz = bz - az
  const clip = (p: number, q: number): boolean => {
    if (p === 0) return q >= 0
    const r = q / p
    if (p < 0) {
      if (r > t1) return false
      if (r > t0) t0 = r
    } else {
      if (r < t0) return false
      if (r < t1) t1 = r
    }
    return true
  }
  if (clip(-dx, ax + hw) && clip(dx, hw - ax) && clip(-dz, az + hd) && clip(dz, hd - az)) return 0
  // Apart: the closest pair is a rectangle corner to the segment, or a segment end to the rectangle
  const l2 = dx * dx + dz * dz
  let best = Infinity
  for (const [qx, qz] of [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]) {
    const u = l2 > 0 ? Math.max(0, Math.min(1, ((qx - ax) * dx + (qz - az) * dz) / l2)) : 0
    best = Math.min(best, Math.hypot(ax + dx * u - qx, az + dz * u - qz))
  }
  for (const [px, pz] of [[ax, az], [bx, bz]]) best = Math.min(best, Math.hypot(Math.max(Math.abs(px) - hw, 0), Math.max(Math.abs(pz) - hd, 0)))
  return best
}

/** Catch broad faces that straddle a road even when all corners clear it.
 * Used both when building roadside objects and in the final scene sweep. */
export function spanBlocked(
  x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number,
  blocked: (x: number, y: number, z: number) => boolean, rc?: RoadClearance,
): boolean {
  const dx = Math.max(x0, x1, x2) - Math.min(x0, x1, x2)
  const dz = Math.max(z0, z1, z2) - Math.min(z0, z1, z2)
  if ((dx < 2.5 && dz < 2.5) || dx > 45 || dz > 45) return false
  const cx = (x0 + x1 + x2) / 3, cz = (z0 + z1 + z2) / 3
  if (rc && !rc.near(cx, cz, 0.5 * Math.hypot(dx, dz))) return false
  return blocked(cx, (y0 + y1 + y2) / 3, cz)
    || blocked((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
    || blocked((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2)
    || blocked((x2 + x0) / 2, (y2 + y0) / 2, (z2 + z0) / 2)
}
