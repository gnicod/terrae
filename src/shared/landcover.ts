// ESA WorldCover 10 m 2021 (CC BY 4.0) along the route, from our backend (GET /landcover,
// backend/src/landcover): a lat/lng class grid over a 2 km corridor each side of the road, for
// the ground OSM never tagged (the open Sahara, the outback, Amazon pasture against forest).
// Pure decoding and lookups here; the fetch is components/world3d/landcover-source.ts. The grid
// stays as run-length rows (row-runs.ts), decoded in the tiles worker when there is one.

import { base64Bytes, decodeGridJob, type GridJob } from './grid-decode'
import { classAt, type ClassRows } from './row-runs'

// Internal ground codes for satellite cover where no OSM feature exists.
export const WC_SHRUB_CODE = 252
export const WC_BARE_CODE = 253

/** WorldCover classes (0 = no data or outside the corridor) */
export type WorldCoverClass = 0 | 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 95 | 100

export const WORLDCOVER = {
  tree: 10,
  shrub: 20,
  grass: 30,
  crop: 40,
  built: 50,
  bare: 60,
  snow: 70,
  water: 80,
  wetland: 90,
  mangrove: 95,
  moss: 100,
} as const

/** The class values kept (anything else, and 255 outside the corridor, reads as no data) */
const ALLOWED = new Uint8Array(256)
for (const v of Object.values(WORLDCOVER)) ALLOWED[v] = 1

export interface LandcoverGrid {
  west: number
  north: number
  dLng: number
  dLat: number
  w: number
  h: number
  res: number
  /** The classes as run-length rows (row-runs.ts): memory near the download size */
  rows: ClassRows
}

export type LandcoverMeta = Omit<LandcoverGrid, 'rows'>

/** The backend answer → its grid description and the decode job (for the worker); null when malformed */
export function landcoverJob(json: unknown): { meta: LandcoverMeta; job: GridJob } | null {
  const a = json as { v?: number; west?: number; north?: number; dLng?: number; dLat?: number; w?: number; h?: number; res?: number; rle?: string }
  if (!a || a.v !== 1 || typeof a.rle !== 'string') return null
  const nums = [a.west, a.north, a.dLng, a.dLat, a.w, a.h]
  if (!nums.every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const w = a.w!
  const h = a.h!
  if (w <= 0 || h <= 0 || w > 65535 || w * h > 30_000_000 || a.dLng! <= 0 || a.dLat! <= 0) return null
  let bytes: Uint8Array
  try {
    bytes = base64Bytes(a.rle)
  } catch {
    return null
  }
  return { meta: { west: a.west!, north: a.north!, dLng: a.dLng!, dLat: a.dLat!, w, h, res: a.res ?? 40 }, job: { kind: 'class', bytes, w, h, allowed: ALLOWED } }
}

/** The backend answer → a grid, decoded here (the source decodes in the worker); null when malformed */
export function decodeLandcover(json: unknown): LandcoverGrid | null {
  const j = landcoverJob(json)
  if (!j) return null
  try {
    const r = decodeGridJob(j.job)
    return r.kind === 'class' ? { ...j.meta, rows: r.rows } : null
  } catch {
    return null
  }
}

/** The class at a point (0 = no data or outside the corridor) */
export function landcoverClassAt(g: LandcoverGrid, lng: number, lat: number): WorldCoverClass {
  const x = Math.floor((lng - g.west) / g.dLng)
  const y = Math.floor((g.north - lat) / g.dLat)
  return classAt(g.rows, x, y) as WorldCoverClass
}

/**
 * The ground a WorldCover class fills untagged ground with (plan 2.3, B1b), in the names of
 * biome.ts LocalGround. Bare ground is sand in a desert biome, bare otherwise
 */
export function groundOfWorldCover(cls: WorldCoverClass, desert = false): 'wood' | 'scrub' | 'grass' | 'farmland' | 'residential' | 'sand' | 'bare' | 'ice' | 'water' | 'wetland' | null {
  switch (cls) {
    case 10: return 'wood'
    case 20: return 'scrub'
    case 30: return 'grass'
    case 40: return 'farmland'
    case 50: return 'residential'
    case 60: return desert ? 'sand' : 'bare'
    case 70: return 'ice'
    case 80: return 'water'
    case 90: case 95: return 'wetland'
    case 100: return 'bare'
    default: return null
  }
}
