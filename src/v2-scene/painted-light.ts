// World v2 S1 painted light: the hour is visible on the ground, in the shadows, on the crowns and on the clouds, not only in the sky.
//
// The sun colour, the hemisphere and the post grade already follow the light part (gouache.ts PRESETS). What was missing is how a
// SURFACE answers them: a shadowed fragment only lost its sun term (it went grey, whatever the hour), no edge caught the low sun, and
// the cloud was one cream tone. This file is the pure half (values per light part, a JS mirror of the shader for the tests) and the shared
// uniforms; the GLSL lives next to the wrap ramp (gouache-air.ts: gradeDirectGlsl, gradeRimGlsl, softCloudy) and in tree-light.ts.
//
//   shadow   a shadowed (map) or ramp-dark fragment keeps its luma but takes the part's shadow colour mixed with the PF1 biome shadow
//            (airShadow), plus a small cool fill, so a shadow is violet at golden, blue at midday, lifted cool at dawn, deep blue at dusk
//   key      lit faces take the part's key tint on top of the sun colour (warm at golden, pink at dawn, near neutral at midday, cool pink at dusk)
//   rim      a value step on the crown / roof / wall edge that faces a low sun, colour = the part's rim, strength = rimAmt x low-sun share (0 at midday)
//   clouds   a lit top from the sun colour and a belly from the part's mid / shadow stops (warm at golden, violet at dusk, pale grey at midday)
//
// Everything is derived from the final Light (the one the biome air has modified and the light fade has eased), so it eases with
// AIR_EASE_S and the picker's fade for free. ?w3dgrade=off (w3ddev, or a dev build) builds every material with today's shader.
import * as THREE from 'three'
import { lightFor, mixLight, type Light, type LightPreset, type LightSpec, type Season } from '../shared-scene/gouache'
import { worldAzimuth } from '../shared/sun'
import { withNight } from './night-grade'
import { engineDebug } from '../engine/debug'

/** ?w3dgrade=off with the dev hooks on: today's shaders (the define is read where a material is built) */
export function gradeOff(): boolean {
  return engineDebug().gradeOff
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const sstep = (a: number, b: number, x: number): number => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}
export const lumaOf = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

/** How much of the "low sun" character the sun elevation (degrees) has: 1 below 20 degrees (dawn, golden, dusk), 0 above 40 (midday) */
export const lowSunShare = (elDeg: number): number => 1 - sstep(20, 40, elDeg)

/** The values of one light, the same numbers the shaders read */
export interface GradeValues {
  /** Shadow tone: a luma-1 tint (the part's shadow colour mixed with the biome's) */
  shadow: THREE.Color
  /** Key tint on the lit faces (luma about 1, mixed toward white by the amount) */
  key: THREE.Color
  /** Cool fill in a shadow, as a share of the sun's luma */
  fill: number
  rim: THREE.Color
  rimAmt: number
  /** Cloud top multiplier (max channel 1) and the belly colour */
  cloudTop: THREE.Color
  cloudBelly: THREE.Color
  /** The low-sun share the numbers came from */
  low: number
}

export const FILL = 0.11
/** How far the shadow colour replaces the sun's colour in a shadowed fragment */
export const SHADOW_MIX = 0.85
/** The sun's shadow-map strength (sky-rig applyLight: 0.55..0.68) becomes 1 in the shader through this scale */
export const SHADOW_SCALE = 1.7

/** Pulls `c` toward the hue of `target` by k keeping c's luma */
function tintTo(c: THREE.Color, target: THREE.Color, k: number): void {
  if (k <= 0) return
  const lt = lumaOf(target)
  const f = lt > 1e-4 ? lumaOf(c) / lt : 1
  c.lerp(new THREE.Color(target.r * f, target.g * f, target.b * f), k)
}

/** Scales the chroma around white (luma kept for a luma-1 tint) until no channel is above `top` */
function capChroma(c: THREE.Color, top: number): void {
  const m = Math.max(c.r, c.g, c.b)
  if (m <= top) return
  const s = (top - 1) / (m - 1)
  c.setRGB(1 + (c.r - 1) * s, 1 + (c.g - 1) * s, 1 + (c.b - 1) * s)
}

const norm = (c: THREE.Color, by: number): THREE.Color => (by > 1e-4 ? new THREE.Color(c.r / by, c.g / by, c.b / by) : new THREE.Color(1, 1, 1))
const maxC = (c: THREE.Color) => Math.max(c.r, c.g, c.b, 1e-4)

