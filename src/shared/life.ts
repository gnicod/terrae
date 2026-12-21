// The living world's rules (no three.js): which seasons each thing shows in, where the climbs'
// summits are (spectators line their last stretch), which herds graze in which region, and
// the counts per tier. The scene (components/world3d/life-scene.ts) builds from these.

import type { Season } from './season'
import type { HouseZone } from './zones'
import type { Tier } from './ambient'

/** Season bits, for a per-vertex mask the shader reads (hidden outside the mask) */
export const SEASON_BIT: Record<Season, number> = { spring: 1, summer: 2, autumn: 4, winter: 8 }
export const ALL_SEASONS = 15
/** Café terraces, laundry: never in winter */
export const NO_WINTER = 1 | 2 | 4

export function inSeason(mask: number, season: Season): boolean {
  return (mask & SEASON_BIT[season]) !== 0
}

/**
 * Chimney smoke for one house (r: a stable 0..1 number): a few all year, more from autumn to
 * spring, most in winter
 */
export function smokeMask(r: number): number {
  if (r < 0.04) return ALL_SEASONS
  if (r < 0.14) return 1 | 4 | 8
  if (r < 0.42) return 8
  return 0
}

/** Livestock by region: cows in the hills and the bocage, sheep on Alpine and Pyrenean high meadows and in the dry south */
export type Herd = 'cow' | 'sheep'

export function herdFor(zone: HouseZone, alt: number, r: number): Herd | null {
  switch (zone) {
    case 'alpine-chalet':
    case 'alpine-valley':
      return alt > 1300 ? (r < 0.5 ? 'sheep' : 'cow') : r < 0.2 ? 'sheep' : 'cow'
    case 'pyrenees':
    case 'basque':
      return r < 0.55 ? 'sheep' : 'cow'
    case 'castile':
    case 'provence':
      return r < 0.85 ? 'sheep' : null
    case 'spain-med':
      return r < 0.4 ? 'sheep' : null
    case 'franche-comte':
    case 'normandy':
    case 'brittany':
    case 'generic':
    case 'alsace-germany':
    case 'flanders':
    case 'lombardy':
      return r < 0.12 ? 'sheep' : 'cow'
    // The world's families where the region keeps farm herds (fauna.ts 'farm'): the generic farm
    default:
      return r < 0.25 ? 'sheep' : 'cow'
  }
}

/** Herds out on the meadows: not in winter, except sheep in the Mediterranean south */
export function herdMask(herd: Herd, zone: HouseZone): number {
  if (herd === 'sheep' && (zone === 'provence' || zone === 'spain-med' || zone === 'castile')) return ALL_SEASONS
  return NO_WINTER
}

/** Counts per tier (caps; the route's length and villages decide how many are built) */
export const LIFE_CAPS: Record<Tier, { herds: number; walkers: number; terraces: number; spectators: number; smokes: number; flocks: number; perched: number; laundry: number; flags: number }> = {
  low: { herds: 18, walkers: 70, terraces: 4, spectators: 90, smokes: 50, flocks: 8, perched: 30, laundry: 12, flags: 10 },
  high: { herds: 50, walkers: 200, terraces: 10, spectators: 260, smokes: 140, flocks: 20, perched: 90, laundry: 36, flags: 24 },
}

export interface Summit {
  /** Metres along the route */
  s: number
  /** Height gained over the climb, metres */
  rise: number
}

/**
 * The tops of the climbs: a point higher than everything within ±`win` metres, with at least
 * `minRise` metres gained from the lowest point in the `look` metres before it
 */
export function climbSummits(s: ArrayLike<number>, y: ArrayLike<number>, n: number, { win = 800, minRise = 120, look = 5000 }: { win?: number; minRise?: number; look?: number } = {}): Summit[] {
  const out: Summit[] = []
  let j0 = 0
  let j1 = 0
  for (let i = 0; i < n; i++) {
    while (s[i] - s[j0] > win) j0++
    while (j1 < n - 1 && s[j1 + 1] - s[i] <= win) j1++
    let top = true
    for (let j = j0; j <= j1 && top; j++) if (y[j] > y[i] || (y[j] === y[i] && j < i)) top = false
    if (!top) continue
    let low = y[i]
    for (let j = i; j >= 0 && s[i] - s[j] <= look; j--) low = Math.min(low, y[j])
    if (y[i] - low >= minRise) out.push({ s: s[i], rise: y[i] - low })
  }
  return out
}

/** Spectators line the last SPECTATOR_RUN_M before a summit, thicker near the top */
export const SPECTATOR_RUN_M = 1500

/** The chance of a spectator group at `toTop` metres below the summit (0 beyond the run) */
export function spectatorOdds(toTop: number): number {
  if (toTop < 0 || toTop > SPECTATOR_RUN_M) return 0
  const k = 1 - toTop / SPECTATOR_RUN_M
  return 0.12 + 0.6 * k * k
}

/** Where people stand by our road: beyond the asphalt (3 m) and the shoulder (0.9 m) */
export const VERGE_MIN_M = 4.4
