// World v2 PF3 Gouache air: the soft half of the light. The look is the style, the biome is the paint: this file changes how light and
// air are DRAWN (a wrap ramp instead of a hard Lambert edge, the distance fog in four painted steps, window glow at a low sun); the
// colours still come from the light part (lightFor) and the PF1 biome air uniforms (biome-air.ts), never from here.
//
//   wrapRamp(m)       terrain and tree crowns: the sun's Lambert term becomes lit / half / shadow, three soft steps with a wrap past the
//                     terminator. The half and shadow steps lean to the biome's shadow colour (airShadow), so biome air still tints it.
//                     Analytic (three smoothsteps, no texture fetch): a 64x1 ramp texture per part would cost a fetch per fragment for
//                     what 12 ALU do here, and the part's parameters ride in one vec3 uniform
//   patchAirFog()     the shared fog chunk's mix(colour, haze, f) with f snapped to 0.25 / 0.5 / 0.75 / 1 (smoothstep edges), the nearer
//                     steps a touch cooler; the last step is the plain haze colour, which the sky horizon takes as well
//   windowGlow(m)     the houses' glass takes a warm emissive tint when the sun is low, off at midday (the windowed twins only live
//                     within BLD_LOD_M = 130 m of the rider, so the near pass is the whole story)
//
// ?w3dair=off (w3ddev, or a dev build) returns today's light and fog: the switch is read where a material or the chunk is built.
import * as THREE from 'three'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { BIOME_AIR_UNIFORMS } from './biome-air'
import { CLEAR_AIR_SCATTER_GLSL, FAR_HAZE_GLSL, LONG_VIEW_GLSL, LONG_VIEW_SKY_GLSL } from './far-haze'
import { GRADE_UNIFORMS, gradeOff } from './painted-light'
import { nightOff } from './night-flag'
import { windowGlowAmount, windowGlowGlsl } from './window-glow'
import { FX } from '../shared-scene/gouache'
import { engineDebug } from '../engine/debug'

export { GLOW_LIT_SHARE, SPILL_GAIN, windowGlowAmount, windowGlowGlsl } from './window-glow'

/** ?w3dair=off with the dev hooks on: today's wrap-less light, continuous fog, no glow, faceted clouds (one URL param for a pair) */
export function airOff(): boolean {
  return engineDebug().airOff
}

const f = (n: number) => n.toFixed(4)
const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))

// ---------- the wrap ramp ----------

/** The ramp of one light part: wrap past the terminator, the sun's share on the shadow step, and on the half step (the lit step is 1) */
export interface RampParams {
  wrap: number
  shadow: number
  half: number
}

/**
 * The part's ramp from its sun elevation (degrees): a low sun wraps more and lifts its shadow a touch (a grazing light reads softer
 * and the long shadows keep their colour), a high sun is crisper. Same three levels for every part, so a biome or a part never
 * crushes or clips: shadow < half < 1 always
 */
export function rampFor(elDeg: number): RampParams {
  const low = 1 - clamp01(elDeg / 40)
  return { wrap: 0.18 + 0.12 * low, shadow: 0.1 + 0.04 * low, half: 0.56 }
}

/** The sun term r in 0..1 for dot(N, L) = d (JS mirror of the shader: the unit test reads the three steps from here) */
export function wrapStep(d: number, p: RampParams): number {
  const x = clamp01((d + p.wrap) / (1 + p.wrap))
  const stp = p.shadow + (p.half - p.shadow) * sstep(0.16, 0.34, x)
  const lit = sstep(0.52, 0.7, x)
  return stp + (1 - stp) * lit
}

/**
 * S5d: the albedo factor of the lit ground at night. A moonlit meadow is a dark blue-green, not a day-green under a blue light: the
 * hemisphere cannot dim the grass without dimming the (blue-grey) road with it, so the ground's own albedo goes down, green most. Day: the
 * night amount is 0 and the branch never runs (the colour is the day's, bit for bit)
 */
export const NIGHT_GROUND_TONE: readonly [number, number, number] = [0.8, 0.58, 0.8]
const NIGHT_GROUND_GLSL = 'if (airNightGround.w > 0.001) diffuseColor.rgb *= mix(vec3(1.0), airNightGround.rgb, airNightGround.w);'

