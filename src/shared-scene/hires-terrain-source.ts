// High-resolution terrain near the road (backend GET /terrain/{z}/{x}/{y}.png, Terrarium PNG
// tiles): IGN RGE ALTI 1-5 m in France, swissALTI3D 2 m in Switzerland, MDT05 5 m in Spain, the
// South Tyrol DTM 2.5 m and TINITALY 10 m in Italy, Copernicus GLO-30 elsewhere. z15 tiles
// (about 3-5 m a pixel) within a reach of the route, loaded chunk by chunk under a byte budget
// set by the detail tier; heightAt answers null where none is held, and the caller keeps its
// Terrarium tiles (tile-store.ts rawDem). The fine terrain owns the ground over the whole planned
// tile set (fine-cover.ts: every hilly chunk's tiles, a pure function of the route), not just
// within its reach: a chunk also loads the planned tiles under its grown ground, so two chunks
// meeting read the same heights whichever builds first.

import { sampleHeight, DEM_TILE_PX, type TileKey, type TilePixels } from '../engine/dem'
import type { DetailTier } from '../shared/detail'
import type { LocalProjection } from '../shared/projection'
import type { Track } from '../shared/route-track'
import { tileKey, tilesAlong } from '../shared/tiles'
import { FineCover, lngLatBox } from '../shared/fine-cover'
import type { ChunkRange } from '../shared/chunk-plan'
import type { TileId } from '../engine/tile-math'

export const HIRES_ZOOM = 15
/** Tiles asked per chunk at most */
const PER_LOAD = 64
const CONCURRENCY = 4

export interface HiresOptions {
  /** Metres either side of the road the fine tiles cover */
  reachM: number
  /** Bytes downloaded per ride at most; past it, chunks keep the Terrarium tiles */
  maxBytes: number
  /** Decoded tiles held at most (~260 KB each) */
  maxTiles: number
  /** A chunk whose road rises and falls less than this (m) is left on Terrarium; 0 = always fine */
  minReliefM: number
}

/** The phone budget by detail tier (the ride's data layers add about 1.5 MB per 100 km) */
export const HIRES_TIERS: Record<DetailTier, HiresOptions> = {
  low: { reachM: 200, maxBytes: 8 * 1024 * 1024, maxTiles: 64, minReliefM: 30 },
  medium: { reachM: 200, maxBytes: 8 * 1024 * 1024, maxTiles: 64, minReliefM: 30 },
  high: { reachM: 300, maxBytes: 16 * 1024 * 1024, maxTiles: 96, minReliefM: 0 },
  ultra: { reachM: 300, maxBytes: 16 * 1024 * 1024, maxTiles: 96, minReliefM: 0 },
  epic: { reachM: 400, maxBytes: 32 * 1024 * 1024, maxTiles: 160, minReliefM: 0 },
}

export function hiresOptionsFor(tier: DetailTier): HiresOptions {
  return HIRES_TIERS[tier]
}

/** One tile's pixels and how many bytes came over the wire; null when there is none */
export type HiresFetcher = (key: TileKey, signal: AbortSignal) => Promise<{ pixels: TilePixels; bytes: number } | null>

/** The browser fetcher: the PNG decoded through an ImageBitmap, its size counted. template: hiresTemplate(endpoints.api) */
export function browserHiresFetcher(template: string): HiresFetcher {
  return async ({ z, x, y }, signal) => {
    const url = template.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y))
    const res = await fetch(url, { signal, mode: 'cors', credentials: 'omit' })
    if (!res.ok) return null
    const blob = await res.blob()
    const bitmap = await createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' })
    try {
      if (bitmap.width !== DEM_TILE_PX || bitmap.height !== DEM_TILE_PX) return null
      const canvas = typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(DEM_TILE_PX, DEM_TILE_PX)
        : Object.assign(document.createElement('canvas'), { width: DEM_TILE_PX, height: DEM_TILE_PX })
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (!ctx) return null
      ctx.drawImage(bitmap, 0, 0)
      return { pixels: ctx.getImageData(0, 0, DEM_TILE_PX, DEM_TILE_PX).data, bytes: blob.size }
    } finally {
      bitmap.close()
    }
  }
}

export interface HiresLoad {
  loaded: number
  missing: number
  /** Why nothing was asked: a flat chunk, or the ride's byte budget spent */
  skipped?: 'flat' | 'budget'
}

