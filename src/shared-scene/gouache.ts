// "Gouache Alps" look, ported from the founder-reviewed style study (three r128 mock) to
// three r186: the 3-band toon ramp, distance fog plus valley haze (a fog chunk override),
// rim light, the gradient sky dome with a sun glow, snow by altitude, bare crowns. Season
// colours live in lib/world3d/season.ts. r155+ lights are physical: intensities are the mock's × π to match its look.

import * as THREE from 'three'

import { engineDebug } from '../engine/debug'
import type { Season } from '../shared/season'
import { worldAzimuth, type SunLight } from '../shared/sun'
import { getStyleTexturePack } from './style-textures'

export { seasonOf, type Season } from '../shared/season'

const C = (h: string) => new THREE.Color(h)

/** Bare ground on steep slopes (season independent) */
export const SCREE = C('#cec0a6')
export const ROCK = C('#9792a4')

export const SNOW = C('#f5f7fb')
export const SAND = C('#eee0b2')
export const WATER = C('#5a9fb5')
export const RESIDENTIAL = C('#d6cdb6')
/** Course accent for ride markers */
export const COURSE_MAGENTA = C('#e0187a')

export type LightPreset = 'dawn' | 'morning' | 'midday' | 'golden' | 'dusk'
export const LIGHT_PRESETS: LightPreset[] = ['dawn', 'morning', 'midday', 'golden', 'dusk']
/** The default: a clear, bright day (the founder's reference) */
export const DEFAULT_LIGHT: LightPreset = 'midday'

export interface Light {
  top: THREE.Color
  mid: THREE.Color
  bot: THREE.Color
  fog: THREE.Color
  sun: THREE.Color
  sunI: number
  el: number
  az: number
  hemiSky: THREE.Color
  hemiGround: THREE.Color
  hemiI: number
  haze: number
  rim: THREE.Color
  rimAmt: number
  glint: THREE.Color
  /**
   * Post-processing grade: shadows pulled toward a cool tint, highlights toward the sun; god rays
   * and the sun halo; the distance haze (hazeKm: the e-folding distance, hazeAmt: how far it goes)
   */
  grade: { shadow: THREE.Color; highlight: THREE.Color; saturation: number; contrast: number; exposure: number; godRays: number; bloom: number; halo: number; hazeKm: number; hazeAmt: number }
  /**
   * Water under this light (water-material.ts setWaterLight): shallow and deep tints, sun glitter
   * strength, how much of the sky it mirrors at grazing angles (fresnel), how clear and turquoise
   * its shelf is (clarity), and ice at the edges of small mountain lakes (winter)
   */
  water: { shallow: THREE.Color; deep: THREE.Color; glitter: number; fresnel: number; clarity: number; ice: number }
}

/**
 * Water per time of day: clear turquoise by day (its own colour shows, the sky only at grazing
 * angles), warm glitter and more mirrored sky at golden hour, dawn and dusk mirror their sky most
 */
const WATER_BY_LIGHT: Record<LightPreset, { shallow: string; deep: string; glitter: number; fresnel: number; clarity: number }> = {
  dawn: { shallow: '#6ac4c6', deep: '#205d94', glitter: 1.35, fresnel: 0.55, clarity: 0.75 },
  morning: { shallow: '#2ecdc4', deep: '#125a9c', glitter: 1.05, fresnel: 0.48, clarity: 1 },
  midday: { shallow: '#26d2c6', deep: '#0e549e', glitter: 1.05, fresnel: 0.44, clarity: 1 },
  golden: { shallow: '#4cc4b0', deep: '#16588e', glitter: 1.65, fresnel: 0.42, clarity: 0.88 },
  dusk: { shallow: '#649cb5', deep: '#1b4a7d', glitter: 1.5, fresnel: 0.65, clarity: 0.42 },
}

type LightHex = { top: string; mid: string; bot: string; fog: string; sun: string; sunI: number; el: number; az: number; hemiSky: string; hemiGround: string; hemiI: number; haze: number; rim: string; rimAmt: number; glint: string; shadow: string; sat: number; contrast: number; exposure: number; godRays: number; bloom: number; halo: number; hazeKm: number; hazeAmt: number }

// The style study's lights. The sun is amber to orange, never magenta (our colour). Midday stays
// close to the founder's reference (clean, bright, barely graded); dusk is moody but readable:
// an orange horizon under a dusky blue, warm haze, no purple wash
const PRESETS: Record<LightPreset, LightHex> = {
  dawn: { top: '#4a62a6', mid: '#ebaa9e', bot: '#f8d5b0', fog: '#f0c8b4', sun: '#ffae74', sunI: 1.24, el: 6, az: 100, hemiSky: '#98a6dc', hemiGround: '#634d4a', hemiI: 0.56, haze: 0.42, rim: '#ffc3a0', rimAmt: 0.45, glint: '#ffd9c2', shadow: '#5268a4', sat: 1.12, contrast: 1.06, exposure: 1.18, godRays: 0.9, bloom: 0.5, halo: 0.9, hazeKm: 7, hazeAmt: 0.4 },
  morning: { top: '#3480d8', mid: '#8ac0ef', bot: '#e2effa', fog: '#d4e6f5', sun: '#ffefc4', sunI: 1.32, el: 32, az: 140, hemiSky: '#90c6ff', hemiGround: '#667846', hemiI: 0.40, haze: 0.24, rim: '#fff2d8', rimAmt: 0.24, glint: '#ffffff', shadow: '#4f6eb4', sat: 1.13, contrast: 1.07, exposure: 1.02, godRays: 0.35, bloom: 0.38, halo: 0.5, hazeKm: 9, hazeAmt: 0.34 },
  midday: { top: '#2772d4', mid: '#7eb7ec', bot: '#dcecf8', fog: '#d0e5f2', sun: '#fff3ce', sunI: 1.12, el: 42, az: 160, hemiSky: '#96cbff', hemiGround: '#698048', hemiI: 0.40, haze: 0.17, rim: '#fff6e2', rimAmt: 0.16, glint: '#ffffff', shadow: '#5876ba', sat: 1.13, contrast: 1.06, exposure: 1.02, godRays: 0, bloom: 0.25, halo: 0.35, hazeKm: 11, hazeAmt: 0.34 },
  golden: { top: '#2e5fb0', mid: '#f4b566', bot: '#fde0a2', fog: '#f4d39c', sun: '#ffba5e', sunI: 1.52, el: 17, az: -62, hemiSky: '#8bb0f0', hemiGround: '#6d573a', hemiI: 0.46, haze: 0.27, rim: '#ffd08a', rimAmt: 0.65, glint: '#ffe2b0', shadow: '#6a78a8', sat: 1.13, contrast: 1.07, exposure: 1.07, godRays: 0.9, bloom: 0.55, halo: 1.0, hazeKm: 8, hazeAmt: 0.36 },
  dusk: { top: '#1e2e64', mid: '#7a8ac4', bot: '#f59b62', fog: '#c99c8a', sun: '#ff9450', sunI: 0.95, el: 4, az: -80, hemiSky: '#989ec4', hemiGround: '#634d42', hemiI: 0.75, haze: 0.34, rim: '#ffa070', rimAmt: 0.55, glint: '#ffc0a0', shadow: '#5f6b90', sat: 1.11, contrast: 1.06, exposure: 1.2, godRays: 0.85, bloom: 0.6, halo: 1.0, hazeKm: 8, hazeAmt: 0.38 },
}

