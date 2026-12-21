// World v2 S5 item 5, pure: where the street lamps stand. By rule, not by data (the blob has no `lit` field yet): along the rider's
// road only, in residential / tertiary / secondary streets that run through a village mass, ~30 m apart, the sides alternating, none on
// open road and none on a motorway, a primary or a path. The cell asks `ok` (built up, a mass of houses around, clear of walls and
// other roads) for every spot; the plan is a pure function of the track and the seed so a rebuilt cell lays the same lamps.
import { trackAt, tangentAt, type Track } from '../shared/route-track'

export type LampClass = 'motorway' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'path'

/** Streets that get lamps (when they run through a village mass) */
export const LAMP_CLASSES: ReadonlySet<string> = new Set<LampClass>(['primary', 'secondary', 'tertiary', 'residential'])

/** Metres between two lamps of a street; the side flips at each */
export const LAMP_SPACING_M = 30
/** Metres the lamp stands outside the road's edge */
export const LAMP_VERGE_M = 1.1
/** The lamp head's height above its foot, metres */
export const LAMP_H = 5.4
/** Houses within LAMP_MASS_R_M that make a village mass for the lamps */
export const LAMP_MASS_N = 4
export const LAMP_MASS_R_M = 80
/** A cell never lays more lamps than this (the pools are instanced, but the instance buffer is bounded) */
export const LAMP_CELL_CAP = 90
/** Floats per site in the packed buffer: x, y, z, yaw, tone, 0 pad */
export const LAMP_STRIDE = 6

export interface LampSite {
  x: number
  y: number
  z: number
  /** Yaw so that the local +z axis points at the road */
  yaw: number
  /** 0 sodium .. 1 white LED, by hash (a street keeps one tone: the hash is per street run) */
  tone: number
}

const hash = (n: number): number => {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453
  return s - Math.floor(s)
}

export interface LampPlanArgs {
  track: Track
  half: number
  cls: string
  seed: number
  /** The foot of a lamp at (x, z) is allowed (the cell owns it, built up, a mass of houses, clear) */
  ok: (x: number, z: number, y: number) => boolean
  /** Ground height at the foot */
  groundY: (x: number, z: number) => number
  cap?: number
}

export function planStreetLamps(a: LampPlanArgs): LampSite[] {
  if (!LAMP_CLASSES.has(a.cls) || a.track.total < LAMP_SPACING_M * 0.5) return []
  const out: LampSite[] = []
  const cap = a.cap ?? LAMP_CELL_CAP
  // One tone per street run: LED streets and sodium streets, never mixed along one
  const tone = hash(a.seed * 0.37 + a.track.x[0] * 0.013 + a.track.z[0] * 0.011) < 0.5 ? 0 : 1
  let side = hash(a.seed * 1.7 + a.track.total) < 0.5 ? -1 : 1
  let s = 6 + hash(a.seed) * LAMP_SPACING_M * 0.5
  let i = 0
  while (s < a.track.total - 4 && out.length < cap) {
    const jitter = (hash(a.seed + i * 3.1) - 0.5) * 6
    const sj = Math.max(0, Math.min(a.track.total, s + jitter))
    const c = trackAt(a.track, sj)
    const [tx, tz] = tangentAt(a.track, sj, 4)
    // Left normal of the travel direction; side picks which edge
    const nx = -tz * side
    const nz = tx * side
    const off = a.half + LAMP_VERGE_M
    const x = c.x + nx * off
    const z = c.z + nz * off
    const gy = a.groundY(x, z)
    if (a.ok(x, z, gy)) out.push({ x, y: gy, z, yaw: Math.atan2(-nx, -nz), tone })
    side = -side
    s += LAMP_SPACING_M
    i++
  }
  return out
}

/** The sites as the packed buffer the world reads off a cell */
export function packLamps(sites: ReadonlyArray<LampSite>): Float32Array {
  const out = new Float32Array(sites.length * LAMP_STRIDE)
  sites.forEach((l, k) => out.set([l.x, l.y, l.z, l.yaw, l.tone, 0], k * LAMP_STRIDE))
  return out
}
