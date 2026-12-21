// Town entry and exit signs: where the route enters and leaves a built-up area, which
// place it is, and the sign's roadside position facing the rider. Built-up comes from OSM
// (residential landuse and building footprints along the road); the name from the
// OpenMapTiles `place` point nearest that stretch. No place name, no sign: nothing invented.

import { tangentAt, trackAt, type Track } from './route-track'
import type { Country } from './zones'

export interface Place {
  name: string
  cls: 'city' | 'town' | 'village' | 'hamlet'
  x: number
  z: number
}

export interface BuiltRun {
  /** Metres along the route where the built-up stretch starts and ends */
  s0: number
  s1: number
}

export interface TownSign {
  s: number
  x: number
  z: number
  /** Rotation about y (radians) so the sign's face (+z in its own frame) looks at the rider */
  yaw: number
  name: string
  kind: 'entry' | 'exit'
}

/** Probe spacing along the road, gaps closed and runs dropped below these lengths */
export const BUILT_STEP_M = 10
export const BUILT_GAP_M = 150
export const BUILT_MIN_M = 150
/** A place counts for a stretch when its point is this close to the stretch's road */
export const PLACE_REACH_M: Record<Place['cls'], number> = { city: 2500, town: 1500, village: 900, hamlet: 400 }
/** The sign stands this far right of the centre line, on the verge */
export const SIGN_OFFSET_M = 5.6

/**
 * Built-up stretches from per-probe flags (one flag every `step` metres from s = 0): gaps
 * under `gap` are closed, runs under `min` dropped
 */
export function builtRuns(flags: readonly boolean[], step = BUILT_STEP_M, gap = BUILT_GAP_M, min = BUILT_MIN_M): BuiltRun[] {
  const raw: BuiltRun[] = []
  let start = -1
  for (let i = 0; i <= flags.length; i++) {
    const on = i < flags.length && flags[i]
    if (on && start < 0) start = i
    if (!on && start >= 0) {
      raw.push({ s0: start * step, s1: (i - 1) * step })
      start = -1
    }
  }
  const merged: BuiltRun[] = []
  for (const r of raw) {
    const last = merged[merged.length - 1]
    if (last && r.s0 - last.s1 <= gap) last.s1 = r.s1
    else merged.push({ ...r })
  }
  return merged.filter((r) => r.s1 - r.s0 >= min)
}

/**
 * The place a stretch belongs to: the nearest relative to its class's reach (a hamlet right
 * at the road beats a village 700 m off, as on the real signs; a city counts from further)
 */
export function placeFor(track: Track, run: BuiltRun, places: readonly Place[]): Place | null {
  let best: Place | null = null
  let bestKey = Infinity
  for (const p of places) {
    let dmin = Infinity
    for (let s = run.s0; s <= run.s1; s += 25) {
      const q = trackAt(track, s)
      dmin = Math.min(dmin, Math.hypot(q.x - p.x, q.z - p.z))
    }
    if (dmin > PLACE_REACH_M[p.cls]) continue
    const key = dmin / PLACE_REACH_M[p.cls]
    if (key < bestKey) {
      bestKey = key
      best = p
    }
  }
  return best
}

/** A sign at distance s on the right verge, its face turned toward a rider coming along the route */
export function signAt(track: Track, s: number, name: string, kind: TownSign['kind'], side: 1 | -1 = 1): TownSign {
  const p = trackAt(track, s)
  const [tx, tz] = tangentAt(track, s, 10)
  // Right of travel is (-tz, tx) in x-z (x east, z south)
  // (side -1: the left verge, where left-hand traffic keeps to)
  const x = p.x - tz * SIGN_OFFSET_M * side
  const z = p.z + tx * SIGN_OFFSET_M * side
  // The face normal must point back along the route (-t): a rotation about y by yaw maps
  // the local +z (0, 0, 1) to (sin yaw, 0, cos yaw)
  const yaw = Math.atan2(-tx, -tz)
  return { s, x, z, yaw, name, kind }
}

/**
 * Entry and exit signs for every named built-up stretch. A route starting (or ending) in a
 * town gets no entry (or exit) sign there: there is no "entering" at the start line
 */
/** Two stretches of the same town this close are one town (a park or a river between them) */
export const SAME_TOWN_GAP_M = 600

export function townSigns(track: Track, runs: readonly BuiltRun[], places: readonly Place[], side: 1 | -1 = 1): TownSign[] {
  const out: TownSign[] = []
  const named: Array<{ run: BuiltRun; p: Place }> = []
  for (const run of runs) {
    const p = placeFor(track, run, places)
    if (!p) continue
    const last = named[named.length - 1]
    if (last && last.p.name === p.name && run.s0 - last.run.s1 <= SAME_TOWN_GAP_M) last.run = { s0: last.run.s0, s1: run.s1 }
    else named.push({ run: { ...run }, p })
  }
  for (const { run, p } of named) {
    if (run.s0 > 30) out.push(signAt(track, run.s0, p.name, 'entry', side))
    if (run.s1 < track.total - 30) out.push(signAt(track, run.s1, p.name, 'exit', side))
  }
  return out
}

export interface SignStyle {
  background: string
  border: string
  text: string
  uppercase: boolean
  /** The exit sign: a red bar across the name */
  exitBar: string
}

/**
 * Town sign designs by country (researched conventions):
 * FR panneau EB10 and ES S-500: white, red border, black capitals; IT "inizio centro abitato"
 * and BE F1: white, black border, black text; DE Zeichen 310: yellow, black border, black
 * text; CH 4.27 and NL H1: blue, white border, white text. Every exit sign adds a red
 * diagonal bar (FR EB20, ES S-510, IT fine centro abitato, DE Z.311, CH 4.28, BE F3, NL H2)
 */
export const SIGN_STYLES: Record<Country, SignStyle> = {
  FR: { background: '#ffffff', border: '#d2232a', text: '#111111', uppercase: true, exitBar: '#d2232a' },
  ES: { background: '#ffffff', border: '#e41408', text: '#111111', uppercase: true, exitBar: '#e41408' },
  PT: { background: '#ffffff', border: '#111111', text: '#111111', uppercase: true, exitBar: '#d2232a' },
  IT: { background: '#ffffff', border: '#111111', text: '#111111', uppercase: true, exitBar: '#d2232a' },
  BE: { background: '#ffffff', border: '#111111', text: '#111111', uppercase: false, exitBar: '#d2232a' },
  LU: { background: '#ffffff', border: '#d2232a', text: '#111111', uppercase: true, exitBar: '#d2232a' },
  DE: { background: '#f0c900', border: '#111111', text: '#111111', uppercase: false, exitBar: '#d2232a' },
  AT: { background: '#ffffff', border: '#111111', text: '#111111', uppercase: false, exitBar: '#d2232a' },
  CH: { background: '#1a67bb', border: '#ffffff', text: '#ffffff', uppercase: false, exitBar: '#d2232a' },
  NL: { background: '#1a5aa8', border: '#ffffff', text: '#ffffff', uppercase: false, exitBar: '#d2232a' },
  other: { background: '#ffffff', border: '#111111', text: '#111111', uppercase: false, exitBar: '#d2232a' },
}
