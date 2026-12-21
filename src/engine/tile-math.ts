// Slippy-map tile maths for the world engine (E8d, out of the app's lib/flyover-camera.ts, which re-exports it)

export interface TileId {
  z: number
  x: number
  y: number
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, x))
}

/** Slippy-map tile holding a point */
export function tileFor(lng: number, lat: number, z: number): TileId {
  const n = Math.pow(2, z)
  const latRad = (clamp(lat, -85.0511, 85.0511) * Math.PI) / 180
  const x = Math.floor(((lng + 180) / 360) * n)
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n)
  return { z, x: clamp(x, 0, n - 1), y: clamp(y, 0, n - 1) }
}