/** The light for a time of day and season: winter colder and whiter, autumn warmer */
export function lightFor(preset: LightPreset, season: Season = 'summer'): Light {
  const h = PRESETS[preset]
  const L: Light = {
    top: C(h.top), mid: C(h.mid), bot: C(h.bot), fog: C(h.fog), sun: C(h.sun), sunI: h.sunI, el: h.el, az: h.az,
    hemiSky: C(h.hemiSky), hemiGround: C(h.hemiGround), hemiI: h.hemiI, haze: h.haze, rim: C(h.rim), rimAmt: h.rimAmt, glint: C(h.glint),
    grade: { shadow: C(h.shadow), highlight: C(h.sun), saturation: h.sat, contrast: h.contrast, exposure: h.exposure, godRays: h.godRays, bloom: h.bloom, halo: h.halo, hazeKm: h.hazeKm, hazeAmt: h.hazeAmt },
    water: { ...WATER_BY_LIGHT[preset], shallow: C(WATER_BY_LIGHT[preset].shallow), deep: C(WATER_BY_LIGHT[preset].deep), ice: 0 },
  }
  if (season === 'winter') {
    const cold = C('#eef3ff')
    L.sun.lerp(cold, 0.28)
    L.fog.lerp(C('#dfe6ef'), 0.4)
    L.mid.lerp(C('#c9d6ea'), 0.3)
    L.bot.lerp(C('#e8eef6'), 0.3)
    L.grade.highlight.lerp(cold, 0.5)
    L.grade.saturation -= 0.03
    // Crisp winter air: the far ridges stay clearer
    L.grade.hazeKm *= 1.3
    // Crisp winter water: sapphire-teal rather than slate grey, quieter glitter, ice on alpine lakes
    L.water.shallow.lerp(C('#5ea4bf'), 0.55)
    L.water.deep.lerp(C('#1b4f78'), 0.55)
    L.water.glitter *= 0.8
    L.water.clarity *= 0.65
    L.water.ice = 1
  } else if (season === 'autumn') {
    L.sun.lerp(C('#ffb060'), 0.15)
    L.grade.highlight.lerp(C('#ffb060'), 0.2)
    L.grade.saturation += 0.03
    L.water.deep.lerp(C('#2f6680'), 0.3)
  }
  return L
}

/** What the Light picker asks for: a painted time of day, or the real sun (Auto) */
export type LightSpec = LightPreset | SunLight

/** The light for a pick: Auto mixes the two nearest painted lights and puts the sun where it really is */
export function lightForSpec(spec: LightSpec, season: Season = 'summer'): Light {
  if (typeof spec === 'string') return lightFor(spec, season)
  const L = mixLight(lightFor(spec.from, season), lightFor(spec.to, season), spec.t)
  L.el = spec.el
  L.az = worldAzimuth(spec.az)
  return L
}

const mixC = (a: THREE.Color, b: THREE.Color, t: number) => a.clone().lerp(b, t)
const mixN = (a: number, b: number, t: number) => a + (b - a) * t

/** A light between two (colours, intensities, grade; the sun's azimuth the short way round) */
export function mixLight(a: Light, b: Light, t: number): Light {
  let dAz = (((b.az - a.az) % 360) + 540) % 360 - 180
  if (!Number.isFinite(dAz)) dAz = 0
  return {
    top: mixC(a.top, b.top, t), mid: mixC(a.mid, b.mid, t), bot: mixC(a.bot, b.bot, t), fog: mixC(a.fog, b.fog, t), sun: mixC(a.sun, b.sun, t),
    sunI: mixN(a.sunI, b.sunI, t), el: mixN(a.el, b.el, t), az: a.az + dAz * t,
    hemiSky: mixC(a.hemiSky, b.hemiSky, t), hemiGround: mixC(a.hemiGround, b.hemiGround, t), hemiI: mixN(a.hemiI, b.hemiI, t),
    haze: mixN(a.haze, b.haze, t), rim: mixC(a.rim, b.rim, t), rimAmt: mixN(a.rimAmt, b.rimAmt, t), glint: mixC(a.glint, b.glint, t),
    grade: {
      shadow: mixC(a.grade.shadow, b.grade.shadow, t), highlight: mixC(a.grade.highlight, b.grade.highlight, t),
      saturation: mixN(a.grade.saturation, b.grade.saturation, t), contrast: mixN(a.grade.contrast, b.grade.contrast, t),
      exposure: mixN(a.grade.exposure, b.grade.exposure, t), godRays: mixN(a.grade.godRays, b.grade.godRays, t), bloom: mixN(a.grade.bloom, b.grade.bloom, t),
      halo: mixN(a.grade.halo, b.grade.halo, t), hazeKm: mixN(a.grade.hazeKm, b.grade.hazeKm, t), hazeAmt: mixN(a.grade.hazeAmt, b.grade.hazeAmt, t),
    },
    water: {
      shallow: mixC(a.water.shallow, b.water.shallow, t), deep: mixC(a.water.deep, b.water.deep, t), glitter: mixN(a.water.glitter, b.water.glitter, t),
      fresnel: mixN(a.water.fresnel, b.water.fresnel, t), clarity: mixN(a.water.clarity, b.water.clarity, t), ice: mixN(a.water.ice, b.water.ice, t),
    },
  }
}

/** The default light: a clear day */
export const LIGHT = lightFor(DEFAULT_LIGHT)

export const FX = {
  hFog: { value: new THREE.Vector2(LIGHT.haze, 40) },
  rimColor: { value: LIGHT.rim.clone() },
  rimAmt: { value: LIGHT.rimAmt },
  /** 1 = Painted Facets (crisp flat triangles), 0 = smooth normals & zero facet hash (Realistic, Aquarelle, Impressionist Oil) */
  facet: { value: 1 },
  /** 0 = standard/default, 1 = Sunlit Painterly (Ghibli/BotW), 2 = Tabletop Diorama, 3 = Ligne Claire, 4 = Sunlit PBR */
  styleMode: { value: 0 },
  /** Per-style procedural seamless textures (swapped live by setFxStyle without rebuilding chunks) */
  texTerrain: { value: getStyleTexturePack(0).terrain },
  texArch: { value: getStyleTexturePack(0).arch },
  texFoliage: { value: getStyleTexturePack(0).foliage },
  /** Luma-1 normalized warm sun key & cool cobalt/indigo shaded-face tint for crisp directional relief */
  sunKey: { value: new THREE.Color(1.06, 1.01, 0.91) },
  shadeCol: { value: new THREE.Color(0.76, 0.90, 1.26) },
}

/** Update both shader style mode and its matching procedural texture pack */
export function setFxStyle(mode: number): void {
  const pack = getStyleTexturePack(mode)
  FX.styleMode.value = mode
  FX.texTerrain.value = pack.terrain
  FX.texArch.value = pack.arch
  FX.texFoliage.value = pack.foliage
}

const fxLuma = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b

/** Update FX warm-key and cool-shadow tints from the active Light preset */
export function setFxLightTints(l: Light): void {
  const sl = Math.max(fxLuma(l.sun), 1e-4)
  const dl = Math.max(fxLuma(l.grade.shadow), 1e-4)
  const keyN = new THREE.Color(l.sun.r / sl, l.sun.g / sl, l.sun.b / sl)
  const shN = new THREE.Color(l.grade.shadow.r / dl, l.grade.shadow.g / dl, l.grade.shadow.b / dl)
  FX.sunKey.value.setRGB(1, 1, 1).lerp(keyN, 0.32)
  FX.shadeCol.value.setRGB(1, 1, 1).lerp(shN, 0.44)
  FX.sunKey.value.r = Math.min(1.15, Math.max(0.85, FX.sunKey.value.r))
  FX.sunKey.value.g = Math.min(1.15, Math.max(0.85, FX.sunKey.value.g))
  FX.sunKey.value.b = Math.min(1.15, Math.max(0.85, FX.sunKey.value.b))
  FX.shadeCol.value.r = Math.min(1.22, Math.max(0.76, FX.shadeCol.value.r))
  FX.shadeCol.value.g = Math.min(1.22, Math.max(0.76, FX.shadeCol.value.g))
  FX.shadeCol.value.b = Math.min(1.22, Math.max(0.76, FX.shadeCol.value.b))
}

