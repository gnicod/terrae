// Which slippy tiles the world needs: every tile within `radiusM` of the road at a zoom,
// in road order (the first stretch loads first), capped so a long route can't ask for
// hundreds of tiles.

import { tileFor, type TileId } from '../engine/tile-math'
import type { LocalProjection } from './projection'
import type { Track } from './route-track'

/** DEM tiles for the corridor (about 13 m a pixel at 45° N), and the far ring's */
export const DEM_NEAR_ZOOM = 13
export const DEM_FAR_ZOOM = 10
/** OpenMapTiles' most detailed level */
export const MVT_ZOOM = 14
/** Corridor and horizon reach, metres from the road */
export const CORRIDOR_REACH_M = 1600
export const FAR_REACH_M = 15000
/** Caps per build: a whole world before streaming, now one chunk (a 30 km Alpine route needs about 25 DEM and 60 vector tiles, a 5 km chunk about 8 and 16) */
export const MAX_DEM_NEAR_TILES = 60
export const MAX_DEM_FAR_TILES = 16
export const MAX_MVT_TILES = 90

export const tileKey = (t: TileId) => `${t.z}/${t.x}/${t.y}`

/**
 * Tiles within `radiusM` of the road at zoom z, in the order the road reaches them.
 * Probes the road every `stepM` metres with a ring of 8 points at the radius plus the centre
 * (tiles at these zooms are wider than the probe gaps, so none is missed). `range`: only the
 * road between these distances (a chunk's)
 */
export function tilesAlong(track: Track, proj: LocalProjection, z: number, radiusM: number, max: number, stepM = 250, range?: [number, number]): { tiles: TileId[]; capped: boolean } {
  const seen = new Set<string>()
  const tiles: TileId[] = []
  const probes: Array<[number, number]> = [[0, 0]]
  const ringN = 16
  for (const r of [radiusM / 2, radiusM]) {
    for (let k = 0; k < ringN; k++) probes.push([Math.cos((k / ringN) * Math.PI * 2) * r, Math.sin((k / ringN) * Math.PI * 2) * r])
  }
  const from = range ? Math.max(0, range[0]) : 0
  const to = range ? Math.min(track.total, range[1]) : track.total
  for (let d = from; ; d += stepM) {
    const at = Math.min(d, to)
    const i = Math.min(track.n - 1, Math.round(at / (track.s[1] - track.s[0])))
    for (const [ox, oz] of probes) {
      const [lng, lat] = proj.toLngLat(track.x[i] + ox, track.z[i] + oz)
      const t = tileFor(lng, lat, z)
      const k = tileKey(t)
      if (seen.has(k)) continue
      seen.add(k)
      if (tiles.length >= max) return { tiles, capped: true }
      tiles.push(t)
    }
    if (at >= to) break
  }
  return { tiles, capped: false }
}

/** Tile x/y fraction of a lng/lat at zoom z (0..1 inside the tile) */
export function tileFraction(lng: number, lat: number, t: TileId): { u: number; v: number } {
  const n = 2 ** t.z
  const latRad = (Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180
  const wx = ((lng + 180) / 360) * n
  const wy = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  return { u: wx - t.x, v: wy - t.y }
}

/** lng/lat of a point given in tile units (0..extent) of tile t */
export function tileToLngLat(t: TileId, px: number, py: number, extent: number): [number, number] {
  const n = 2 ** t.z
  const wx = t.x + px / extent
  const wy = t.y + py / extent
  const lng = (wx / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / n))) * 180) / Math.PI
  return [lng, lat]
}
