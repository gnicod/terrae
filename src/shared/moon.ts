// World v2 S5b: where the moon is. A compact lunar ephemeris (the six biggest terms of Meeus ch. 47, good to about 1-2 degrees, which is
// all a painted disc and a key light need). Pure: a date and a place in, an elevation and a compass azimuth out. v1 never reads it.
import type { SunPosition } from './sun'

const RAD = Math.PI / 180

/** The moon's equatorial place (degrees) at a moment: geocentric, no parallax (under 1 degree) */
export function moonEquatorial(date: Date): { ra: number; dec: number } {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const L = 218.316 + 13.176396 * n
  const M = (134.963 + 13.064993 * n) * RAD
  const F = (93.272 + 13.22935 * n) * RAD
  const lon = (L + 6.289 * Math.sin(M)) * RAD
  const lat = 5.128 * Math.sin(F) * RAD
  const eps = (23.439 - 0.0000004 * n) * RAD
  const x = Math.cos(lat) * Math.cos(lon)
  const y = Math.cos(lat) * Math.sin(lon) * Math.cos(eps) - Math.sin(lat) * Math.sin(eps)
  const z = Math.cos(lat) * Math.sin(lon) * Math.sin(eps) + Math.sin(lat) * Math.cos(eps)
  return { ra: ((Math.atan2(y, x) / RAD) % 360 + 360) % 360, dec: Math.asin(z) / RAD }
}

/** The moon's elevation and compass azimuth (degrees, clockwise from north) seen from lat/lng at a moment */
export function moonPosition(date: Date, lat: number, lng: number): SunPosition {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const { ra, dec } = moonEquatorial(date)
  const gmstH = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24
  const h = ((((gmstH * 15 + lng - ra + 180) % 360) + 360) % 360 - 180) * RAD
  const p = lat * RAD
  const d = dec * RAD
  const el = Math.asin(Math.sin(p) * Math.sin(d) + Math.cos(p) * Math.cos(d) * Math.cos(h))
  const az = Math.atan2(-Math.sin(h), Math.tan(d) * Math.cos(p) - Math.sin(p) * Math.cos(h))
  return { el: el / RAD, az: ((az / RAD) % 360 + 360) % 360 }
}