/** The terrain's facet fill (see patchFogChunks) */
const FACET_FILL = `#ifdef RP_FACET
{
#if NUM_DIR_LIGHTS > 0
vec3 ffSun = directionalLights[0].direction;
#else
vec3 ffSun = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
#endif
vec3 ffUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
vec3 ffN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)) + vec3(0.0, 1e-12, 0.0));
float ffShade = 1.0 - clamp(dot(ffN, ffSun) * 3.0, 0.0, 1.0);
float ffFill = dot(ffN, normalize(ffUp * 1.2 - ffSun));
float ffHash = fract(sin(dot(floor(ffN * 37.0), vec3(39.346, 11.135, 83.155))) * 24634.6345);
// Facets read by value, not by a cast: each shaded facet lifts a little or sinks (capped, so the
// drone never washes out), with its own hue kept, and the shade side gains saturation so the
// greens stay rich away from the sun
vec3 ffLit = gl_FragColor.rgb;
float ffLum = dot(ffLit, vec3(0.2126, 0.7152, 0.0722));
float ffD = clamp((0.9 * (ffFill - 0.55) + 0.14 * (ffHash - 0.5)) * ffShade, -0.22, 0.08);
ffLit = mix(vec3(ffLum), ffLit, 1.0 + 0.22 * ffShade) * (1.0 + ffD);
#ifdef RP_UFACET
float ffShare = (1.0 - RP_FACET) * uFacet;
#else
float ffShare = 1.0 - RP_FACET;
#endif
gl_FragColor.rgb = mix(gl_FragColor.rgb, max(ffLit, 0.0), ffShare);
}
#endif
`

let fogPatched = false

/**
 * Height-aware distance fog: the fog's far distance grows with the altitude of what is seen
 * (up to FOG_HIGH_K times fogFar at FOG_HIGH_TO_M above the haze floor hFog.y, squared so the
 * mid slopes change little), so far summits stand out of the haze while low ground and valleys fill as before (the horizon ring, horizon.ts)
 */
export const FOG_HIGH_K = 20
export const FOG_HIGH_FROM_M = 300
export const FOG_HIGH_TO_M = 2500

/**
 * Distance fog plus valley haze: fog grows in low ground (exponential in height above
 * hFog.y) and with distance, so far valleys fill and ridges read as painted layers.
 * Patches three's fog chunks once (three only lives in this lazy chunk)
 */
export function patchFogChunks(): void {
  if (fogPatched) return
  fogPatched = true
  THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFD;\nvarying float vFH;\n#endif'
  THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFD = -mvPosition.z;\nvec4 fogWP = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nfogWP = instanceMatrix * fogWP;\n#endif\nvFH = (modelMatrix * fogWP).y;\n#endif'
  THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor;\nuniform float fogNear;\nuniform float fogFar;\nuniform vec2 hFog;\nvarying float vFD;\nvarying float vFH;\n#endif'
  // Faceted light on the terrain only (paintedGround defines RP_FACET: how much of the pixel is
  // painted road): a soft sky fill from the side away from the sun, so shaded slopes stay cut into
  // facets like the reference's hills instead of going flat. Before the fog, so far ridges calm down
  THREE.ShaderChunk.fog_fragment = FACET_FILL + `#ifdef USE_FOG\nfloat fogFactor = smoothstep(fogNear, fogFar * (1.0 + ${(FOG_HIGH_K - 1).toFixed(1)} * pow(smoothstep(hFog.y + ${FOG_HIGH_FROM_M.toFixed(1)}, hFog.y + ${FOG_HIGH_TO_M.toFixed(1)}, vFH), 2.0)), vFD);\nfloat hf = hFog.x * exp(-max(vFH - hFog.y, 0.0) / 230.0) * (1.0 - exp(-max(vFD - 400.0, 0.0) / 2500.0));\nfogFactor = clamp(max(fogFactor, hf), 0.0, 1.0);\ngl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);\n#endif`
}

