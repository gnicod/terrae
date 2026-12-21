// The real sun for the Light picker's Auto time of day: where the sun stands now over the
// route (NOAA's low-precision formulas, well under a degree from 1950 to 2050), and which of
// the painted lights (dawn, morning, midday, golden hour, dusk) that height reads as.

import { moonPosition } from './moon'

export type TimeOfDay = 'dawn' | 'morning' | 'midday' | 'golden' | 'dusk'
export const TIMES_OF_DAY: TimeOfDay[] = ['dawn', 'morning', 'midday', 'golden', 'dusk']

/** The rider's choice: a time of day, or Auto (now, with the real sun over the route) */
export type TimePick = TimeOfDay | 'auto'
export const TIME_PICKS: TimePick[] = ['auto', ...TIMES_OF_DAY]

export interface SunPosition {
  /** Elevation above the horizon, degrees (negative at night) */
  el: number
  /** Compass azimuth, degrees clockwise from north */
  az: number
}

const RAD = Math.PI / 180

/** S5b: where and when each sunPosition result was asked for, so v2's light can place the real moon without v1's callers passing it */
const SUN_CTX = new WeakMap<object, { date: Date; lat: number; lng: number }>()

/** The sun's elevation and azimuth seen from lat/lng at a moment */
export function sunPosition(date: Date, lat: number, lng: number): SunPosition {
  const out = sunPositionRaw(date, lat, lng)
  SUN_CTX.set(out, { date, lat, lng })
  return out
}

function sunPositionRaw(date: Date, lat: number, lng: number): SunPosition {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0
  const L = (280.46 + 0.9856474 * n) % 360
  const g = ((357.528 + 0.9856003 * n) % 360) * RAD
  const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD
  const eps = (23.439 - 0.0000004 * n) * RAD
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const gmstH = (((18.697374558 + 24.06570982441908 * n) % 24) + 24) % 24
  let ha = gmstH * 15 + lng - ra / RAD
  ha = ((((ha + 180) % 360) + 360) % 360) - 180
  const h = ha * RAD
  const p = lat * RAD
  const el = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(h))
  const az = Math.atan2(-Math.sin(h), Math.tan(dec) * Math.cos(p) - Math.sin(p) * Math.cos(h))
  return { el: el / RAD, az: ((az / RAD) % 360 + 360) % 360 }
}

/** Auto's light: two painted lights and the mix between them, for the sun's height and half of the day */
export interface SunLight {
  from: TimeOfDay
  to: TimeOfDay
  /** 0 = all `from`, 1 = all `to` */
  t: number
  /** The sun as drawn: real azimuth, never under the horizon (we ride by day) */
  el: number
  az: number
  /** The nearest painted light, for the picker's "Auto (Golden hour)" */
  nearest: TimeOfDay
}

const band = (from: TimeOfDay, to: TimeOfDay, t: number): Pick<SunLight, 'from' | 'to' | 't' | 'nearest'> => {
  const k = Math.max(0, Math.min(1, t))
  return { from, to, t: k, nearest: k < 0.5 ? from : to }
}

/**
 * The sun's height to a light. Mornings climb dawn (sun ≤ 3°), morning (~20°), midday (≥ 40°);
 * afternoons go down midday, golden hour (~17°), dusk (≤ 3°). At night the nearer twilight shows
 */
export function sunLight(sun: SunPosition): SunLight {
  const morning = sun.az < 180
  const e = sun.el
  let b: Pick<SunLight, 'from' | 'to' | 't' | 'nearest'>
  if (morning) {
    if (e <= 3) b = band('dawn', 'dawn', 0)
    else if (e < 20) b = band('dawn', 'morning', (e - 3) / 17)
    else if (e < 40) b = band('morning', 'midday', (e - 20) / 20)
    else b = band('midday', 'midday', 0)
  } else {
    if (e >= 40) b = band('midday', 'midday', 0)
    else if (e > 17) b = band('midday', 'golden', (40 - e) / 23)
    else if (e > 3) b = band('golden', 'dusk', (17 - e) / 14)
    else b = band('dusk', 'dusk', 0)
  }
  return { ...b, el: Math.max(2, e), az: sun.az }
}

/** Compass azimuth to the 3D world's angle (x east, z south: lib/world3d/projection.ts) */
export function worldAzimuth(compassDeg: number): number {
  return 180 - compassDeg
}

// ---------- World v2 night (S5): the blue hour and the night, v2 only; `sunLight` above is v1's and stays as it is ----------

/** v2's lights: the five of v1 and the night */
export type TimeOfDayV2 = TimeOfDay | 'night'
export type TimePickV2 = TimePick | 'night'
export const TIME_PICKS_V2: TimePickV2[] = [...TIME_PICKS, 'night']

/** v2's Auto light: the two painted lights may include the night */
export interface SunLightV2 extends Omit<SunLight, 'from' | 'to' | 'nearest'> {
  from: TimeOfDayV2
  to: TimeOfDayV2
  nearest: TimeOfDayV2
  /** S5b: 0..1, the real moon above the horizon (its disc shows, the key light follows it); absent = 1 (a picked Night) */
  moonUp?: number
}

