// The 3D world's local metric frame: x = metres east of the route start, z = metres south
// of it (three.js is y-up and the default camera looks down -z, so -z is north), y = metres
// of altitude above the start's altitude.
//
// A tangent-plane approximation (metres per degree at the origin's latitude, WGS84 series).
// Over the 15 km far ring the error is under 0.2% in scale, far below what a 13 m DEM pixel
// shows, and everything (route, DEM, OSM) goes through the same function, so layers line up.

export interface LocalProjection {
  lng0: number
  lat0: number
  /** Metres per degree of longitude / latitude at the origin */
  kx: number
  ky: number
  /** [x, z] in metres for a lng/lat */
  toLocal(lng: number, lat: number): [number, number]
  /** [lng, lat] for a local x, z */
  toLngLat(x: number, z: number): [number, number]
}

/** Metres per degree of latitude at a latitude (WGS84) */
export function metresPerDegLat(lat: number): number {
  const p = (lat * Math.PI) / 180
  return 111132.92 - 559.82 * Math.cos(2 * p) + 1.175 * Math.cos(4 * p) - 0.0023 * Math.cos(6 * p)
}

/** Metres per degree of longitude at a latitude (WGS84) */
export function metresPerDegLng(lat: number): number {
  const p = (lat * Math.PI) / 180
  return 111412.84 * Math.cos(p) - 93.5 * Math.cos(3 * p) + 0.118 * Math.cos(5 * p)
}

export function localProjection(lng0: number, lat0: number): LocalProjection {
  const kx = metresPerDegLng(lat0)
  const ky = metresPerDegLat(lat0)
  return {
    lng0,
    lat0,
    kx,
    ky,
    toLocal: (lng, lat) => [(lng - lng0) * kx, -(lat - lat0) * ky],
    toLngLat: (x, z) => [lng0 + x / kx, lat0 - z / ky],
  }
}