/** Hook a material to the haze uniform, live theme facet & style modes, warm-key/cool-shadow relief, and optionally the rim light */
export function fx<M extends THREE.Material>(m: M, rim = false): M {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.hFog = FX.hFog
    sh.uniforms.uFacet = FX.facet
    sh.uniforms.uStyleMode = FX.styleMode
    const hasNorm = sh.vertexShader.includes('#include <normal_vertex>') && sh.fragmentShader.includes('#include <normal_fragment_begin>')
    if (hasNorm) {
      sh.vertexShader = 'varying vec3 vFxSmoothN;\n' + sh.vertexShader.replace('#include <normal_vertex>', '#include <normal_vertex>\nvFxSmoothN = transformedNormal;')
      sh.fragmentShader =
        '#ifndef RP_UFACET\n#define RP_UFACET\nuniform float uFacet;\n#endif\nvarying vec3 vFxSmoothN;\n' +
        sh.fragmentShader.replace(
          '#include <normal_fragment_begin>',
          '#include <normal_fragment_begin>\n{ if (uFacet < 0.999 && dot(vFxSmoothN, vFxSmoothN) > 1e-6) { vec3 fxSm = normalize(vFxSmoothN) * faceDirection; if (dot(fxSm, normal) > 0.12) normal = normalize(mix(fxSm, normal, uFacet)); } }',
        )
    }
    const isLit = hasNorm && sh.fragmentShader.includes('#include <lights_fragment_begin>') && sh.vertexShader.includes('#include <project_vertex>')
    const isVil = !!m.userData.isVillage
    const isFol = !!m.userData.isFoliage
    if (isLit && sh.fragmentShader.includes('#include <fog_fragment>')) {
      sh.uniforms.uFxKey = FX.sunKey
      sh.uniforms.uFxShade = FX.shadeCol
      if (!isVil && !isFol) sh.uniforms.uTexTerrain = FX.texTerrain
      if (isFol) sh.uniforms.uTexFoliage = FX.texFoliage
      sh.vertexShader = 'varying vec3 vFxW;\n' + sh.vertexShader.replace(
        '#include <project_vertex>',
        '{\nvec4 fxWp = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nfxWp = instanceMatrix * fxWp;\n#endif\nvFxW = (modelMatrix * fxWp).xyz;\n}\n#include <project_vertex>',
      )
      const baseGradeCode = m.userData.gradeLit
        ? ''
        : `
  float fxShade = 1.0 - smoothstep(-0.08, 0.34, fxNdL);
  float fxLit = smoothstep(0.18, 0.72, fxNdL);
  float fxLum = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 fxCool = mix(gl_FragColor.rgb, gl_FragColor.rgb * uFxShade, fxShade * 0.46);
  vec3 fxRich = mix(vec3(fxLum), fxCool, 1.0 + 0.08 * fxShade) * (1.0 - 0.10 * fxShade);
  gl_FragColor.rgb = max(mix(fxRich, fxRich * uFxKey * 1.03, fxLit * 0.36), 0.0);`
      const texDecls =
        (!isVil && !isFol ? 'uniform sampler2D uTexTerrain;\n' : '') +
        (isFol ? 'uniform sampler2D uTexFoliage;\n' : '')
      const surfaceSample = isVil
        ? `
    float fxTexBump = 0.0;
    float fxTexMac = 0.5;
    float fxTexMic = 0.5;
    float fxTexWarm = 0.5;`
        : isFol
          ? `
    vec4 txF0 = texture2D(uTexFoliage, vFxW.xz * 0.22 + vec2(vFxW.y * 0.15, -vFxW.y * 0.09));
    float fxDistK = 1.0 - smoothstep(140.0, 900.0, length(vViewPosition));
    float fxTexBump = clamp((dFdx(txF0.a) * 1.8 - dFdy(txF0.a) * 1.8) * fxDistK, -0.35, 0.35);
    float fxTexMac = txF0.r;
    float fxTexMic = txF0.g;
    float fxTexWarm = txF0.b;`
          : `
    vec4 txT0 = texture2D(uTexTerrain, vFxW.xz * 0.036);
    vec4 txT1 = texture2D(uTexTerrain, vFxW.xz * 0.19 + vec2(0.37, 0.71));
    float fxDistK = 1.0 - smoothstep(140.0, 950.0, length(vViewPosition));
    float fxTexBump = clamp((dFdx(txT1.a) * 2.2 - dFdy(txT1.a) * 2.2) * fxDistK, -0.4, 0.4);
    float fxTexMac = txT0.r;
    float fxTexMic = txT1.g;
    float fxTexWarm = txT0.b;`
      sh.fragmentShader =
        '#ifndef RP_USTYLE\n#define RP_USTYLE\nuniform float uStyleMode;\n#endif\n' +
        texDecls +
        'uniform vec3 uFxKey;\nuniform vec3 uFxShade;\nvarying vec3 vFxW;\n' +
        'float fxHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
        'float fxNoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(fxHash(i), fxHash(i + vec2(1.0, 0.0)), f.x), mix(fxHash(i + vec2(0.0, 1.0)), fxHash(i + vec2(1.0, 1.0)), f.x), f.y); }\n' +
        sh.fragmentShader.replace(
          '#include <fog_fragment>',
          `#if NUM_DIR_LIGHTS > 0
{
  float fxNdL = dot(normal, directionalLights[0].direction);
  if (uStyleMode > 0.5 && uStyleMode < 1.5) {
    // Style A — Sunlit Painterly (Ghibli / BotW): gouache brushwork textures, emerald foliage & luminous cel relief
    vec3 fxV = normalize(vViewPosition);
    vec3 fxUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    float fxUpDot = dot(normal, fxUp);
    float bandHi = smoothstep(0.38, 0.52, fxNdL);
    float bandMid = smoothstep(-0.04, 0.12, fxNdL);
    vec3 col = gl_FragColor.rgb;
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float greenDom = clamp((col.g - max(col.r, col.b) * 0.90) * 4.2, 0.0, 1.0);
    float roadMask = 0.0;
    ${surfaceSample}
#ifdef RP_FACET
    roadMask = clamp(RP_FACET, 0.0, 1.0);
    // Warm sunlit limestone-grey road tarmac tint for Sunlit Painterly roads
    col = mix(col, col * vec3(1.10, 1.07, 0.98) + vec3(0.015, 0.012, 0.008), roadMask * 0.58);
#endif
    float matMask = 1.0 - roadMask;
    // Deepen greens toward lush Ghibli emerald-leaf
    col *= mix(vec3(1.0), vec3(0.85, 1.10, 0.96), greenDom * 0.75 * matMask);
    // Vibrant emerald-teal chroma lift in shaded foliage/greens & periwinkle cel shadow wash elsewhere
    vec3 shTint = mix(vec3(0.73, 0.84, 1.16), vec3(0.78, 1.02, 1.10), greenDom);
    // Diffuse sky bounce on shaded faces, scaled with available sunlight.
    float bounce = smoothstep(0.35, 2.5, directionalLights[0].color.r);
    vec3 celSh = mix(vec3(lum), col, 1.04) * shTint * 0.98;
    celSh += vec3(0.023, 0.033, 0.062) * bounce * matMask;
    vec3 celMid = mix(vec3(lum), col, 1.14) * 0.92;
    vec3 celHi = mix(col * vec3(1.075, 1.02, 0.92), celMid, 0.26);
    col = mix(celSh, celMid, bandMid);
    col = mix(col, celHi, bandHi);
    // Painterly gouache texture sweeps, warm/cool paint dabs & relief lighting
    float pigment = smoothstep(0.39, 0.57, fxTexMac + 0.12 * (fxTexMic - 0.5)) - 0.5;
    col *= 1.0 + (pigment * 0.11 + (fxTexMic - 0.5) * 0.18 + fxTexBump * 0.16) * matMask;
    col += vec3(0.022, 0.071, 0.033) * greenDom * (0.7 + pigment) * bounce * matMask;
    col += vec3(0.036, 0.024, -0.026) * (fxTexWarm - 0.5) * matMask;
    // Crisp warm sunlit rim along hills, tree crowns and roofs
    float rimG = pow(1.0 - clamp(dot(normal, fxV), 0.0, 1.0), 2.4) * smoothstep(-0.08, 0.45, fxNdL);
    col += vec3(0.14, 0.12, 0.05) * rimG * (0.45 + 0.55 * max(fxUpDot, 0.0));
    gl_FragColor.rgb = max(col, 0.0);
  } else if (uStyleMode > 1.5 && uStyleMode < 2.5) {
    // Style B — Tabletop Diorama: matte sculpted clay, warm umber kerb/eave shadows, chunky model foliage & slate tarmac
    vec3 fxV = normalize(vViewPosition);
    vec3 fxL = normalize(directionalLights[0].direction);
    vec3 fxH = normalize(fxL + fxV);
    vec3 fxUpD = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    vec3 col = gl_FragColor.rgb;
    float lumD = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float greenDom = clamp((col.g - max(col.r, col.b) * 0.90) * 4.2, 0.0, 1.0);
    float roadMask = 0.0;
    ${surfaceSample}
#ifdef RP_FACET
    roadMask = clamp(RP_FACET, 0.0, 1.0);
    // Clean charcoal-slate diorama asphalt
    vec3 dioRoad = mix(vec3(lumD) * vec3(0.76, 0.77, 0.80), vec3(0.25, 0.26, 0.28), 0.72);
    col = mix(col, dioRoad, roadMask * 0.82);
#endif
    float matMask = 1.0 - roadMask;
    // Calm neon lime-greens into warm matte-clay olive/sage
    col = mix(col, vec3(lumD) * vec3(0.90, 0.84, 0.54), greenDom * 0.58 * matMask);
    float wrapSh = 1.0 - smoothstep(-0.14, 0.38, fxNdL);
    float spec = pow(max(dot(normal, fxH), 0.0), 20.0) * smoothstep(0.05, 0.35, fxNdL);
    float fresClay = pow(1.0 - max(dot(normal, fxV), 0.0), 3.0);
    // Warm architectural umber shadows + soft clay highlight compression (stops blown-out whites!)
    col = mix(col, col * vec3(0.72, 0.64, 0.60), wrapSh * 0.54);
    col += vec3(0.12, 0.10, 0.08) * spec;
    col += vec3(0.045, 0.038, 0.028) * fresClay;
    col = mix(col, col / (vec3(1.0) + max(col, vec3(0.0)) * 0.22), 0.55);
    ${isFol ? `
    // Chunky sculpted clay crown top/bottom AO
    float crownUp = smoothstep(-0.25, 0.65, dot(normal, fxUpD));
    col *= mix(0.68, 1.06, crownUp);
    ` : `
    // Subtle velvety model-flock relief without blotchy noise
    col *= 1.0 + (fxTexMic - 0.5) * 0.14 * matMask + (fxTexMac - 0.5) * 0.10 * matMask + fxTexBump * 0.18 * matMask;
    col += vec3(0.018, 0.012, -0.012) * (fxTexWarm - 0.5) * matMask;
    `}
    gl_FragColor.rgb = max(col, 0.0);
  } else if (uStyleMode > 2.5 && uStyleMode < 3.5) {
    // Style C — Graphic Ligne Claire: crisp 2-band flat gouache shading, golden-ochre road & warm golden-sage hills
    vec3 col = gl_FragColor.rgb;
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float greenDom = clamp((col.g - max(col.r, col.b) * 0.90) * 4.2, 0.0, 1.0);
    float roadMask = 0.0;
    ${surfaceSample}
#ifdef RP_FACET
    roadMask = clamp(RP_FACET, 0.0, 1.0);
    col = mix(col, col * vec3(1.26, 1.13, 0.92) + vec3(0.06, 0.04, 0.015), roadMask * 0.72);
#endif
    float matMask = 1.0 - roadMask;
    // Shift neon greens to warm golden-sage Mediterranean graphic palette
    col = mix(col, col * vec3(1.04, 0.92, 0.70), greenDom * 0.48 * matMask);
    float band = smoothstep(0.04, 0.16, fxNdL);
    vec3 flatSh = mix(vec3(lum), col, 0.92) * vec3(0.76, 0.82, 1.06) * 0.86;
    vec3 flatLit = col * vec3(1.03, 1.01, 0.95);
    col = mix(flatSh, flatLit, band);
    // Crisp subtle graphic hatch ticks mainly in shaded slopes
    float hatchAmt = (1.0 - band) * 0.12 + 0.05;
    col *= 1.0 + (fxTexMic - 0.5) * hatchAmt * matMask + (fxTexMac - 0.5) * 0.08 * matMask;
    gl_FragColor.rgb = max(col, 0.0);
  } else if (uStyleMode > 3.5) {
    // Style D — Crisp Sunlit PBR Realism: dark olive-pine maquis, exposed limestone rock strata, granular coastal asphalt & dielectric specular
    vec3 fxV = normalize(vViewPosition);
    vec3 fxL = normalize(directionalLights[0].direction);
    vec3 fxH = normalize(fxL + fxV);
    vec3 fxUpP = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    float fxUpDotP = abs(dot(normal, fxUpP));
    vec3 col = gl_FragColor.rgb;
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float greenDom = clamp((col.g - max(col.r, col.b) * 0.88) * 4.4, 0.0, 1.0);
    float roadMask = 0.0;
    ${surfaceSample}
#ifdef RP_FACET
    roadMask = clamp(RP_FACET, 0.0, 1.0);
    // Sun-bleached granular coastal tarmac with fine aggregate speckle & subtle grazing sheen
    vec3 asp = col * vec3(1.12, 1.11, 1.08) + vec3(0.025, 0.024, 0.022);
    asp *= 1.0 + (fxTexMic - 0.5) * 0.20;
    float roadFres = pow(1.0 - max(dot(normal, fxV), 0.0), 3.0) * smoothstep(0.05, 0.5, fxNdL);
    asp += vec3(0.06, 0.065, 0.07) * roadFres;
    col = mix(col, asp, roadMask * 0.75);
#endif
    float matMask = 1.0 - roadMask;
    // Remap bright synthetic lime greens toward realistic Costa Brava dark olive-pine maquis & golden dry grass
    col = mix(col, vec3(lum) * vec3(0.84, 0.89, 0.64), greenDom * 0.58 * matMask);
    // Exposed weathered limestone/granite rock strata on steeper slopes
    float rockSlope = (1.0 - smoothstep(0.68, 0.90, fxUpDotP)) * matMask * (1.0 - clamp(${isFol ? '1.0' : '0.0'}, 0.0, 1.0));
    vec3 strataRock = vec3(0.56, 0.52, 0.46) * (0.82 + fxTexMac * 0.36) * (0.88 + fxTexMic * 0.24);
    col = mix(col, strataRock, rockSlope * 0.58);
    // Crisp mineral relief lighting & physical matte dielectric specular + cool sky bounce
    float fxShadeP = 1.0 - smoothstep(-0.08, 0.34, fxNdL);
    float specP = pow(max(dot(normal, fxH), 0.0), 26.0) * smoothstep(0.10, 0.45, fxNdL);
    float fresP = pow(1.0 - max(dot(normal, fxV), 0.0), 3.2);
    col = mix(col, col * vec3(0.76, 0.84, 1.08), fxShadeP * 0.46);
    col *= 1.0 + (fxTexMic - 0.5) * 0.24 * matMask + (fxTexMac - 0.5) * 0.16 * matMask + fxTexBump * 0.38 * matMask;
    col += vec3(0.08, 0.075, 0.065) * specP * matMask + vec3(0.03, 0.035, 0.04) * fresP * matMask;
    gl_FragColor.rgb = max(col, 0.0);
  } else {${baseGradeCode}
  }
}
#endif
#include <fog_fragment>`,
        )
    }
    if (rim) {
      sh.uniforms.rimColor = FX.rimColor
      sh.uniforms.rimAmt = FX.rimAmt
      sh.fragmentShader = 'uniform vec3 rimColor;\nuniform float rimAmt;\n' + sh.fragmentShader.replace(
        '#include <dithering_fragment>',
        '{ float rimF = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0); gl_FragColor.rgb += rimColor * smoothstep(0.6, 0.92, rimF) * rimAmt; }\n#include <dithering_fragment>',
      )
    }
  }
  m.customProgramCacheKey = () => (rim ? 'fx-rim-th' : 'fx-th') + (m.userData.isVillage ? '-vil' : m.userData.isFoliage ? '-fol' : '')
  return m
}

