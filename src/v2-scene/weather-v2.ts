// World v2 S6: weather that paints. The sky already changes with the weather (sky-rig.ts: light, fog, clouds, snowfall); the ground did
// not answer. Six pieces, all shader and uniform work (0 draw calls, 0 triangles, 0 textures), all behind ?w3dweather2=off:
//   1. cloud shade on the far slopes: the near cells' shade, softened with the far haze step and laid on with the distance outside the
//      near cells' rectangle (so it is the cells' own shade at the R0 edge, and a soft wide wash 5 km out)
//   2. rain as painted diagonal strokes in the post pass (post.ts takes the variant; rainFrag below)
//   3. a wet road (asphalt darker, a stretched sheen of the sky, the lane marks softer but never fainter than the sheen)
//   4. the overcast palette per biome, through AirState (biome-air.ts), strong where the biome keeps its colour, gentle where it is grey
//   5. snow caps on the up-facing facets of tree crowns and kit shrubs when the ground carries snow or the sky snows
//   6. the switch and sky.info().weather2 (farShadow, rain, wet, overcast, snowCaps: 0..1)
// ?w3dweather2=off (with the dev hooks, as ?w3dair=off) keeps today's v2 frame; v1 never loads this file's uniforms.
import * as THREE from 'three'
import { approach, WET_IN_S, WET_DRY_S, type SkyKind } from '../shared/world-weather'
import type { SnowCaps } from '../shared-scene/gouache'
import { engineDebug } from '../engine/debug'

/** ?w3dweather2=off with the dev hooks on */
export function weather2Off(): boolean {
  return engineDebug().weather2Off
}

/** Uniforms the v2 materials read: the road's wet (0..1) and the sky it mirrors, the snow caps (0..1, eased with the air) */
export const WEATHER2_UNIFORMS = {
  wxWet: { value: 0 },
  wxSky: { value: new THREE.Color('#b8c4d0') },
  wxCaps: { value: 0 },
}

/** Seconds: rain strokes ease in over 2 s, out over 4 s; the road wets in 20 s and dries over 3 min; overcast and snow caps ease with the air */
export const RAIN_IN_S = 2
export const RAIN_OUT_S = 4
export { approach, WET_IN_S, WET_DRY_S }

/** Where the sky stands on each axis (0..1): rain strokes, soaked road, overcast palette */
export interface WeatherTargets {
  rain: number
  wet: number
  overcast: number
}

/** The targets of a sky kind (null = the fair sky of an unpicked weather) */
export function weatherTargets(sky: SkyKind | null): WeatherTargets {
  switch (sky) {
    case 'rain': return { rain: 0.7, wet: 0.85, overcast: 1 }
    case 'storm': return { rain: 1, wet: 1, overcast: 1 }
    case 'overcast': return { rain: 0, wet: 0, overcast: 1 }
    case 'snow': return { rain: 0, wet: 0, overcast: 0.6 }
    case 'fog': return { rain: 0, wet: 0, overcast: 0.6 }
    case 'partly': return { rain: 0, wet: 0, overcast: 0.15 }
    default: return { rain: 0, wet: 0, overcast: 0 }
  }
}

/** Snow caps when the month carries snow cover on the ground (>= 0.5) or the sky snows; 0 or 1 (the air state eases it) */
export function snowCapsTarget(sky: SkyKind | null, snowCover: number): number {
  return sky === 'snow' || snowCover >= 0.5 ? 1 : 0
}

/** How much of the biome's overcast pull applies: strong where the biome keeps its colour (med-coast, garrigue, Canary), gentle where it is grey already */
export function overcastWeight(satKeep: number): number {
  return Math.min(1, Math.max(0, satKeep / 0.8))
}



/** The caps argument of snowy(): undefined with ?w3dweather2=off (today's shader), else the eased caps uniform */
export function snowCaps(mode: 'crown' | 'only' = 'crown'): SnowCaps | undefined {
  return weather2Off() ? undefined : { mode, k: WEATHER2_UNIFORMS.wxCaps }
}

export interface Weather2Info {
  farShadow: number
  rain: number
  wet: number
  overcast: number
  snowCaps: number
}

/** What sky.info().weather2 reports (create-world-v2 writes it each frame; all zeros with ?w3dweather2=off) */
export const WEATHER2_INFO: Weather2Info = { farShadow: 0, rain: 0, wet: 0, overcast: 0, snowCaps: 0 }

/** The eased state of the rain strokes and the wet road (the overcast and the caps live in the air state) */
export class Weather2 {
  rain = 0
  wet = 0
  private to: WeatherTargets = weatherTargets(null)

  set(sky: SkyKind | null, wet = false): void {
    this.to = weatherTargets(sky)
    if (wet) this.to.wet = Math.max(.85, this.to.wet)
  }

  /** `snap`: a review or a first frame takes the target at once */
  step(dt: number, snap = false): void {
    if (snap) {
      this.rain = this.to.rain
      this.wet = this.to.wet
      WEATHER2_UNIFORMS.wxWet.value = this.wet
      return
    }
    this.rain = approach(this.rain, this.to.rain, dt, RAIN_IN_S, RAIN_OUT_S)
    // Wet follows the rain up, and when the rain stops it stays wet and dries slowly (never snaps dry)
    this.wet = approach(this.wet, this.to.wet, dt, WET_IN_S, WET_DRY_S)
    WEATHER2_UNIFORMS.wxWet.value = this.wet
  }
}

// ---------- rain strokes (post pass) ----------