/** Shared uniforms: x wrap, y shadow level, z half level */
export const AIR_UNIFORMS = {
  airRamp: { value: new THREE.Vector3(0.18, 0.1, 0.56) },
  /** 0..1: how much the windows glow now (windowGlowAmount of the part's sun elevation) */
  airGlow: { value: 0 },
  /** S5: 0..1 the night amount (the windows: fewer lit, warmer, brighter) */
  airNight: { value: 0 },
  /** S5d: the night's tone of the lit ground (terrain, crowns, kit): xyz the albedo factor at night, w the night amount (0 by day: the branch is skipped) */
  airNightGround: { value: new THREE.Vector4(NIGHT_GROUND_TONE[0], NIGHT_GROUND_TONE[1], NIGHT_GROUND_TONE[2], 0) },
}

export function setRamp(elDeg: number, night = 0): void {
  const p = rampFor(elDeg)
  AIR_UNIFORMS.airRamp.value.set(p.wrap, p.shadow, p.half)
  // S5: the key light at night is the moon (35 degrees high): the windows glow on the night amount, not on its height
  AIR_UNIFORMS.airGlow.value = Math.max(windowGlowAmount(elDeg), night)
  AIR_UNIFORMS.airNight.value = night
  AIR_UNIFORMS.airNightGround.value.w = night
}

const LUMA = 'vec3(0.2126, 0.7152, 0.0722)'

/** three's Lambert direct term with the ramp in place of saturate(dot(N, L)) */
export const RAMP_DIRECT_GLSL = `
uniform vec3 airRamp;
uniform vec3 airShadow;
uniform float airAmt;
void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  float awX = clamp((dot(geometryNormal, directLight.direction) + airRamp.x) / (1.0 + airRamp.x), 0.0, 1.0);
  float awLit = smoothstep(0.52, 0.7, awX);
  float awR = mix(mix(airRamp.y, airRamp.z, smoothstep(0.16, 0.34, awX)), 1.0, awLit);
  vec3 awCool = airShadow / max(dot(airShadow, ${LUMA}), 1e-3);
  vec3 awTint = mix(mix(vec3(1.0), awCool, 0.25 + 0.2 * airAmt), vec3(1.0), awLit);
  reflectedLight.directDiffuse += (awR * awTint * directLight.color) * BRDF_Lambert( material.diffuseColor );
}
`

/**
 * S1 painted light: the Lambert direct term with the part's colours in it. `ramp` = the PF3 three-step wrap (terrain, crowns, kit);
 * without it the plain saturate(N.L) of three (facades, roads, props: the shape of their light is not changed, only its colour).
 * What is shadowed (the shadow map cut the sun, or the ramp's dark steps) keeps its luma but takes the shadow tone gdShadow (the part's
 * shadow colour mixed with the biome's) and a small cool fill; what is lit takes the key tint gdKey on top of the sun's colour.
 * The unshadowed sun is directionalLights[0].color, so the shadow share is what the map took off it
 */
export function gradeDirectGlsl(ramp: boolean): string {
  const styled = !engineDebug().weather2Off && !nightOff()
  const declarations = styled ? `
#ifndef RP_USTYLE
#define RP_USTYLE
uniform float uStyleMode;
#endif
` : '\n'
  const tints = styled ? `  vec3 gdUseKey = uStyleMode > 1.5 && uStyleMode < 2.5 ? mix(gdKey, vec3(1.08, 1.01, 0.88), 0.65) : gdKey;
  vec3 gdUseSh = uStyleMode > 1.5 && uStyleMode < 2.5 ? mix(gdShadow, vec3(0.86, 0.75, 0.68), 0.68) : gdShadow;
` : ''
  const key = styled ? 'gdUseKey' : 'gdKey'
  const shade = styled ? 'gdUseSh' : 'gdShadow'
  return `${declarations}${ramp ? 'uniform vec3 airRamp;\n' : ''}uniform vec3 gdShadow;
uniform vec3 gdKey;
uniform float gdFill;
void RE_Direct_Lambert( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  float gdD = dot(geometryNormal, directLight.direction);
${ramp ? `  float awX = clamp((gdD + airRamp.x) / (1.0 + airRamp.x), 0.0, 1.0);
  float awLit = smoothstep(0.52, 0.7, awX);
  float awR = mix(mix(airRamp.y, airRamp.z, smoothstep(0.16, 0.34, awX)), 1.0, awLit);` : `  float awLit = smoothstep(0.0, 0.3, gdD);
  float awR = clamp(gdD, 0.0, 1.0);`}
  vec3 gdDir = awR * directLight.color;
  float gdSunL = 0.0;
  float gdSh = 0.0;
#if NUM_DIR_LIGHTS > 0
  gdSunL = dot(directionalLights[0].color, ${LUMA});
  gdSh = clamp((1.0 - dot(directLight.color, ${LUMA}) / max(gdSunL, 1e-4)) * 1.7, 0.0, 1.0);
#endif
  float gdW = ${ramp ? 'smoothstep(airRamp.y, airRamp.z, awR)' : 'awLit'};
  float gdT = max(1.0 - gdW, gdSh);
${tints}  vec3 gdLit = gdDir * mix(vec3(1.0), ${key}, gdW * (1.0 - gdSh));
  vec3 gdDark = ${shade} * dot(gdDir, ${LUMA});
  vec3 gdOut = mix(gdLit, gdDark, gdT * 0.85) + ${shade} * (gdSunL * gdFill * gdT);
  reflectedLight.directDiffuse += gdOut * BRDF_Lambert( material.diffuseColor );
}
`
}