/** The snow line in local metres (above the route's base altitude), shared by every snowy material */
export const SNOW_UNIFORMS = { snowY: { value: 1e6 } }

/**
 * S6 snow caps (World v2 only; absent = today's shader): `k` is the eased 0..1 amount, 'crown' adds caps on the up-facing facets to the
 * snow line's snow, 'only' is caps alone (the kit's shrubs and stones have no snow line)
 */
export interface SnowCaps {
  mode: 'crown' | 'only'
  k: { value: number }
}

/**
 * Snow on the up-facing faces above the snow line (roofs, conifer tiers): a uniform, so a
 * season change moves it without touching geometry. `upMin`: the face's up component where snow starts
 */
export function snowy<M extends THREE.MeshLambertMaterial>(m: M, upMin: number, caps?: SnowCaps, skipBare = false): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.snowY = SNOW_UNIFORMS.snowY
    sh.uniforms.lifeSeason = LIFE_UNIFORMS.lifeSeason
    if (caps) sh.uniforms.wxCaps = caps.k
    sh.vertexShader = 'varying float vSnowY;\nvarying float vSnowN;\nvarying vec2 vSnowW;\n' + sh.vertexShader.replace(
      '#include <fog_vertex>',
      '#include <fog_vertex>\n{ vec4 sw = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nsw = instanceMatrix * sw;\n#endif\nvec4 swW = modelMatrix * sw; vSnowY = swW.y; vSnowW = swW.xz; vSnowN = objectNormal.y; }',
    )
    const snowEdge = engineDebug().weather2Off ? 'smoothstep(snowY - 30.0, snowY + 30.0, vSnowY)'
      : 'smoothstep(snowY - 48.0, snowY + 42.0, vSnowY + (clump - 0.5) * 32.0)'
    // Outside winter, neither the clump displacement (at most +16 m) nor
    // the 48 m blend reaches lower slopes. Skip all three noise fields
    // there, unless the material still carries a melting cap.
    const snowyFace = 'vSnowY > snowY - 64.0 || (lifeSeason >= 7.5 && lifeSeason <= 8.5)' +
      (caps ? ' || wxCaps > 0.0' : '')
    const lo = upMin.toFixed(2)
    const hi = (upMin + 0.15).toFixed(2)
    sh.fragmentShader = (caps ? 'uniform float wxCaps;\n' : '') + 'uniform float snowY;\nuniform float lifeSeason;\nvarying float vSnowY;\nvarying float vSnowN;\nvarying vec2 vSnowW;\n' +
      'float snHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n' +
      'float snNoise(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(snHash(i), snHash(i + vec2(1.0, 0.0)), f.x), mix(snHash(i + vec2(0.0, 1.0)), snHash(i + vec2(1.0, 1.0)), f.x), f.y); }\n' +
      sh.fragmentShader.replace(
        '#include <color_fragment>',
        // Snow loads the up-facing faces above the snow line in clumps (a little green shows through on
        // conifer tiers); in winter below the line a patchy frost whitens roofs and tiers instead
        '#include <color_fragment>\n' + (skipBare ? 'if (' + snowyFace + ') ' : '') + '{ float up = smoothstep(' + lo + ', ' + hi + ', vSnowN);\n' +
        'float clump = smoothstep(0.25, 0.6, snNoise(vSnowW * 0.35) * 0.7 + snNoise(vSnowW * 1.2) * 0.3);\n' +
        'float sn = ' + snowEdge + ' * up * mix(' + (upMin < 0.5 ? '0.7' : '1.0') + ', 1.0, clump);\n' +
        (caps ? 'float capUp = smoothstep(0.55, 0.75, vSnowN) * wxCaps * mix(0.6, 1.0, clump);\n' + (caps.mode === 'only' ? 'sn = capUp;\n' : 'sn = max(sn, capUp);\n') : '') +
        (caps?.mode === 'only' ? 'float winter = 0.0;\n' : 'float winter = step(7.5, lifeSeason) * step(lifeSeason, 8.5);\n') +
        'float frost = winter * up * (1.0 - sn) * mix(0.55, 1.0, smoothstep(0.3, 0.7, snNoise(vSnowW * 0.08))) * 0.5;\n' +
        'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.95, 0.99), sn * 0.94);\n' +
        'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.84, 0.88), frost); }',
      )
  }
  m.customProgramCacheKey = () => prevKey + '-snow3' + upMin + (caps ? '-caps' + caps.mode : '') + (skipBare ? '-skipBare' : '')
  return m
}

