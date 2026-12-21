// Real ground colour along the route for a subtle tint (field patterns): Sentinel-2 cloudless
// 2016 by EOX (CC BY 4.0), averaged by our backend (GET /world-tint) into ~40 m cells over a
// 1 km corridor each side, sent as binary corridor rows (RGB565 per cell) and kept that way
// (row-runs.ts). Pure decoding and lookups; the fetch is components/world3d/tint-source.ts,
// the decode runs in the tiles worker when there is one (grid-decode.ts).

import { colourAt, colourRowsFromBytes, type ColourRows } from './row-runs'

export interface TintGrid {
  west: number
  north: number
  dLng: number
  dLat: number
  w: number
  h: number
  res: number
  rows: ColourRows
}

/** The binary answer's header size (backend world-tint.ts TINT_HEADER) */
const HEADER = 52

/** The backend's binary answer → a grid; null when malformed */
export function decodeTint(buf: ArrayBuffer): TintGrid | null {
  if (buf.byteLength < HEADER) return null
  const dv = new DataView(buf)
  if (dv.getUint8(0) !== 0x54 || dv.getUint8(1) !== 0x4e || dv.getUint8(2) !== 0x32) return null
  const west = dv.getFloat64(4, true)
  const north = dv.getFloat64(12, true)
  const dLng = dv.getFloat64(20, true)
  const dLat = dv.getFloat64(28, true)
  const w = dv.getUint32(36, true)
  const h = dv.getUint32(40, true)
  const res = dv.getUint16(44, true)
  if (!(dLng > 0 && dLat > 0) || w <= 0 || h <= 0 || w > 65535 || h > 1_000_000) return null
  try {
    return { west, north, dLng, dLat, w, h, res, rows: colourRowsFromBytes(dv, HEADER, w, h) }
  } catch {
    return null
  }
}

/** The ground colour at a point as [r, g, b] in 0..1, or null (outside the corridor, no imagery) */
export function tintAt(g: TintGrid, lng: number, lat: number): [number, number, number] | null {
  const x = Math.floor((lng - g.west) / g.dLng)
  const y = Math.floor((g.north - lat) / g.dLat)
  const c = colourAt(g.rows, x, y)
  if (c < 0) return null
  return [(c >> 11) / 31, ((c >> 5) & 63) / 63, (c & 31) / 31]
}