/** The chunk of three's Lambert pars with the direct function swapped for `direct` (null when this three has another layout) */
function lambertChunkWith(direct: string): string | null {
  const chunk = THREE.ShaderChunk.lights_lambert_pars_fragment
  const a = chunk.indexOf('void RE_Direct_Lambert')
  const b = chunk.indexOf('void RE_IndirectDiffuse_Lambert')
  if (a < 0 || b < 0) return null
  return chunk.slice(0, a) + direct + chunk.slice(b)
}

/** Terrain and crowns (`nightTone` false for the crowns: S5e): the Lambert sun term as the three-step wrap ramp (the light's colour and the shadow map still multiply in) */
export function wrapRamp<M extends THREE.Material>(m: M, nightTone = true): M {
  if (airOff()) return m
  const graded = !gradeOff()
  // S5e: the crowns pass nightTone = false: the meadow's blue-green albedo factor took the crown's green down to near black (the crown is
  // lit by the hemisphere lift and the moon's ramp alone, as in S5c)
  const groundTone = graded && !nightOff() && nightTone
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  if (graded) m.userData.gradeLit = true
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.airRamp = AIR_UNIFORMS.airRamp
    if (groundTone) {
      sh.uniforms.airNightGround = AIR_UNIFORMS.airNightGround
      sh.fragmentShader = 'uniform vec4 airNightGround;\n' + sh.fragmentShader.replace('#include <lights_lambert_fragment>', NIGHT_GROUND_GLSL + '\n#include <lights_lambert_fragment>')
    }
    sh.uniforms.airShadow = BIOME_AIR_UNIFORMS.airShadow
    sh.uniforms.airAmt = BIOME_AIR_UNIFORMS.airAmt
    if (graded) {
      sh.uniforms.uStyleMode = FX.styleMode
      sh.uniforms.gdShadow = GRADE_UNIFORMS.gdShadow
      sh.uniforms.gdKey = GRADE_UNIFORMS.gdKey
      sh.uniforms.gdFill = GRADE_UNIFORMS.gdFill
    }
    // Keep three's own chunk (struct, the indirect term, the macros) and swap the direct function only
    const swapped = lambertChunkWith(graded ? gradeDirectGlsl(true) : RAMP_DIRECT_GLSL)
    if (swapped === null) return
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_lambert_pars_fragment>', swapped)
  }
  m.customProgramCacheKey = () => prevKey + (graded ? '|wrap-gd' : '|wrap') + (groundTone ? '|ng' : '')
  return m
}

/**
 * S1: the part's shadow colour and key tint on a lit material that has no wrap ramp (facades and roofs, roads, kit, props, the life kit).
 * Once per material (a ramp material carries it already); `rim` adds the sun-facing edge value step (houses only: on a flat road it would
 * light the whole plane). ?w3dgrade=off and ?w3dair=off leave the material alone
 */
export function gradeLit<M extends THREE.MeshLambertMaterial>(m: M, rim = false): M {
  if (airOff() || gradeOff() || m.userData.gradeLit) return m
  m.userData.gradeLit = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uStyleMode = FX.styleMode
    sh.uniforms.gdShadow = GRADE_UNIFORMS.gdShadow
    sh.uniforms.gdKey = GRADE_UNIFORMS.gdKey
    sh.uniforms.gdFill = GRADE_UNIFORMS.gdFill
    const swapped = lambertChunkWith(gradeDirectGlsl(false))
    if (swapped === null) return
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_lambert_pars_fragment>', swapped)
    if (rim) {
      sh.uniforms.gdRim = GRADE_UNIFORMS.gdRim
      sh.uniforms.gdRimAmt = GRADE_UNIFORMS.gdRimAmt
      sh.fragmentShader = 'uniform vec3 gdRim;\nuniform float gdRimAmt;\n' + sh.fragmentShader.replace('#include <fog_fragment>', gradeRimGlsl('normal', 0.5) + '\n#include <fog_fragment>')
    }
  }
  m.customProgramCacheKey = () => prevKey + (rim ? '|gdl-rim' : '|gdl')
  return m
}

