// World v2 S8: mountains you can read, the far half. Faint painted contour strokes and coarse rock beds on the far rings.
//
// Far slopes (R2 ground, the R3 ring) used to be one flat colour per facet: a 3 km ridge read as a smooth lump. Two things go on
// them in the far fragment, both from the world height of the point (an un-curved varying, so the strokes do not swim with the
// Earth's curve about the camera):
//   - a contour stroke every CONTOUR_STEP_M of height, only on 15-40 degree slopes (the facet's own slope), broken into dashes by a
//     hash of the world position and the level, one value step darker (CONTOUR_DARK). It is painted into the colour before the fog,
//     so the far-haze steps (far-haze.ts) fade it with distance for free; it also fades in from FADE_IN_M and out when the lines
//     get closer than a few pixels (fwidth), so nothing moires.
//   - the two soft rock beds of rock-strata.ts withStrataLite, on the steep faces, at a coarser rhythm (STRATA_PERIOD_M) and band
//     limited the same way.
// 0 draw calls, 0 triangles, 0 textures; one hash, a fract and a few smoothsteps in the far fragment. ?w3dmount=off adds nothing.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'

/** ?w3dmount=off with the dev hooks (w3ddev, or a dev build): today's mountains, far and near */
export function mountOff(): boolean {
  return engineDebug().mountOff
}

/** A stroke every this many metres of world height */
export const CONTOUR_STEP_M = 50
/** Slope band (degrees) the strokes live on: full between the inner pair, gone outside the outer */
export const CONTOUR_SLOPE_DEG: readonly [number, number, number, number] = [11, 17, 36, 42]
/** One value step darker at full strength (multiplier of the colour) */
export const CONTOUR_DARK = 0.84
/** The share of the stroke that is laid over the fogged colour (the far haze cannot fade it: at 10 km the haze alone would wash a 14 % step to nothing) */
export const CONTOUR_POST = 0.1
/** Stroke width in screen pixels (anti-aliased) */
export const CONTOUR_PX = 1.5
/** Dash rhythm: the noise cell along the ground (m) and the share of the line that stays (the rest is gap) */
export const DASH_CELL_M = 120
export const DASH_KEEP: readonly [number, number] = [0.34, 0.48]
/** View distances (m) the strokes fade in over: closer than this the near cells' own detail speaks */
export const FADE_IN_M: readonly [number, number] = [900, 2400]
/** Lines closer than this many pixels fade out (1 / fwidth of the level) */
export const MOIRE_PX: readonly [number, number] = [2, 4.5]
/** The far rock beds: a bed every this many metres, tones and the steepness they live on (cos of the slope) */
export const STRATA_PERIOD_M = 28
export const STRATA_TONE: readonly [number, number] = [0.9, 1.06]
export const STRATA_STEEP_COS: readonly [number, number] = [0.55, 0.75]

const f = (n: number) => n.toFixed(4)
const cosDeg = (d: number) => Math.cos((d * Math.PI) / 180)

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** The slope weight of the strokes from the facet normal's y (JS mirror of the shader) */
export function contourSlopeWeight(ny: number): number {
  const c = CONTOUR_SLOPE_DEG
  const lo = 1 - sstep(cosDeg(c[1]), cosDeg(c[0]), ny)
  const hi = sstep(cosDeg(c[3]), cosDeg(c[2]), ny)
  return lo * hi
}

/** Distance (in levels) from a height to the nearest stroke: 0 on a line, 0.5 half way between two */
export function contourDist(h: number): number {
  const u = h / CONTOUR_STEP_M
  return Math.abs(u - Math.round(u))
}

