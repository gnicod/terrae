// Road surfaces for the 3D world (founder, 2026-10-05: "some roads are gravel, others are cobbles").
// One id per surface, shared by the look (road-material.ts SURFACE_GLSL), our route mesh (the
// per-vertex `aSurf` attribute, road-mesh.ts) and the side-road paint (the paint index's alpha:
// SURFACE_BY_PAINT keeps today's look from the A channel). The real data (BRouter way tags for our
// route, OSM `surface` for side roads) and the rolling resistance come later; until then a review
// override drives it: ?w3dsurface=cobbles, or ?w3dsurface=test for one surface per 400 m.

import { engineDebug } from '../engine/debug'

export const SURFACES = ['asphalt', 'concrete', 'gravel', 'cobbles', 'paving', 'path'] as const
export type Surface = (typeof SURFACES)[number]

/** Shader ids (keep in step with SURFACE_GLSL in road-material.ts) */
export const SURFACE_ID: Record<Surface, number> = { asphalt: 0, concrete: 1, gravel: 2, cobbles: 3, paving: 4, path: 5 }

/** Paint index alpha: no surface id on this page, the A channel decides (paved asphalt, gravel, dirt) as before */
export const SURFACE_BY_PAINT = 255

/** OSM / BRouter `surface` tag values to our surfaces (unknown: null, keep the road class default) */
export function surfaceFromTag(tag: string | null | undefined): Surface | null {
  if (!tag) return null
  const t = tag.toLowerCase()
  if (t === 'asphalt' || t === 'paved' || t === 'chipseal') return 'asphalt'
  if (t.startsWith('concrete')) return 'concrete'
  if (t === 'sett' || t === 'cobblestone' || t === 'unhewn_cobblestone' || t === 'cobblestone:flattened') return 'cobbles'
  if (t === 'paving_stones' || t === 'bricks' || t === 'paving_stones:30') return 'paving'
  if (t === 'compacted' || t === 'fine_gravel' || t === 'gravel' || t === 'pebblestone' || t === 'unpaved') return 'gravel'
  if (t === 'dirt' || t === 'earth' || t === 'ground' || t === 'grass' || t === 'mud' || t === 'sand' || t === 'grass_paver') return 'path'
  return null
}

/** Review override: a surface for the whole route, 'test' (one per 400 m, in SURFACES order), or none */
export type SurfaceOverride = Surface | 'test' | null

export function parseSurfaceOverride(search: string): SurfaceOverride {
  const v = new URLSearchParams(search).get('w3dsurface')
  if (v === 'test') return 'test'
  return (SURFACES as readonly string[]).includes(v ?? '') ? (v as Surface) : null
}

/** The surface id at a distance along our route under an override (asphalt without one) */
export function surfaceIdAt(s: number, override: SurfaceOverride): number {
  if (!override) return SURFACE_ID.asphalt
  if (override === 'test') return Math.floor(Math.max(0, s) / 400) % SURFACES.length
  return SURFACE_ID[override]
}

/** Centre dashes only on sealed roads */
export function hasDashes(id: number): boolean {
  return id === SURFACE_ID.asphalt || id === SURFACE_ID.concrete
}

/** The review override (?w3dsurface, the world's EngineDebug.surface; null outside a world) */
export function reviewSurface(): SurfaceOverride {
  return engineDebug().surface
}

// ---------- the route's real surface (task 10): the planner's surface stretches ----------

/** The planner's surface classes (types SurfaceType, lib/surface.ts) */
export type SurfaceClass = 'paved' | 'compacted-gravel' | 'loose-gravel' | 'unpaved-dirt' | 'cobbles' | 'unknown'

/** A stretch of the route with one surface (types SurfaceSegment), metres from the start */
export interface SurfaceStretch {
  startDistance: number
  endDistance: number
  surface: SurfaceClass
  /** The OSM tag it was read from (`surface=fine_gravel`), when known */
  surfaceInfo?: string
}

/** Rolling resistance on asphalt: the rider's own Crr is for this road */
export const ASPHALT_CRR = 0.004