/**
 * The grade of a light: `airShadow` and `airAmt` are the biome's eased shadow colour and amount (BIOME_AIR_UNIFORMS); `night` (S5b, 0..1,
 * NIGHT_UNIFORMS.night) eases it to the night's cool clouds, shadow and key (night-grade.ts). 0 gives the day grade, value for value.
 */
export function gradeFor(l: Light, airShadow: THREE.Color, airAmt: number, night = 0): GradeValues {
  return withNight(l, dayGradeFor(l, airShadow, airAmt), night)
}

function dayGradeFor(l: Light, airShadow: THREE.Color, airAmt: number): GradeValues {
  const low = lowSunShare(l.el)
  // Shadow: the part's colour (the biome has already pulled it by SHADOW_K) leaning a further 30 % to the biome's shadow tone
  const sh = l.grade.shadow.clone()
  tintTo(sh, airShadow, 0.3 * clamp01(airAmt))
  const shadow = norm(sh, lumaOf(sh))
  capChroma(shadow, 1.7)
  // Key: the sun's colour as a tint, stronger the lower the sun (the sun colour itself is already in the light)
  const keyN = norm(l.sun, lumaOf(l.sun))
  const keyAmt = 0.15 + 0.3 * low
  const key = new THREE.Color(1, 1, 1).lerp(keyN, keyAmt)
  capChroma(key, 1.8)
  // Clouds: top from the sun, belly from the mid stop (warm), leaning to the shadow colour as the sun drops under 10 degrees (violet)
  const sunN = norm(l.sun, maxC(l.sun))
  const cloudTop = new THREE.Color(1, 1, 1).lerp(sunN, 0.3 + 0.45 * low)
  const midN = norm(l.mid, maxC(l.mid))
  const paleBelly = new THREE.Color(0.8, 0.86, 0.95)
  const hue = paleBelly.clone().lerp(midN, low)
  const violet = 1 - sstep(4, 10, l.el)
  hue.lerp(norm(l.grade.shadow, maxC(l.grade.shadow)), 0.8 * violet)
  const bellyL = 0.94 - 0.12 * low - 0.06 * violet
  const cloudBelly = new THREE.Color(hue.r * bellyL, hue.g * bellyL, hue.b * bellyL)
  return { shadow, key, fill: FILL, rim: l.rim.clone(), rimAmt: l.rimAmt * low * 0.7, cloudTop, cloudBelly, low }
}

/** Shared uniforms of every graded material (vec3 colours are THREE.Color: three uploads them as vec3) */
export const GRADE_UNIFORMS = {
  gdShadow: { value: new THREE.Color(0.9, 1, 1.25) },
  gdKey: { value: new THREE.Color(1, 1, 1) },
  gdFill: { value: FILL },
  gdRim: { value: new THREE.Color(1, 0.8, 0.5) },
  gdRimAmt: { value: 0 },
  gdCloudTop: { value: new THREE.Color(1, 1, 1) },
  gdCloudBelly: { value: new THREE.Color(0.8, 0.86, 0.95) },
}

/** What the harness and the tests read (sky.info().grade) */
export const GRADE_STATE: { part: string; key: THREE.Color; shadow: THREE.Color; rim: THREE.Color; rimAmt: number; cloudTop: THREE.Color; cloudBelly: THREE.Color } = {
  part: '',
  key: new THREE.Color(),
  shadow: new THREE.Color(),
  rim: new THREE.Color(),
  rimAmt: 0,
  cloudTop: new THREE.Color(),
  cloudBelly: new THREE.Color(),
}

/** Publishes a light's grade into the shared uniforms (called with the biome-modified light every time the light or the air moves) */
export function publishGrade(l: Light, airShadow: THREE.Color, airAmt: number, night = 0, epic = false): GradeValues {
  const g = gradeFor(l, airShadow, airAmt, night)
  if (epic) {
    // Keep the low-sun palette and night transition. In daylight the sky
    // fill already cools the scene, so give the shadows more neutral bounce.
    const daylight = (1 - night) * sstep(3, 25, l.el)
    g.shadow.lerp(new THREE.Color(1, 1, 1), .62 * daylight)
    g.key.lerp(new THREE.Color(1.09, 1, .84), .56 * daylight)
  }
  const u = GRADE_UNIFORMS
  u.gdShadow.value.copy(g.shadow)
  u.gdKey.value.copy(g.key)
  u.gdFill.value = g.fill
  u.gdRim.value.copy(g.rim)
  u.gdRimAmt.value = g.rimAmt
  u.gdCloudTop.value.copy(g.cloudTop)
  u.gdCloudBelly.value.copy(g.cloudBelly)
  GRADE_STATE.key.copy(g.key)
  GRADE_STATE.shadow.copy(g.shadow)
  GRADE_STATE.rim.copy(g.rim)
  GRADE_STATE.rimAmt = g.rimAmt
  GRADE_STATE.cloudTop.copy(g.cloudTop)
  GRADE_STATE.cloudBelly.copy(g.cloudBelly)
  return g
}

