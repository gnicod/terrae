// World v2 cell blob (job J14): the map between a cell's own frame (tile units, QUANT = 4096 a tile side, v down) and the
// session's local metres. decodeTile (mvt-decode.ts) makes a point with proj.toLocal(tileToLngLat(tile, px, py, extent)); the
// local projection is separable (x depends on lng only, z on lat only), so a blob point is projected with two table lookups
// that run the very same arithmetic, bit for bit, as the live decode, and the bake inverts them (and checks it did).
import type { TileId } from '../engine/tile-math'
import type { LocalProjection } from '../shared/projection'
import { tileFraction, tileToLngLat } from '../shared/tiles'
import { QUANT } from '../v2/cell-blob'

/** Tile units either side of the tile a table covers (the vector tiles carry a buffer of 64 to 256) */
const REACH = 1024

export interface TileFrame {
  tile: TileId
  /** Local metres of a tile-unit coordinate (any real number; integers are cached) */
  x(px: number): number
  z(py: number): number
  /** Tile units (unrounded) of a local point */
  toTile(x: number, z: number): [number, number]
}

export function tileFrame(tile: TileId, proj: LocalProjection): TileFrame {
  const size = QUANT + 2 * REACH + 1
  const xs = new Float64Array(size).fill(NaN)
  const zs = new Float64Array(size).fill(NaN)
  const xOf = (px: number) => proj.toLocal(tileToLngLat(tile, px, 0, QUANT)[0], proj.lat0)[0]
  const zOf = (py: number) => proj.toLocal(proj.lng0, tileToLngLat(tile, 0, py, QUANT)[1])[1]
  return {
    tile,
    x(px) {
      const k = px + REACH
      if (Number.isInteger(px) && k >= 0 && k < size) {
        const c = xs[k]
        if (c === c) return c
        return (xs[k] = xOf(px))
      }
      return xOf(px)
    },
    z(py) {
      const k = py + REACH
      if (Number.isInteger(py) && k >= 0 && k < size) {
        const c = zs[k]
        if (c === c) return c
        return (zs[k] = zOf(py))
      }
      return zOf(py)
    },
    toTile(x, z) {
      const [lng, lat] = proj.toLngLat(x, z)
      const f = tileFraction(lng, lat, tile)
      return [f.u * QUANT, f.v * QUANT]
    },
  }
}

/** Largest distance, metres, between a local point and the same point sent into a blob and back */
export const PACK_TOLERANCE_M = 1e-6

/** Rails are kept at 1/64 of a tile unit (clipToSquare cuts at non-integer positions) */
export const RAIL_SCALE = 64