/** The key light's height at night: the moon, a cool light from over the shoulder (never the sun under the horizon) */
export const MOON_EL = 35
/** Evenings: dusk (sun at 3 degrees) to night (nautical twilight, -9) is the blue hour; mornings mirror it. S5c: the end moved from -6 to -9 so the dark has room to come on in even steps */
export const NIGHT_FROM_EL = 3
export const NIGHT_TO_EL = -9

/**
 * S5c: how far the blue hour has gone as a night share. `x` is the way down the blue hour (0 at dusk, 1 at the picked Night); the share
 * climbs faster at first and slower at the end, because the picture's luma falls faster per share near the dark (S5b's linear share
 * dropped 17, 25 and 45 % between the strip's frames; these knots make them about even). A monotone cubic through the knots:
 * scalar math, no allocation, 0 at 0 and 1 at 1 exactly
 */
const HOUR_X = [0, 0.25, 0.5, 0.75, 1]
const HOUR_S = [0, 0.466, 0.717, 0.876, 1]
const HOUR_M = (() => {
  const d = HOUR_S.slice(1).map((s, i) => (s - HOUR_S[i]) / (HOUR_X[i + 1] - HOUR_X[i]))
  const m = HOUR_S.map((_, i) => (i === 0 ? d[0] : i === HOUR_S.length - 1 ? d[d.length - 1] : (d[i - 1] + d[i]) / 2))
  for (let i = 0; i < d.length; i++) {
    const a = m[i] / d[i]
    const b = m[i + 1] / d[i]
    const r = Math.hypot(a, b)
    if (r > 3) {
      m[i] = (3 * a * d[i]) / r
      m[i + 1] = (3 * b * d[i]) / r
    }
  }
  return m
})()
export function blueHourShare(x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const i = Math.min(3, Math.floor(x * 4))
  const h = HOUR_X[i + 1] - HOUR_X[i]
  const u = (x - HOUR_X[i]) / h
  const u2 = u * u
  const u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * HOUR_S[i] + (u3 - 2 * u2 + u) * h * HOUR_M[i] + (-2 * u3 + 3 * u2) * HOUR_S[i + 1] + (u3 - u2) * h * HOUR_M[i + 1]
}

const bandV2 = (from: TimeOfDayV2, to: TimeOfDayV2, t: number): Pick<SunLightV2, 'from' | 'to' | 't' | 'nearest'> => {
  const k = Math.max(0, Math.min(1, t))
  return { from, to, t: k, nearest: k < 0.5 ? from : to }
}

/** How much of an Auto light is night, 0..1 (the blue hour is the climb in between) */
export function nightShare(from: TimeOfDayV2, to: TimeOfDayV2, t: number): number {
  if (from === 'night' && to === 'night') return 1
  if (to === 'night') return t
  if (from === 'night') return 1 - t
  return 0
}

/**
 * The sun's height to a light, with the night. Same as `sunLight` down to 3 degrees; then evenings go dusk to night down to -6 degrees
 * (the blue hour), and mornings climb night to dawn from -6 to 3. `el` and `az` are the key light: the sun until the blue hour, the moon
 * (opposite the sun in azimuth, MOON_EL high) once it is night, and the move between them is smooth
 */
export function sunLightV2(sun: SunPosition): SunLightV2 {
  const morning = sun.az < 180
  const e = sun.el
  let b: Pick<SunLightV2, 'from' | 'to' | 't' | 'nearest'>
  if (e > NIGHT_FROM_EL) b = sunLight(sun)
  else if (morning) b = e <= NIGHT_TO_EL ? bandV2('night', 'night', 0) : bandV2('night', 'dawn', 1 - blueHourShare(1 - (e - NIGHT_TO_EL) / (NIGHT_FROM_EL - NIGHT_TO_EL)))
  else b = e <= NIGHT_TO_EL ? bandV2('night', 'night', 0) : bandV2('dusk', 'night', blueHourShare((NIGHT_FROM_EL - e) / (NIGHT_FROM_EL - NIGHT_TO_EL)))
  const k = nightShare(b.from, b.to, b.t)
  const w = k * k * (3 - 2 * k)
  const sunEl = Math.max(2, e)
  const el0 = sunEl + (MOON_EL - sunEl) * w
  const az0 = (sun.az + 180 * w) % 360
  const ctx = w > 0 ? SUN_CTX.get(sun) : undefined
  if (!ctx) return { ...b, el: el0, az: az0 }
  // S5b: the real moon. The key's target is the anti-sun at MOON_EL; with the moon above the horizon (eased in over its first 12 degrees of
  // rise) the target moves to the moon itself, never under 8 degrees so the shadows stay soft. Angles go the short way round, so a crescent
  // low in the west beside the sunset barely turns the light, and a full moon rising opposite the sun turns it as the anti-sun did
  const m = moonPosition(ctx.date, ctx.lat, ctx.lng)
  const up = Math.max(0, Math.min(1, m.el / 12))
  if (up <= 0) return { ...b, el: el0, az: az0, moonUp: 0 }
  const turn = (from: number, to: number, t: number): number => {
    const d = (((to - from) % 360) + 360) % 360
    return from + (d > 180 ? d - 360 : d) * t
  }
  const tEl = MOON_EL + (Math.max(8, m.el) - MOON_EL) * up
  const tAz = turn((sun.az + 180) % 360, m.az, up)
  return { ...b, el: sunEl + (tEl - sunEl) * w, az: ((turn(sun.az, tAz, w) % 360) + 360) % 360, moonUp: up }
}