export interface HiresTerrain {
  /**
   * Loads the fine tiles along a stretch of the route (metres), and the planned ones under `box`
   * (the chunk's grown ground, local metres: its neighbours' tiles where they meet)
   */
  load(range: [number, number], signal?: AbortSignal, box?: { minX: number; minZ: number; maxX: number; maxZ: number }): Promise<HiresLoad>
  /** How much the fine terrain owns the ground at a point (0..1; fine-cover.ts), whether held or not */
  weightAtLocal(x: number, z: number): number
  /** Height above sea level at a point, metres; null where no fine tile is held */
  heightAt(lng: number, lat: number): number | null
  /** The same at world metres */
  heightAtLocal(x: number, z: number): number | null
  /** Tiles held now */
  size(): number
  /** Bytes downloaded so far this ride */
  bytes(): number
  readonly options: HiresOptions
}

/** The rise and fall of the road over a stretch, m */
function relief(track: Track, [s0, s1]: [number, number]): number {
  const step = track.s[1] - track.s[0]
  let lo = Infinity
  let hi = -Infinity
  for (let i = Math.max(0, Math.floor(s0 / step)); i < track.n && track.s[i] <= s1; i++) {
    lo = Math.min(lo, track.y[i])
    hi = Math.max(hi, track.y[i])
  }
  return hi > lo ? hi - lo : 0
}

/** The planned fine tiles: what each chunk that is not flat asks along its stretch (`ranges`; the whole route as one without) */
export function plannedHiresTiles(track: Track, proj: LocalProjection, options: HiresOptions, ranges?: readonly Pick<ChunkRange, 's0' | 's1'>[]): Set<string> {
  const out = new Set<string>()
  for (const r of ranges ?? [{ s0: 0, s1: track.total }]) {
    if (options.minReliefM > 0 && relief(track, [r.s0, r.s1]) < options.minReliefM) continue
    for (const t of tilesAlong(track, proj, HIRES_ZOOM, options.reachM, PER_LOAD, 100, [r.s0, r.s1]).tiles) out.add(tileKey(t))
  }
  return out
}

export function createHiresTerrain(
  track: Track,
  proj: LocalProjection,
  options: HiresOptions,
  fetchTile: HiresFetcher,
  ranges?: readonly Pick<ChunkRange, 's0' | 's1'>[],
): HiresTerrain {
  // Insertion order = age: the oldest go first past the cap
  const tiles = new Map<string, TilePixels | null>()
  let spent = 0
  const get = (id: string) => tiles.get(id) ?? undefined
  const heightAt = (lng: number, lat: number) => sampleHeight(lng, lat, HIRES_ZOOM, get)
  let cover: FineCover | null = null
  const coverOf = () => (cover ??= new FineCover(plannedHiresTiles(track, proj, options, ranges), HIRES_ZOOM))
  return {
    options,
    async load(range, signal, box) {
      if (spent >= options.maxBytes) return { loaded: 0, missing: 0, skipped: 'budget' }
      const flat = options.minReliefM > 0 && relief(track, range) < options.minReliefM
      const want: TileId[] = flat ? [] : tilesAlong(track, proj, HIRES_ZOOM, options.reachM, PER_LOAD, 100, range).tiles
      // A flat chunk still loads its hilly neighbours' tiles under its ground (it meets them there)
      if (box) {
        const seen = new Set(want.map(tileKey))
        for (const t of coverOf().tilesIn(...lngLatBox(proj, box))) if (!seen.has(tileKey(t))) want.push(t)
      }
      if (flat && !want.length) return { loaded: 0, missing: 0, skipped: 'flat' }
      const todo = want.filter((t) => !tiles.has(tileKey(t)))
      let loaded = 0
      let missing = 0
      let next = 0
      const worker = async () => {
        while (next < todo.length && spent < options.maxBytes) {
          const t = todo[next++]
          let got: { pixels: TilePixels; bytes: number } | null = null
          try {
            got = await fetchTile(t, signal ?? new AbortController().signal)
          } catch {
            got = null
          }
          if (got) {
            loaded++
            spent += got.bytes
          } else missing++
          tiles.set(tileKey(t), got?.pixels ?? null)
          while (tiles.size > options.maxTiles) tiles.delete(tiles.keys().next().value as string)
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker))
      return spent >= options.maxBytes && next < todo.length ? { loaded, missing, skipped: 'budget' } : { loaded, missing }
    },
    heightAt,
    weightAtLocal(x, z) {
      const [lng, lat] = proj.toLngLat(x, z)
      return coverOf().weight(lng, lat)
    },
    heightAtLocal(x, z) {
      const [lng, lat] = proj.toLngLat(x, z)
      return heightAt(lng, lat)
    },
    size: () => tiles.size,
    bytes: () => spent,
  }
}