/**
 * The sun-facing rim as a value step: the edge of a form (normal turned away from the eye), on the side the low sun lights, strongest
 * when the sun stands behind the form. Needs `uniform vec3 gdRim; uniform float gdRimAmt;`; `n` is the view-space normal, `k` scales the step
 */
export function gradeRimGlsl(n: string, k: number): string {
  return `#if NUM_DIR_LIGHTS > 0
{ vec3 gdV = normalize(vViewPosition);
  vec3 gdL = directionalLights[0].direction;
  float gdE = 1.0 - clamp(dot(${n}, gdV), 0.0, 1.0);
  float gdF = smoothstep(-0.05, 0.35, dot(${n}, gdL));
  float gdB = smoothstep(0.35, -0.55, dot(gdV, gdL));
  gl_FragColor.rgb += gdRim * (gdRimAmt * ${k.toFixed(2)} * smoothstep(0.55, 0.64, gdE) * gdF * (0.35 + 0.65 * gdB));
}
#endif`
}

// ---------- four-step aerial perspective ----------

/** The four steps of the haze mix and the half width of the smoothstep between them (in fog factor; the bands must not crawl) */
export const AIR_STEPS: readonly number[] = [0.25, 0.5, 0.75, 1]
export const AIR_STEP_W = 0.05
/** Nearer steps lean a touch cool (aerial perspective is bluer up close than at the horizon, which melts into the plain haze colour) */
const COOL = [0.94, 0.99, 1.08]
const COOL_L = 0.2126 * COOL[0] + 0.7152 * COOL[1] + 0.0722 * COOL[2]
export const AIR_COOL: readonly number[] = COOL.map((c) => c / COOL_L)

/** The fog factor snapped to the four steps (JS mirror of the shader): 0.25 * the sum of four smoothsteps at the step midpoints */
export function fogBands(fog: number): number {
  let s = 0
  for (let k = 0; k < 4; k++) {
    const e = (k + 0.5) * 0.25
    s += sstep(e - AIR_STEP_W, e + AIR_STEP_W, fog)
  }
  return s * 0.25
}

export const FOG_BANDS_GLSL = `{
  float fgB = fogFactor;
${FAR_HAZE_GLSL}
  fogFactor = 0.25 * (${[0, 1, 2, 3].map((k) => `smoothstep(${f((k + 0.5) * 0.25 - AIR_STEP_W)}, ${f((k + 0.5) * 0.25 + AIR_STEP_W)}, fgB)`).join(' + ')});
${LONG_VIEW_GLSL}
  vec3 fgCol = fogColor * mix(vec3(${AIR_COOL.map(f).join(', ')}), vec3(1.0), clamp((fogFactor - 0.25) * 2.0, 0.0, 1.0));
${CLEAR_AIR_SCATTER_GLSL}
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fgCol, fogFactor);
${LONG_VIEW_SKY_GLSL}
}`

const FOG_NEEDLE = 'gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);'
let fogPatched = false

/** The patched fog chunk with the four steps; call after patchFogChunks() and before any material compiles. False when off */
export function patchAirFog(): boolean {
  if (airOff()) return false
  if (fogPatched) return true
  const src = THREE.ShaderChunk.fog_fragment
  if (!src.includes(FOG_NEEDLE)) return false
  THREE.ShaderChunk.fog_fragment = src.replace(FOG_NEEDLE, FOG_BANDS_GLSL)
  fogPatched = true
  return true
}

// ---------- the sky horizon ----------

/** How far the dome's horizon stop moves to the haze colour: the far ridge (fully hazed, step 4) melts into the sky */
export const HORIZON_MELT = 0.6

/** The dome's horizon colour: the light's own, pulled to the haze colour so step four of the aerial perspective meets it (off: as before) */
export function horizonBot(out: THREE.Color, bot: THREE.Color, haze: THREE.Color): THREE.Color {
  out.copy(bot)
  return airOff() ? out : out.lerp(haze, HORIZON_MELT)
}

// ---------- window glow ----------