/**
 * Bare trees: per vertex aCrown (1 crown, 0 trunk, -1 limbs and twigs), per instance aBare.
 * A bare tree folds its crown into the trunk and unfolds its limbs; a tree in leaf folds the
 * limbs away. Live, so a season change repaints without a rebuild (tree-geometry.ts)
 */
export function bareCrowns<M extends THREE.MeshLambertMaterial>(m: M): M {
  m.userData.isFoliage = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'attribute float aCrown;\nattribute float aBare;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n{ float hide = aCrown > 0.5 ? aBare : (aCrown < -0.5 ? 1.0 - aBare : 0.0); transformed = mix(transformed, vec3(0.0, 0.4, 0.0), hide); }',
    )
  }
  m.customProgramCacheKey = () => prevKey + '-bare'
  return m
}

/** The shadow pass of bareCrowns: a bare tree casts its limbs' shadow, not its summer crown's */
export function bareDepth(): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute float aCrown;\nattribute float aBare;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n{ float hide = aCrown > 0.5 ? aBare : (aCrown < -0.5 ? 1.0 - aBare : 0.0); transformed = mix(transformed, vec3(0.0, 0.4, 0.0), hide); }',
    )
  }
  m.customProgramCacheKey = () => 'bare-depth'
  return m
}

/** The living world's clock (seconds) and the season bit shown (lib/world3d/life.ts SEASON_BIT), shared by every animated material */
// Clock faces follow the rider's device time even when the ride is paused.
const zoneSeconds = new Date().getTimezoneOffset() * 60
export const LIFE_UNIFORMS = { dialSeconds: { get value() { return (Date.now() / 1000 - zoneSeconds) % 43200 } }, lifeTime: { value: 0 }, lifeSeason: { value: 2 } }

/** The wind's direction in x-z (flags fly and smoke drifts downwind) */
export const WIND_DIR = new THREE.Vector2(0.8, 0.6)

/**
 * The live wind for the swaying plants and crowns: its direction (x-z, unit) and strength
 * (1 = today's breeze; real weather sets both, world-scene setWind). Water ripples and the
 * cloud drift read the same direction
 */
export const WIND_UNIFORMS = { windDir: { value: WIND_DIR.clone().normalize() }, windK: { value: 1 } }

/**
 * Wind sway in the vertex shader: grass tufts, flowers ('plant': the whole item bends from its
 * foot) and tree crowns ('tree': crown and limb vertices only, after bareCrowns). The offset is
 * in world space (a gust rolls across the land), quadratic in height so feet stay planted
 */
export function windy<M extends THREE.MeshLambertMaterial | THREE.MeshDepthMaterial>(m: M, amp: number, mode: 'plant' | 'tree' | 'card' | 'stand'): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  const legacy = engineDebug().weather2Off
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.lifeTime = LIFE_UNIFORMS.lifeTime
    sh.uniforms.windDir = WIND_UNIFORMS.windDir
    sh.uniforms.windK = WIND_UNIFORMS.windK
    if (!legacy && (mode === 'stand' || mode === 'tree')) {
      // Tint the exported white crown faces only. The sun catches the
      // upper pads, while the underside receives a quieter sky fill.
      // No new attributes or samplers, including on the silhouette pass.
      sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
        #if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)
        {
          float leaf = step(.98, min(color.r, min(color.g, color.b)));
          float cap = smoothstep(-.23,.84, normal.y);
          vec3 dye = mix(vec3(.77,.85,.98),vec3(1.24,1.12,.91),cap);
          float speck = .5 - abs(fract(dot(position,vec3(.33,.51,.27))) - .5);
          vColor.rgb *= mix(vec3(1.), dye * (.94 + speck*.25), leaf);
        }
        #endif
        #include <project_vertex>`)
    }
    const gate = mode === 'tree' ? 'float wk = abs(aCrown) > 0.5 ? 1.0 : 0.0;' : 'float wk = 1.0;'
    // 'card' (World v2 tree cards, merged world-space meshes): the height above the foot is a vertex attribute, the gust phase reads the model matrix
    const head = 'uniform float lifeTime;\nuniform vec2 windDir;\nuniform float windK;\n' + (mode === 'card' ? 'attribute float aSway;\n' : '')
    const ww0 = mode === 'card' ? 'vec4 ww = modelMatrix * vec4(transformed, 1.0);\n' : 'vec4 ww = vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nww = instanceMatrix * ww;\n#endif\n'
    const hh = mode === 'card' ? 'aSway' : 'transformed.y'
    sh.vertexShader = head + sh.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n{ ' + gate + ' ' + ww0 +
      'float wh = min(max(' + hh + ', 0.0), 12.0); float gust = sin(lifeTime * 1.3 ' + (mode === 'stand' ? '- dot(ww.xz, windDir) * .056' : '+ ww.x * 0.045 + ww.z * 0.035') + ') * 0.6 + 0.4;\n' +
      'float sw = (sin(lifeTime * (1.4 + 0.7 * windK) + ww.x * 0.31 + ww.z * 0.23) * 0.6 + gust) * ' + amp.toFixed(4) + ' * windK * wh * wh * wk;\n' +
      'vec3 wo = vec3(windDir.x * sw, 0.0, windDir.y * sw);\n#ifdef USE_INSTANCING\nwo = inverse(mat3(instanceMatrix)) * wo;\n#endif\ntransformed += wo; }',
    )
  }
  m.customProgramCacheKey = () => prevKey + (legacy ? '-wind' : '-wind2') + mode + amp
  return m
}

/**
 * Instance colour on the white parts only (flower heads, crowns, vine leaves): stems, trunks
 * and posts keep their own vertex colour whatever the season paints
 */
export function tintWhiteOnly<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = sh.vertexShader.replace('#include <color_vertex>', THREE.ShaderChunk.color_vertex.replace('vColor.rgb *= instanceColor.rgb;', 'vColor.rgb *= mix(vec3(1.0), instanceColor.rgb, step(0.98, min(color.r, min(color.g, color.b))));'))
  }
  m.customProgramCacheKey = () => prevKey + '-tintw'
  return m
}

/** The first directional light (the sun) in view space, and its colour × intensity; the hemisphere's sky colour */
const SUN_GLSL = `
#if NUM_DIR_LIGHTS > 0
vec3 rpSunV = directionalLights[0].direction; vec3 rpSunC = directionalLights[0].color;
#else
vec3 rpSunV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz); vec3 rpSunC = vec3(1.0);
#endif
#if NUM_HEMI_LIGHTS > 0
vec3 rpSkyC = hemisphereLights[0].skyColor;
#else
vec3 rpSkyC = vec3(0.8, 0.9, 1.0);
#endif
vec3 rpUpV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
vec3 rpFlatN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)) + vec3(0.0, 1e-12, 0.0));
`

/**
 * Faceted cumulus like the reference: sun-lit tops, flat cool-grey undersides (the sky's own
 * colour, so every time of day tints them), and a bright rim on the sun side when the sun is low
 * behind them (golden hour, dawn, dusk)
 */