/**
 * JS mirror of the grade on a flat ground fragment (normal up) of albedo `d`: the lit tone and the map-shadowed tone, linear, before
 * the post pass. The hemisphere term is the light's own (sky at the zenith), the sun term is NL = sin(el); in the shadow the sun term
 * is cut by the sun's shadow intensity and then handed to the shadow colour (SHADOW_MIX) plus the cool fill
 */
export function groundTones(l: Light, g: GradeValues, d: THREE.Color, shadowIntensity = 0.62): { lit: THREE.Color; shadow: THREE.Color } {
  const nl = Math.sin((l.el * Math.PI) / 180)
  const hemi = l.hemiSky.clone().multiplyScalar(l.hemiI)
  const sun = l.sun.clone().multiplyScalar(l.sunI * nl)
  const litSun = sun.clone().multiply(g.key)
  const dimmed = sun.clone().multiplyScalar(1 - shadowIntensity)
  const shDirect = g.shadow.clone().multiplyScalar(lumaOf(dimmed))
  const shSun = dimmed.clone().lerp(shDirect, SHADOW_MIX)
  const fill = g.shadow.clone().multiplyScalar(l.sunI * lumaOf(l.sun) * g.fill)
  const lit = d.clone().multiply(hemi.clone().add(litSun))
  const shadow = d.clone().multiply(hemi.clone().add(shSun).add(fill))
  return { lit, shadow }
}

/** Warmth of a colour: (b - r) / luma, higher = cooler. The shadow must be cooler than the lit tone of the same albedo */
export function coolness(c: THREE.Color): number {
  return (c.b - c.r) / Math.max(1e-4, lumaOf(c))
}

// ---------- v2-only preset tune ----------

/**
 * S1: the golden and dusk values the grade was tuned with. They live HERE, not in gouache.ts PRESETS, because v1 reads lightFor() too and
 * must stay pixel-identical. `from` is the ship-next value (the tune is a delta on it, so the season ops stay exact). Off with ?w3dgrade=off.
 */
export const V2_PRESET_TUNE: Partial<Record<LightPreset, { sun?: string; sunI?: number; hemiI?: number; shadow?: string; exposure?: number }>> = {
  golden: { shadow: '#6c68a8' },
  dusk: { sun: '#f79c84', sunI: 0.78, hemiI: 0.7, shadow: '#544f96', exposure: 1.15 },
}
/** The ship-next sun of the tuned parts (the season lerp is affine, so a changed sun moves by (1 - k) of the delta) */
const SHIP_SUN: Partial<Record<LightPreset, string>> = { dusk: '#ff9450' }

/** lightFor with the v2 tune (identical to lightFor when the grade is off or the part is not tuned) */
export function v2LightFor(preset: LightPreset, season: Season = 'summer'): Light {
  const L = lightFor(preset, season)
  const t = V2_PRESET_TUNE[preset]
  if (!t || gradeOff()) return L
  if (t.sunI !== undefined) L.sunI = t.sunI
  if (t.hemiI !== undefined) L.hemiI = t.hemiI
  if (t.exposure !== undefined) L.grade.exposure = t.exposure
  if (t.shadow) L.grade.shadow.set(t.shadow)
  if (t.sun) {
    const from = new THREE.Color(SHIP_SUN[preset])
    const to = new THREE.Color(t.sun)
    const dSun = season === 'winter' ? 0.55 : season === 'autumn' ? 0.85 : 1
    const dHi = season === 'winter' ? 0.5 : season === 'autumn' ? 0.8 : 1
    // (Color.sub clamps at 0: the delta is done per channel)
    const move = (c: THREE.Color, k: number) => c.setRGB(c.r + (to.r - from.r) * k, c.g + (to.g - from.g) * k, c.b + (to.b - from.b) * k)
    move(L.sun, dSun)
    move(L.grade.highlight, dHi)
  }
  return L
}

/** lightForSpec with the v2 tune (the same body as gouache.ts lightForSpec) */
export function v2LightForSpec(spec: LightSpec, season: Season = 'summer'): Light {
  if (typeof spec === 'string') return v2LightFor(spec, season)
  const L = mixLight(v2LightFor(spec.from, season), v2LightFor(spec.to, season), spec.t)
  L.el = spec.el
  L.az = worldAzimuth(spec.az)
  return L
}