/**
 * The glass takes a warm emissive tint (some panes lit, some not). `far` (P17): the plain boxes' shader windows glow as well, at every
 * distance; the twins' glass is tagged in the mesh (fwGeo) so it glows from the first pixel of its fade, whatever its colour is then
 */
export function windowGlow<M extends THREE.MeshLambertMaterial>(m: M, far = false, stagger = false): M {
  if (airOff()) return m
  const night = !nightOff()
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.airGlow = AIR_UNIFORMS.airGlow
    if (night) sh.uniforms.airNight = AIR_UNIFORMS.airNight
    sh.vertexShader = 'varying vec3 vWgW;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvWgW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    const glow = windowGlowGlsl(far, night)
    const source = stagger ? glow.replace('wgNear * airGlow', 'wgNear * smoothstep(.05 + .49 * wgH, .48 + .5 * wgH, airGlow)') : glow
    sh.fragmentShader = 'uniform float airGlow;\n' + (night ? 'uniform float airNight;\n' : '') + 'varying vec3 vWgW;\n' + sh.fragmentShader.replace('#include <emissivemap_fragment>', source)
  }
  m.customProgramCacheKey = () => prevKey + (far ? '|wglow-far' : '|wglow') + (night ? '|n' : '') + (stagger ? '|stagger' : '')
  return m
}

// ---------- soft painted clouds ----------

/** The unit-ellipsoid test radius and the scale the blob's polyhedron is grown by so it covers it (an icosphere's faces sit inside its vertices) */
export const CLOUD_GROW = 1.1

/** S1: the share of the scene fog a cumulus keeps (the rest stays its own two-tone: a far cloud under the full haze was one flat tone) */
export const CLOUD_FOG_KEEP = 0.5

/**
 * The cloud blob as a smooth, rounded shape: same triangles (an indexed copy of the icosphere with smooth normals, the flat base kept),
 * grown by CLOUD_GROW so the fragment shader can cut the true ellipsoid out of it (softCloudy)
 */
export function softCloudGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone()
  out.deleteAttribute('normal')
  out.deleteAttribute('uv')
  const p = out.attributes.position
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) * CLOUD_GROW, Math.max(-0.18, p.getY(i) * CLOUD_GROW), p.getZ(i) * CLOUD_GROW)
  const merged = mergeVertices(out, 1e-4)
  merged.computeVertexNormals()
  return merged
}

/**
 * Two-tone cloud fill on smooth normals: the lit tone on the sun's side and top, the sky-cool shade tone elsewhere, a soft step between
 * them, and the round outline cut from the grown blob (the ellipsoid, not the 80 faces). The sun-low rim of cloudy() stays
 */
export function softCloudy<M extends THREE.MeshLambertMaterial>(m: M): M {
  const styled = !nightOff()
  m.flatShading = false
  // S1: the clouds are not a graded surface (their own two-tone below); the generic gradeLit pass skips them
  m.userData.gradeLit = true
  const graded = !gradeOff()
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (graded) {
      sh.uniforms.uStyleMode = FX.styleMode
      sh.uniforms.gdCloudTop = GRADE_UNIFORMS.gdCloudTop
      sh.uniforms.gdCloudBelly = GRADE_UNIFORMS.gdCloudBelly
    }
    sh.vertexShader = 'varying vec3 vCdP;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCdP = position;')
    sh.fragmentShader = (graded && styled ? '#ifndef RP_USTYLE\n#define RP_USTYLE\nuniform float uStyleMode;\n#endif\n' : '') + 'varying vec3 vCdP;\n' + (graded ? 'uniform vec3 gdCloudTop;\nuniform vec3 gdCloudBelly;\n' : '') + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>\nif (dot(vCdP, vCdP) > 1.0) discard;`)
      .replace(
        '#include <fog_fragment>',
        `{
#if NUM_DIR_LIGHTS > 0
  vec3 cdSunV = directionalLights[0].direction; vec3 cdSunC = directionalLights[0].color;
#else
  vec3 cdSunV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); vec3 cdSunC = vec3(1.0);
#endif
#if NUM_HEMI_LIGHTS > 0
  vec3 cdSkyC = hemisphereLights[0].skyColor;
#else
  vec3 cdSkyC = vec3(0.8, 0.9, 1.0);