export function cloudy<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'varying vec3 vBillow;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvBillow = position;',
    )
    sh.fragmentShader = 'varying vec3 vBillow;\n' + sh.fragmentShader.replace(
      '#include <fog_fragment>',
      `{
        ${SUN_GLSL}
        // Broad sky bounce under the shelf, ivory-lit edges on the crowns.
        // Keep the hue of the actual light through storms and twilight.
        float up = dot(rpFlatN, rpUpV);
        float toward = dot(rpFlatN, rpSunV);
        float height = vBillow.y + dot(vBillow.xz, vec2(.09, -.12));
        float crown = smoothstep(-.12, .66, height + toward * .19);
        float underside = 1. - smoothstep(-.86, .08, up);
        vec3 ambient = rpSkyC / max(max(rpSkyC.r, rpSkyC.g), max(rpSkyC.b, .001));
        vec3 shade = mix(vec3(.39,.46,.60), ambient * .62, .45)
          * clamp(dot(rpSkyC, vec3(.3)), .22, 1.);
        vec3 light = gl_FragColor.rgb * vec3(1.04, 1., .94);
        gl_FragColor.rgb = mix(shade, light, (.34 + .66 * crown) * (1. - .86 * underside));
        vec3 toCam = normalize(vViewPosition);
        float edge = 1. - min(1., abs(dot(rpFlatN, toCam)));
        float back = max(dot(-toCam, rpSunV), 0.);
        float low = 1. - smoothstep(.15, .55, dot(rpSunV, rpUpV));
        gl_FragColor.rgb += rpSunC * edge * edge * (.055 + .32 * low * back * back)
          * smoothstep(-.12, .16, height) * (1. - underside);
      }
      #include <fog_fragment>`,
    )
  }
  m.customProgramCacheKey = () => prevKey + '-billow'
  return m
}

/**
 * Riders (ours and the ambient ones): light kit glows a little when the sun is behind it, like a
 * thin jersey against the light, plus a soft rim so the rider pops off the road at every light.
 * Only light vertex colours (luma > 0.55) get the glow: shorts, tyres and skin stay put
 */
export function riderSheen<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <fog_fragment>',
      '{\n' + SUN_GLSL +
      'vec3 toCam = normalize(vViewPosition);\n' +
      'float lightKit = smoothstep(0.45, 0.7, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722)));\n' +
      'float back = pow(max(dot(-toCam, rpSunV), 0.0), 3.0);\n' +
      'float edge = pow(1.0 - abs(dot(rpFlatN, toCam)), 2.0);\n' +
      'gl_FragColor.rgb += rpSunC * diffuseColor.rgb * lightKit * (back * 0.22 + back * edge * 0.3);\n' +
      'float rimE = pow(1.0 - abs(dot(rpFlatN, toCam)), 3.0);\n' +
      'gl_FragColor.rgb += (rpSkyC * 0.12 + rpSunC * 0.05) * edge * 0.6 + (rpSkyC * 0.22 + rpSunC * 0.1) * rimE; }\n#include <fog_fragment>',
    )
  }
  m.customProgramCacheKey = () => prevKey + '-sheen'
  return m
}

/**
 * Village houses, toward the reference: walls read warm with a stone/plaster grain by value,
 * half-timber beams contrast, roof facets each catch their own light, and windows (the glass
 * vertex colour) reflect a little sky by day and glow warm at dusk and dawn, some lit, some not.
 * Material only: no geometry
 */
export function village<M extends THREE.MeshLambertMaterial>(m: M): M {
  m.userData.isVillage = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uStyleMode = FX.styleMode
    sh.uniforms.uTexArch = FX.texArch
    sh.vertexShader = 'varying vec3 vVilW;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvVilW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    sh.fragmentShader = '#ifndef RP_USTYLE\n#define RP_USTYLE\nuniform float uStyleMode;\n#endif\nuniform sampler2D uTexArch;\nvarying vec3 vVilW;\nfloat vilHash(vec3 p){ return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }\n' + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
float vilLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
float vilGlass = step(diffuseColor.r * 1.6, diffuseColor.b) * (1.0 - smoothstep(0.05, 0.08, vilLum));
float vilBumpH = 0.5;
{
  vec3 wn = normalize(cross(dFdx(vVilW), dFdy(vVilW)) + vec3(0.0, 1e-12, 0.0));
  float wall = 1.0 - smoothstep(0.25, 0.45, abs(wn.y));
  float roof = smoothstep(0.25, 0.45, abs(wn.y)) * (1.0 - smoothstep(0.9, 0.98, abs(wn.y)));
  // Walls & coastal stonework: procedural stucco / dressed ashlar stone blocks + painted plaster contrast
  vec2 wp = vec2(dot(vVilW.xz, vec2(wn.z, -wn.x)), vVilW.y);
  vec2 blk = floor(vec2(wp.x * 2.2 + floor(wp.y * 3.0) * 0.5, wp.y * 3.0));
  float grain = vilHash(vec3(blk, 1.0)) - 0.5;
  vec4 txWall = texture2D(uTexArch, wp * 0.24);
  vec4 txRoof = texture2D(uTexArch, vec2((vVilW.x * wn.z - vVilW.z * wn.x) * 0.36, vVilW.y * 0.48));
  vilBumpH = mix(txWall.a, txRoof.a, roof);
  vec3 c = diffuseColor.rgb;
  // Crisp dark window recesses and richer plaster/stone contrast so walls read sculptural at any altitude
  float windowRecess = 1.0 - wall * vilGlass * 0.26;
  c *= 1.0 + wall * (1.0 - vilGlass) * grain * 0.19 * smoothstep(0.12, 0.3, vilLum);
  {
    float wallTexStr = uStyleMode < 0.5 ? 0.56 : uStyleMode < 1.5 ? 0.36 : uStyleMode < 2.5 ? 0.28 : uStyleMode < 3.5 ? 0.10 : 0.24;
    c *= 1.0 + wall * (1.0 - vilGlass) * (txWall.r - 0.5) * wallTexStr * smoothstep(0.10, 0.32, vilLum);
    c += wall * (1.0 - vilGlass) * vec3(0.025, 0.015, -0.020) * (txWall.b - 0.5) * smoothstep(0.10, 0.32, vilLum);
    if (uStyleMode > 2.5 && uStyleMode < 3.5) {
      c = mix(c, c * vec3(1.05, 1.01, 0.92), wall * (1.0 - vilGlass) * 0.45);
    }
  }
  c *= mix(vec3(1.0), vec3(1.045, 1.01, 0.95), wall * (1.0 - vilGlass));
  c *= 1.0 - wall * (1.0 - smoothstep(0.04, 0.12, vilLum)) * (1.0 - vilGlass) * 0.22;
  c *= windowRecess;
  // Roofs: each facet its own value, plus true procedural Roman barrel-tile ribs & overlapping courses from uTexArch
  float rh = vilHash(floor(wn * 23.0)) - 0.5;
  c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.0 + roof * 0.18) * (1.0 + roof * rh * 0.14);
  if (roof > 0.05) {
    float tileStr = uStyleMode < 0.5 ? 0.82 : uStyleMode < 1.5 ? 0.28 : uStyleMode < 2.5 ? 0.36 : uStyleMode < 3.5 ? 0.24 : 0.36;
    c *= 1.0 + roof * (txRoof.g - 0.5) * tileStr;
  }
  diffuseColor.rgb = max(c, 0.0);
}`)
      .replace('#include <fog_fragment>', '{\n' + SUN_GLSL + `
  vec3 toCam = normalize(vViewPosition);
  float sunUp = (vec4(rpSunV, 0.0) * viewMatrix).y;
  float night = 1.0 - smoothstep(0.04, 0.22, sunUp);
  float vilDistK = 1.0 - smoothstep(90.0, 720.0, length(vViewPosition));
  float vilRelief = clamp((dFdx(vilBumpH) * 2.4 - dFdy(vilBumpH) * 2.4) * vilDistK, -0.28, 0.28);
  float vilReliefAmt = (uStyleMode > 2.5 && uStyleMode < 3.5) ? 0.20 : uStyleMode > 3.5 ? 0.48 : 0.45;
  if (uStyleMode > 0.5) gl_FragColor.rgb *= 1.0 + vilRelief * (1.0 - vilGlass) * vilReliefAmt;
  if (uStyleMode > 1.5 && uStyleMode < 2.5) {
    // Tabletop Diorama: matte velvet walls (never clipped white!), deep warm eave/plinth contact AO + sunlit clay roof sheen
    float dRoof = smoothstep(0.25, 0.45, abs(rpFlatN.y)) * (1.0 - smoothstep(0.9, 0.98, abs(rpFlatN.y)));
    float dWall = 1.0 - smoothstep(0.25, 0.45, abs(rpFlatN.y));
    float eavesBand = exp(-pow(fract(vVilW.y * 0.31) - 0.92, 2.0) * 48.0) * dWall;
    gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(0.84, 0.78, 0.70), dWall * (1.0 - vilGlass) * 0.28);
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(dot(gl_FragColor.rgb, vec3(0.3, 0.59, 0.11))) * vec3(1.22, 0.72, 0.46), dRoof * 0.24);
    gl_FragColor.rgb *= mix(vec3(1.0), vec3(0.50, 0.39, 0.31), eavesBand * 0.58);
    vec3 vilH = normalize(rpSunV + toCam);
    float roofSpec = pow(max(dot(rpFlatN, vilH), 0.0), 26.0) * dRoof * smoothstep(0.04, 0.38, dot(rpFlatN, rpSunV));
    gl_FragColor.rgb += vec3(1.0, 0.93, 0.78) * roofSpec * 0.42;
  }
  // A window's cell (one window bay ~3 m wide, one floor ~2.8 m high): lit or not, warm tint varies
  float cell = vilHash(floor(vVilW * vec3(0.32, 0.36, 0.32) + 0.5));
  float lit = step(0.45, cell) * smoothstep(.05 + .49 * cell, .48 + .5 * cell, night);
  vec3 warm = mix(vec3(1.0, 0.36, 0.07), vec3(1.0, 0.48, 0.14), fract(cell * 7.3));
  float graze = pow(1.0 - abs(dot(rpFlatN, toCam)), 2.0);
  float glassRef = uStyleMode > 3.5 ? 0.34 : 0.22;
  gl_FragColor.rgb += vilGlass * (rpSkyC * (0.06 + glassRef * graze) * (1.0 - night * 0.7) + warm * lit * 0.95);
}
#include <fog_fragment>`)
  }
  m.customProgramCacheKey = () => prevKey + '-village'
  return m
}