/**
 * The rain: two layers of 1.5 px strokes, 20-60 px long, leaning with the wind (15 degrees at rest), falling at two speeds. A stroke is
 * laid on the colour as a pull toward the haze tone by at most 25 % and only where the colour is darker than the haze (never brighter
 * than the haze). Cell columns are fixed in tilted screen space, so a stroke is one column of one cell: no texture, no noise table.
 * `rainAmt` 0..1 (eased in JS), `rainT` the fall clock in seconds (wraps at 1000: speeds are integers and the row 100 px, so the wrap is seamless)
 */
export const RAIN_UNIFORM_DECL = 'uniform float rainAmt; uniform float rainT; uniform vec2 rainDir;\n'
export const RAIN_GLSL = `
float rainLayer(vec2 p, float cw, float speed, float dens, float seed) {
  vec2 q = vec2(dot(p, vec2(rainDir.x, -rainDir.y)), dot(p, rainDir.yx));
  float col = floor(q.x / cw);
  float v = q.y + rainT * speed + fract(col * 0.7548776 + seed) * 100.0;
  float row = floor(v / 100.0);
  float h0 = hash(vec2(col + seed, row));
  if (h0 > dens) return 0.0;
  float h1 = fract(h0 * 97.31);
  float t = (v - row * 100.0 - 30.0 * h1) / (20.0 + 40.0 * h1);
  float along = clamp(min(t * 6.0, (1.0 - t) * 3.0), 0.0, 1.0);
  float across = clamp(1.6 - abs(q.x - (col + 0.3 + 0.4 * h1) * cw) * 1.4, 0.0, 1.0);
  return along * across;
}
`
/** Laid after the god rays, before the bloom: strokes pull the colour toward the haze, never past it */
export const RAIN_APPLY = `
  if (rainAmt > 0.001) {
    vec2 rp = gl_FragCoord.xy;
    float rs = max(rainLayer(rp, 7.0, 900.0, 0.16 + 0.16 * rainAmt, 3.0) * 0.8, rainLayer(rp * 0.72, 11.0, 600.0, 0.13 + 0.14 * rainAmt, 9.0) * 0.55);
    float ra = min(0.25, 0.25 * rs * rainAmt);
    col += max(hazeColor * 1.04 - col, 0.0) * ra;
  }
`

/** The COMBINE_FRAG with the rain laid in (the source of the plain pass is unchanged: v1 and ?w3dweather2=off take it as it is) */
export function withRainFrag(frag: string): string {
  const anchor = '  vec3 bl = sane(texture2D(tBloom, vUv).rgb, vec3(0.0), 64.0);'
  const hashFn = 'float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }'
  if (!frag.includes(anchor) || !frag.includes(hashFn) || !frag.includes('varying vec2 vUv;')) return frag
  return frag.replace('varying vec2 vUv;', 'varying vec2 vUv;\n' + RAIN_UNIFORM_DECL).replace(hashFn, hashFn + RAIN_GLSL).replace(anchor, RAIN_APPLY + anchor)
}

/** Rain uniforms for the pipeline (shared object: the world writes it each frame) */
export const RAIN_UNIFORMS = {
  rainAmt: { value: 0 },
  rainT: { value: 0 },
  rainDir: { value: new THREE.Vector2(Math.cos(Math.PI / 12), Math.sin(Math.PI / 12)) },
}

// ---------- far slopes ----------

/**
 * Far cloud shade (item 1): a wrapper over withCloudShadow's block, applied to the far materials. The shade is the cells' own at the near
 * rectangle's edge and fades into a soft wide wash with the distance outside it, scaled by the far haze step (a shade 5 km out reads as
 * a darker tone of the slope, not as a hard disc), and its drift noise widens with the same weight so it never shimmers
 */
export function withFarShade<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (!sh.fragmentShader.includes('csK * csS')) return
    sh.fragmentShader = sh.fragmentShader
      .replace('if (csK > 0.0) {', `if (csK > 0.0) {
  float wxOut = max(max(uHole.x - vFarXZ.x, vFarXZ.x - uHole.z), max(uHole.y - vFarXZ.y, vFarXZ.y - uHole.w));
  float wxW = smoothstep(${FAR_SHADE_FROM_M.toFixed(1)}, ${FAR_SHADE_TO_M.toFixed(1)}, wxOut);
  float wxFarK = 1.0 - ${FAR_SHADE_WASH.toFixed(2)} * wxW * smoothstep(farHazeS.x * 0.6, farHazeS.z, vFD);`)
      .replace('vec2 cp = (vCsW + csDrift) / 340.0;', 'vec2 cp = (vCsW + csDrift) / (340.0 * (1.0 + 2.5 * wxW));')
      .split('csK * csS').join('csK * csS * wxFarK')
  }
  m.customProgramCacheKey = () => prevKey + '|wxfar'
  return m
}

/** The shade's blend with the distance outside the near cells' rectangle (the haze curve's own range), and how much of it the far haze takes away */
export const FAR_SHADE_FROM_M = 150
export const FAR_SHADE_TO_M = 3500
export const FAR_SHADE_WASH = 0.5

/** JS mirror of the shade's far strength (0..1 of the cells' own): 1 at the near rectangle's edge, 1 - FAR_SHADE_WASH far out in the haze */
export function farShadeK(outsideM: number, depthM: number, stepX: number, stepZ: number): number {
  const sstep = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  return 1 - FAR_SHADE_WASH * sstep(FAR_SHADE_FROM_M, FAR_SHADE_TO_M, outsideM) * sstep(stepX * 0.6, stepZ, depthM)
}