/** The GLSL of both effects, run right after color_fragment on a far material; `vMtW` is the point's un-curved world position */
export const MOUNT_FAR_GLSL = `{
  vec3 mtG = cross(dFdx(vMtW), dFdy(vMtW));
  float mtNy = abs(mtG.y) / max(length(mtG), 1e-6);
  float mtDist = length(vViewPosition);
  // strokes: slope band, distance fade, broken by a hash along the line
  float mtU = vMtW.y / ${f(CONTOUR_STEP_M)};
  float mtFw = max(fwidth(mtU), 1e-5);
  float mtD = abs(fract(mtU + 0.5) - 0.5);
  float mtLine = 1.0 - smoothstep(${f(0.5 * CONTOUR_PX)} * mtFw, ${f(1.5 * CONTOUR_PX)} * mtFw, mtD);
  float mtLvl = floor(mtU + 0.5);
  vec2 mtP = mod(vMtW.xz / ${f(DASH_CELL_M)} + mtLvl * vec2(7.31, 3.17), 4096.0);
  vec2 mtI = floor(mtP);
  vec2 mtF = mtP - mtI;
  mtF = mtF * mtF * (3.0 - 2.0 * mtF);
  // Four neighbouring values with a shared lattice dot, no trig per pixel.
  vec4 mtR = fract(dot(mtI, vec2(.1031, .11369)) + vec4(.0, .1031, .11369, .21679));
  mtR *= mtR * 31.32 + 17.73;
  mtR = fract(mtR * (mtR + 3.19));
  float mtDash = smoothstep(${f(DASH_KEEP[0])}, ${f(DASH_KEEP[1])}, mix(mix(mtR.x, mtR.y, mtF.x), mix(mtR.z, mtR.w, mtF.x), mtF.y));
  float mtSlope = (1.0 - smoothstep(${f(cosDeg(CONTOUR_SLOPE_DEG[1]))}, ${f(cosDeg(CONTOUR_SLOPE_DEG[0]))}, mtNy)) * smoothstep(${f(cosDeg(CONTOUR_SLOPE_DEG[3]))}, ${f(cosDeg(CONTOUR_SLOPE_DEG[2]))}, mtNy);
  float mtLuma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  float mtK = mtLine * mtDash * mtSlope * smoothstep(${f(FADE_IN_M[0])}, ${f(FADE_IN_M[1])}, mtDist)
    * (1.0 - smoothstep(1.0 / ${f(MOIRE_PX[1])}, 1.0 / ${f(MOIRE_PX[0])}, mtFw)) * (1.0 - 0.6 * smoothstep(0.6, 0.8, mtLuma));
  diffuseColor.rgb *= 1.0 - ${f(1 - CONTOUR_DARK)} * mtK;
  mtKPost = mtK;
  // rock beds on the steep faces, band limited (a bed thinner than ~3 px fades to nothing)
  float mtSteep = 1.0 - smoothstep(${f(STRATA_STEEP_COS[0])}, ${f(STRATA_STEEP_COS[1])}, mtNy);
  float mtSu = vMtW.y / ${f(STRATA_PERIOD_M)};
  float mtSfw = max(fwidth(mtSu), 1e-5);
  float mtBand = fract(mtSu + 0.15 * sin(vMtW.x * 0.012 + vMtW.z * 0.014));
  float mtTone = mix(${f(STRATA_TONE[0])}, ${f(STRATA_TONE[1])}, smoothstep(0.2, 0.28, mtBand) * (1.0 - smoothstep(0.62, 0.7, mtBand)));
  diffuseColor.rgb *= mix(1.0, mtTone, mtSteep * (1.0 - smoothstep(0.12, 0.3, mtSfw)));
}`

/**
 * The contours and the beds on a far material (R2 ground, R3 ring). Apply after patchFar and before the facets, so the cache key of
 * everything with ?w3dmount=off is the one it always was (the caller does not call this then).
 */
/** After the fog: the part of the stroke the haze does not take */
export const MOUNT_POST_GLSL = `gl_FragColor.rgb *= 1.0 - ${f(CONTOUR_POST)} * mtKPost;`

export function withMountFar<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'varying vec3 vMtW;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvMtW = (modelMatrix * vec4(position, 1.0)).xyz;')
    sh.fragmentShader = 'varying vec3 vMtW;\nfloat mtKPost = 0.0;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${MOUNT_FAR_GLSL}`).replace('#include <fog_fragment>', `#include <fog_fragment>\n${MOUNT_POST_GLSL}`)
  }
  m.customProgramCacheKey = () => `${prevKey}|mount`
  return m
}
