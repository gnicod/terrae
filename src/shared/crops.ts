// The field mosaic's data (the realism roadmap's Y4): the crop type under every ~30 m of the
// route corridor, from EUCROPMAP 2022 (JRC, © European Union, CC BY 4.0) through our backend
// (GET /crops), each OSM field's majority crop, and a crop calendar: what a field of that crop
// looks like in a month. Pure; the fetch is components/world3d/crops-source.ts. The grid stays as
// run-length rows (row-runs.ts), decoded in the tiles worker when there is one.

import { base64Bytes, decodeGridJob, type GridJob } from './grid-decode'
import { classAt, type ClassRows } from './row-runs'

export type CropStage = 'bare' | 'sown' | 'young' | 'green' | 'flowering' | 'ripening' | 'ripe' | 'stubble' | 'ploughed' | 'flooded'

export interface CropGrid {
  west: number
  north: number
  dLng: number
  dLat: number
  w: number
  h: number
  /** Class names by index, [0] = no data */
  classes: string[]
  /** Class indexes as run-length rows (row-runs.ts), 0 = no data or outside the corridor */
  rows: ClassRows
}

export type CropMeta = Omit<CropGrid, 'rows'>

/** The backend answer → its grid description and the decode job (for the worker); null when malformed */
export function cropsJob(json: unknown): { meta: CropMeta; job: GridJob } | null {
  const a = json as { v?: number; west?: number; north?: number; dLng?: number; dLat?: number; w?: number; h?: number; classes?: unknown; rle?: string }
  if (!a || a.v !== 1 || typeof a.rle !== 'string' || !Array.isArray(a.classes)) return null
  if (![a.west, a.north, a.dLng, a.dLat, a.w, a.h].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const w = a.w!
  const h = a.h!
  if (w <= 0 || h <= 0 || w > 65535 || w * h > 40_000_000 || a.dLng! <= 0 || a.dLat! <= 0) return null
  let bytes: Uint8Array
  try {
    bytes = base64Bytes(a.rle)
  } catch {
    return null
  }
  const classes = (a.classes as unknown[]).map((c) => String(c))
  const allowed = new Uint8Array(256)
  for (let i = 1; i < Math.min(255, classes.length); i++) allowed[i] = 1
  return { meta: { west: a.west!, north: a.north!, dLng: a.dLng!, dLat: a.dLat!, w, h, classes }, job: { kind: 'class', bytes, w, h, allowed } }
}

/** The backend answer → a grid, decoded here (the source decodes in the worker); null when malformed */
export function decodeCrops(json: unknown): CropGrid | null {
  const j = cropsJob(json)
  if (!j) return null
  try {
    const r = decodeGridJob(j.job)
    return r.kind === 'class' ? { ...j.meta, rows: r.rows } : null
  } catch {
    return null
  }
}

/** The crop at a point ('' = no data) */
export function cropAt(g: CropGrid, lng: number, lat: number): string {
  const x = Math.floor((lng - g.west) / g.dLng)
  const y = Math.floor((g.north - lat) / g.dLat)
  return g.classes[classAt(g.rows, x, y)] ?? ''
}

function inRing(ring: ReadonlyArray<readonly [number, number]>, lng: number, lat: number): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

/** A field polygon's majority crop ([lng, lat] ring), '' when no cell inside has data */
export function majorityCrop(g: CropGrid, ring: ReadonlyArray<readonly [number, number]>): string {
  let w = Infinity
  let s = Infinity
  let e = -Infinity
  let n = -Infinity
  for (const [x, y] of ring) {
    w = Math.min(w, x)
    e = Math.max(e, x)
    s = Math.min(s, y)
    n = Math.max(n, y)
  }
  const x0 = Math.max(0, Math.floor((w - g.west) / g.dLng))
  const x1 = Math.min(g.w - 1, Math.floor((e - g.west) / g.dLng))
  const y0 = Math.max(0, Math.floor((g.north - n) / g.dLat))
  const y1 = Math.min(g.h - 1, Math.floor((g.north - s) / g.dLat))
  const count = new Map<number, number>()
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const c = classAt(g.rows, x, y)
      if (!c || !inRing(ring, g.west + (x + 0.5) * g.dLng, g.north - (y + 0.5) * g.dLat)) continue
      count.set(c, (count.get(c) ?? 0) + 1)
    }
  }
  let best = 0
  let bn = 0
  for (const [c, k] of count) if (k > bn) [best, bn] = [c, k]
  return best ? g.classes[best] : ''
}

// The crop calendar: each crop's look month by month (January first) at about 47°N; further
// south everything comes a little earlier
const WINTER_CEREAL: CropStage[] = ['young', 'young', 'green', 'green', 'green', 'ripening', 'ripe', 'stubble', 'ploughed', 'sown', 'young', 'young']
const CALENDAR: Record<string, CropStage[]> = {
  'common-wheat': WINTER_CEREAL,
  'durum-wheat': WINTER_CEREAL,
  barley: ['young', 'young', 'green', 'green', 'ripening', 'ripe', 'stubble', 'stubble', 'ploughed', 'sown', 'young', 'young'],
  rye: WINTER_CEREAL,
  oats: ['bare', 'bare', 'sown', 'young', 'green', 'green', 'ripe', 'stubble', 'ploughed', 'bare', 'bare', 'bare'],
  triticale: WINTER_CEREAL,
  'other-cereals': WINTER_CEREAL,
  rapeseed: ['young', 'young', 'green', 'flowering', 'green', 'ripening', 'stubble', 'stubble', 'sown', 'young', 'young', 'young'],
  maize: ['bare', 'bare', 'ploughed', 'ploughed', 'sown', 'young', 'green', 'green', 'ripening', 'ripe', 'stubble', 'bare'],
  sunflower: ['bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'flowering', 'ripening', 'ripe', 'stubble', 'bare', 'bare'],
  'sugar-beet': ['bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'green', 'green', 'green', 'green', 'bare', 'bare'],
  potatoes: ['bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'flowering', 'green', 'ripe', 'bare', 'bare', 'bare'],
  'other-root-crops': ['bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'green', 'green', 'green', 'bare', 'bare', 'bare'],
  soya: ['bare', 'bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'green', 'ripe', 'stubble', 'bare', 'bare'],
  'dry-pulses': ['bare', 'bare', 'sown', 'young', 'green', 'flowering', 'ripe', 'stubble', 'ploughed', 'bare', 'bare', 'bare'],
  'other-industrial-crops': ['bare', 'bare', 'ploughed', 'sown', 'young', 'green', 'green', 'ripening', 'ripe', 'stubble', 'bare', 'bare'],
  'fodder-crops': ['young', 'young', 'green', 'green', 'green', 'green', 'green', 'green', 'green', 'green', 'young', 'young'],
  rice: ['bare', 'bare', 'bare', 'ploughed', 'flooded', 'young', 'green', 'green', 'ripe', 'stubble', 'bare', 'bare'],
  'bare-arable': ['ploughed', 'ploughed', 'ploughed', 'ploughed', 'bare', 'bare', 'bare', 'bare', 'ploughed', 'ploughed', 'ploughed', 'ploughed'],
}

/** A field of `crop` in a calendar month (0 = January) at a latitude; null for what is no crop */
export function cropStage(crop: string, month: number, lat = 47): CropStage | null {
  const cal = CALENDAR[crop]
  if (!cal) return null
  // About two weeks earlier per 5° south of 47°N (a month earlier in Andalusia), later north
  const shift = Math.max(-1, Math.min(1, Math.round((47 - lat) / 10)))
  return cal[(((month + shift) % 12) + 12) % 12]
}