/** The 3-band toon ramp */
export function makeGradientMap(): THREE.DataTexture {
  const d = new Uint8Array([100, 100, 100, 255, 176, 176, 176, 255, 255, 255, 255, 255])
  const t = new THREE.DataTexture(d, 3, 1, THREE.RGBAFormat)
  t.minFilter = THREE.NearestFilter
  t.magFilter = THREE.NearestFilter
  t.generateMipmaps = false
  t.needsUpdate = true
  return t
}

/**
 * The world's surface material: clean flat-shaded low poly (faceted normals) under soft
 * daylight, the founder's reference. (The study's 3-band toon ramp is gone: makeGradientMap stays
 * for anything that wants it.)
 */
export function makeToon() {
  return (o: THREE.MeshLambertMaterialParameters, rim = false) => fx(new THREE.MeshLambertMaterial({ flatShading: true, ...o }), rim)
}

/** Inverted-hull ink outline (silhouettes only, as in the study) */
export function inkMat(color: string, w: number): THREE.MeshBasicMaterial {
  const m = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide })
  m.onBeforeCompile = (sh) => {
    sh.uniforms.hFog = FX.hFog
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = position + normal * ' + w.toFixed(4) + ';')
  }
  m.customProgramCacheKey = () => 'ink' + w + color
  return m
}

/** Gradient sky dome with the sun disc and glow (no texture) */
export function makeSky(sunDir: THREE.Vector3, L: Light = LIGHT, drawLast = false): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: { top: { value: L.top }, mid: { value: L.mid }, bot: { value: L.bot }, ramp: { value: new THREE.Vector2(...skyRamp(L.el)) }, sunDir: { value: sunDir }, sunCol: { value: C('#fff1d0').lerp(L.sun, 0.3) } },
    // At far depth the opaque landscape rejects hidden sky pixels before
    // running the atmosphere shader. The projected sky direction is unchanged.
    vertexShader: `varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); ${drawLast ? 'gl_Position.z = gl_Position.w;' : ''}}`,
    fragmentShader: 'uniform vec3 top; uniform vec3 mid; uniform vec3 bot; uniform vec2 ramp; uniform vec3 sunDir; uniform vec3 sunCol; varying vec3 vD;\nvoid main(){ vec3 d=normalize(vD); float h=d.y; vec3 c=mix(bot,mid,smoothstep(-0.02,0.16,h)); c=mix(c,top,smoothstep(ramp.x,ramp.y,h)); float s=max(dot(d,normalize(sunDir)),0.0); c+=sunCol*(smoothstep(0.9992,0.9995,s)*1.0+pow(s,40.0)*0.35+pow(s,5.0)*0.12); gl_FragColor=vec4(c,1.0);\n#include <colorspace_fragment>\n}',
  })
  const sky = new THREE.Mesh(new THREE.SphereGeometry(30000, 32, 16), mat)
  sky.renderOrder = drawLast ? 0.25 : -1
  sky.frustumCulled = false
  return sky
}

export function makeSunGlow(L: Light = LIGHT): THREE.Sprite {
  const cv = document.createElement('canvas')
  cv.width = cv.height = 128
  const g = cv.getContext('2d')
  if (g) {
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64)
    gr.addColorStop(0, 'rgba(255,255,255,0.9)')
    gr.addColorStop(0.25, 'rgba(255,255,255,0.35)')
    gr.addColorStop(1, 'rgba(255,255,255,0)')
    g.fillStyle = gr
    g.fillRect(0, 0, 128, 128)
  }
  const tex = new THREE.CanvasTexture(cv)
  tex.colorSpace = THREE.SRGBColorSpace
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false }))
  glow.material.color.copy(L.sun).multiplyScalar(0.55)
  glow.scale.set(7000, 7000, 1)
  return glow
}

/** Small deterministic value noise in [-1, 1] (colour variation, snow line jitter) */
export function vnoise(x: number, z: number): number {
  const xi = Math.floor(x)
  const zi = Math.floor(z)
  const fx0 = x - xi
  const fz0 = z - zi
  const h = (a: number, b: number) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
    return (s - Math.floor(s)) * 2 - 1
  }
  const u = fx0 * fx0 * (3 - 2 * fx0)
  const v = fz0 * fz0 * (3 - 2 * fz0)
  const a = h(xi, zi) + (h(xi + 1, zi) - h(xi, zi)) * u
  const b = h(xi, zi + 1) + (h(xi + 1, zi + 1) - h(xi, zi + 1)) * u
  return a + (b - a) * v
}

/**
 * Where the sky's zenith blue starts and is full (heights of the view ray): by day it comes down
 * to the upper frame (the founder's reference: a deep blue over pale horizon haze); dawn and dusk
 * keep their long warm gradient
 */
export function skyRamp(elDeg: number): [number, number] {
  const day = smoothstep(10, 25, elDeg)
  return [0.16 - 0.04 * day, 0.7 - 0.22 * day]
}

export function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Seeded pseudo-random numbers (Park-Miller), so a route always builds the same world */
export function seeded(seed: number): () => number {
  let s = Math.max(1, Math.floor(Math.abs(seed)) % 2147483646)
  return () => (s = (s * 16807) % 2147483647) / 2147483647
}

/**
 * World v2 level-of-detail cross-fade (P16): a per-instance `aFade` screen-door. A value in 0..1 draws the share of pixels whose
 * interleaved-gradient noise is below it (the near geometry of a fading tree), a value in -2..-1 draws the rest (the far one,
 * `aFade = share - 2`), so near + far cover every pixel exactly once and a tree changes geometry without a pop. 1 is opaque.
 * The shadow pass is not faded (both shapes cast the same shadow)
 */
export function lodFade<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'attribute float aFade;\nvarying float vLodFade;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvLodFade = aFade;')
    sh.fragmentShader = 'varying float vLodFade;\n' + sh.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      '#include <clipping_planes_fragment>\n{ float lodN = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\n' +
      'if (vLodFade >= 0.0 ? (vLodFade < 1.0 && lodN >= vLodFade) : (lodN < vLodFade + 2.0)) discard; }',
    )
  }
  m.customProgramCacheKey = () => prevKey + '-lodfade'
  return m
}