#endif
  vec3 cdN = normalize(vNormal);
  vec3 cdWn = normalize((vec4(cdN, 0.0) * viewMatrix).xyz);
  float cdPuff = sin(vCdP.x * 4.4 + vCdP.z * 3.1) * cos(vCdP.y * 4.2 - vCdP.x * 2.5) * 0.16
               + sin(vCdP.z * 7.2 - vCdP.y * 5.1) * 0.08;
  float cdSide = 0.55 * smoothstep(-0.22, 0.42, dot(cdN, cdSunV) + cdPuff) + 0.45 * smoothstep(-0.28, 0.34, cdWn.y + cdPuff * 0.65);
  float cdLit = smoothstep(0.42, 0.76, cdSide);
  vec3 cdSk = cdSkyC / max(max(cdSkyC.r, cdSkyC.g), max(cdSkyC.b, 1e-3));
  vec3 cdShade = mix(vec3(0.6), cdSk * 0.62, 0.45) * clamp(dot(cdSkyC, vec3(0.33)) * 0.9, 0.35, 1.0);
  float cdT = 0.5 * cdLit + 0.5 * smoothstep(-0.55, 0.25, vCdP.y + cdPuff * 0.45);
  vec3 cdTop = max(gl_FragColor.rgb, diffuseColor.rgb * 0.97);
${graded ? `${styled ? `  cdTop = mix(cdTop, cdTop * vec3(1.10, 1.06, 0.98), 0.72) * gdCloudTop;
  vec3 cdDeep = mix(gdCloudBelly * mix(0.86, 1.02, smoothstep(-0.5, 0.15, vCdP.y + cdPuff * 0.4)), vec3(0.56, 0.70, 0.90), uStyleMode > 0.5 && uStyleMode < 1.5 ? 0.54 : 0.0);
  if (uStyleMode > 1.5 && uStyleMode < 2.5) {
    cdTop = mix(cdTop, vec3(1.06, 1.02, 0.94), 0.42);
    cdDeep = mix(cdDeep, vec3(0.70, 0.75, 0.86), 0.34);
  } else if (uStyleMode > 2.5 && uStyleMode < 3.5) {
    cdTop = mix(cdTop, vec3(1.06, 1.02, 0.93), 0.48);
    cdDeep = mix(cdDeep, vec3(0.64, 0.75, 0.91), 0.48);
  } else if (uStyleMode > 3.5) {
    cdTop = mix(cdTop, vec3(1.08, 1.06, 1.02), 0.46);
    cdDeep = mix(cdDeep, vec3(0.66, 0.77, 0.92), 0.42);
  }` : `  cdTop *= gdCloudTop;
  vec3 cdDeep = gdCloudBelly * mix(0.9, 1.0, smoothstep(-0.5, 0.1, vCdP.y));`}
  cdT = 0.42 * cdLit + 0.58 * smoothstep(-0.24, 0.56, vCdP.y + cdPuff * 0.65);
  gl_FragColor.rgb = mix(cdDeep, cdTop, smoothstep(0.14, 0.68, cdT));` : `  vec3 cdDeep = mix(cdShade, cdTop * vec3(0.9, 0.92, 0.98), 0.8);
  gl_FragColor.rgb = mix(cdDeep, cdTop, cdT);`}
  vec3 cdCam = normalize(vViewPosition);
  float cdEdge = 1.0 - abs(dot(cdN, cdCam));
  float cdBack = max(dot(-cdCam, cdSunV), 0.0);
  float cdLow = 1.0 - smoothstep(0.15, 0.55, (vec4(cdSunV, 0.0) * viewMatrix).y);
${graded && styled ? `  float cdRimK = uStyleMode > 0.5 ? 0.78 : 0.42;
  gl_FragColor.rgb += cdSunC * pow(cdEdge, 2.2) * (0.30 + 0.70 * cdBack * cdBack) * (0.32 + 0.68 * cdLow) * cdRimK * (0.3 + 0.7 * cdLit);` : `  gl_FragColor.rgb += cdSunC * pow(cdEdge, 2.5) * (0.15 + 0.85 * cdBack * cdBack) * cdLow * 0.35 * cdLit;`}
}
${graded ? `#if defined(USE_FOG) && !defined(CD_BANK)
vec3 cdPre = gl_FragColor.rgb;
#endif
#include <fog_fragment>
#if defined(USE_FOG) && !defined(CD_BANK)
gl_FragColor.rgb = mix(cdPre, gl_FragColor.rgb, ${CLOUD_FOG_KEEP.toFixed(2)});
#endif` : '#include <fog_fragment>'}`,
      )
  }
  m.customProgramCacheKey = () => prevKey + (graded ? '|cloud-soft-gd' : '|cloud-soft')
  return m
}