/**
 * Rolling resistance by surface for a road bike on 28 mm tyres, from published roll-down and
 * drum tests (smooth asphalt 0.004; concrete a little more; paving stones about 1.5x; compacted
 * gravel 2x; cobbles and loose gravel 3x; dirt and grass about 4x)
 */
export const CRR_BY_ID: Record<number, number> = { [SURFACE_ID.asphalt]: 0.004, [SURFACE_ID.concrete]: 0.0045, [SURFACE_ID.paving]: 0.006, [SURFACE_ID.gravel]: 0.008, [SURFACE_ID.cobbles]: 0.012, [SURFACE_ID.path]: 0.015 }
const LOOSE_GRAVEL_CRR = 0.012

/** The look id for a planner surface class, refined by its OSM tag when that says more (paving, concrete) */
export function surfaceIdOfClass(cls: SurfaceClass, info?: string): number {
  // No surface tag on a track or a path: unpaved (gravel ruts, a worn line), never asphalt
  const way = info?.match(/highway=(\w+)/)?.[1]
  if (cls === 'unknown' && way === 'track') return SURFACE_ID.gravel
  if (cls === 'unknown' && (way === 'path' || way === 'bridleway' || way === 'footway')) return SURFACE_ID.path
  const tag = info?.match(/surface=([\w:]+)/)?.[1]
  const fromTag = surfaceFromTag(tag)
  if (fromTag && (cls === 'paved' || cls === 'unknown')) return SURFACE_ID[fromTag]
  switch (cls) {
    case 'compacted-gravel':
    case 'loose-gravel': return SURFACE_ID.gravel
    case 'unpaved-dirt': return SURFACE_ID.path
    case 'cobbles': return fromTag === 'paving' ? SURFACE_ID.paving : SURFACE_ID.cobbles
    default: return SURFACE_ID.asphalt
  }
}

/** Crr for a planner surface class (loose gravel rolls worse than compacted) */
export function crrOfClass(cls: SurfaceClass, info?: string): number {
  if (cls === 'loose-gravel') return LOOSE_GRAVEL_CRR
  // An untagged track: between compacted and loose gravel
  if (cls === 'unknown' && /highway=track/.test(info ?? '')) return 0.01
  return CRR_BY_ID[surfaceIdOfClass(cls, info)] ?? ASPHALT_CRR
}

export interface RouteSurface {
  /** Look id at metres along the world's track */
  idAt(s: number): number
  /** Rolling resistance at metres along the world's track */
  crrAt(s: number): number
  /** Some stretch is not asphalt */
  any: boolean
}

/**
 * The route's surface along the world's track. `scale`: planner metres per track metre (the two
 * measure the route a little differently). A review override (?w3dsurface=) wins for the look;
 * no stretches: asphalt everywhere
 */
export function routeSurface(stretches: readonly SurfaceStretch[] | null | undefined, scale = 1, override: SurfaceOverride = null): RouteSurface {
  const list = (stretches ?? []).filter((x) => x.endDistance > x.startDistance).slice().sort((a, b) => a.startDistance - b.startDistance)
  const ids = list.map((x) => surfaceIdOfClass(x.surface, x.surfaceInfo))
  const crrs = list.map((x) => crrOfClass(x.surface, x.surfaceInfo))
  const find = (s: number): number => {
    const d = s * scale
    let lo = 0
    let hi = list.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (list[mid].endDistance <= d) lo = mid + 1
      else if (list[mid].startDistance > d) hi = mid - 1
      else return mid
    }
    return -1
  }
  return {
    any: !!override || ids.some((id) => id !== SURFACE_ID.asphalt),
    idAt: (s) => {
      if (override) return surfaceIdAt(s, override)
      const k = find(s)
      return k < 0 ? SURFACE_ID.asphalt : ids[k]
    },
    crrAt: (s) => {
      if (override) return CRR_BY_ID[surfaceIdAt(s, override)] ?? ASPHALT_CRR
      const k = find(s)
      return k < 0 ? ASPHALT_CRR : crrs[k]
    },
  }
}

/** Unpaved looks (gravel, path): no kerb, an earthy verge beside them */
export function isUnpavedId(id: number): boolean {
  return id === SURFACE_ID.gravel || id === SURFACE_ID.path
}
