import { trackAt, type Track } from '../shared/route-track'
import { ALL_SEASONS, NO_WINTER, SPECTATOR_RUN_M, spectatorOdds, type Summit } from '../shared/life'
import { rng } from './cell-flora'


// ---------- spectators on the last stretch of each climb ----------

export interface Station {
  /** Metres along the route */
  s: number
  side: -1 | 1
  /** People standing here (1-3) */
  n: number
  /** Metres below the summit */
  toTop: number
}

/**
 * The spectator stations of one climb: whole 22 m steps back from the top so the same spots stand whichever cell asks, each side on
 * the odds of its distance below the top (thicker near it). Only [s0, s1) is returned; nothing before the last SPECTATOR_RUN_M.
 */
export function spectatorStations(top: Summit, s0: number, s1: number, seed: number): Station[] {
  const out: Station[] = []
  const start = Math.max(0, top.s - SPECTATOR_RUN_M)
  // Whole steps counted from the top, so a spot's roll does not depend on the window asked
  for (let k = 0; top.s - k * 22 >= start; k++) {
    const s = top.s - k * 22
    if (s < s0 || s >= s1) continue
    for (const side of [-1, 1] as const) {
      const r = rng((Math.imul(Math.round(top.s), 73856093) ^ Math.imul(k, 19349663) ^ Math.imul(side + 2, 83492791) ^ seed) >>> 0)
      if (r() > spectatorOdds(top.s - s)) continue
      out.push({ s, side, n: 1 + Math.floor(r() * 3), toTop: top.s - s })
    }
  }
  return out
}

/** Spectators at a summit: a few stay all year, most only out of winter */
export function spectatorMask(r: number): number {
  return r < 0.45 ? ALL_SEASONS : NO_WINTER
}

/** Café terraces and laundry lines are out of season in winter (the life shader hides them by this mask) */
export const TERRACE_MASK = NO_WINTER
export const LAUNDRY_MASK = NO_WINTER

/** The metres along the route, every `stepM`, whose point lies inside `b` (what a cell may dress along the rider's road) */
export function routeSamplesIn(track: Track, b: { minX: number; maxX: number; minZ: number; maxZ: number }, stepM: number): number[] {
  const out: number[] = []
  const inside = (x: number, z: number) => x >= b.minX && x < b.maxX && z >= b.minZ && z < b.maxZ
  for (let i = 0; i + 1 < track.n; i++) {
    if (!inside(track.x[i], track.z[i]) && !inside(track.x[i + 1], track.z[i + 1])) continue
    // Whole multiples of the step, so the same spots come out whichever cell asks
    for (let s = Math.ceil(track.s[i] / stepM) * stepM; s < track.s[i + 1]; s += stepM) {
      const p = trackAt(track, s)
      if (inside(p.x, p.z)) out.push(s)
    }
  }
  return out
}

/** Flags go up on church footprints and on the biggest building by a town's or village's point (v1: places other than hamlets) */
export function townHallOf<T extends { rect: { cx: number; cz: number; w: number; d: number }; d: number }>(houses: readonly T[], place: { x: number; z: number }): T | null {
  let best: T | null = null
  for (const h of houses) {
    if (Math.abs(h.rect.cx - place.x) > 160 || Math.abs(h.rect.cz - place.z) > 160 || h.d > 200) continue
    if (!best || h.rect.w * h.rect.d > best.rect.w * best.rect.d) best = h
  }
  return best
}
