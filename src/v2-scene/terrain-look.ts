// World v2 terrain shading (P3): v1's ground look on v2's terrain materials.
//
// v1 draws its ground as `toon({ vertexColors: true })`, which is a Lambert material with flatShading: every triangle takes its
// own face normal, so hills read cut, and `facetted()` adds a small light/dark hash per face on top. v2 drew smooth Lambert with
// baked AO only, which is the airbrushed look the founder saw. This puts the same pieces on the v2 materials, extracted by import,
// not forked: facets, rock strata (soft bands on every tier, full beds on Epic) and the alpenglow.
import { paintedRelief } from './painted-relief'
import { rangeAir } from '../shared-scene/range-air'
import { mountainLight } from '../shared-scene/mountain-light'
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import { withBakedAO } from '../shared-scene/baked-ao'
import { withAlpenglow } from '../shared-scene/alpenglow'
import { strataGround } from '../shared-scene/epic-scene'
import { safeNormals } from '../shared-scene/horizon-material'
import { withStrataLite } from '../shared-scene/rock-strata'
import { facetted } from '../shared-scene/world-chunk'
import { wrapRamp } from './gouache-air'
import { withWindWaves } from './wind-waves'
import { CREASE_VALUE, PAPER_FACETS, paperFacetsGLSL } from './paper-facets'
import { VALUE_MAX, VALUE_MIN, DRIFT, GROUND_DETAIL, HUE_VALUE, HUE_W, MOWN_CALM_PATCH, MOWN_CALM_SPECKLE, MOWN_LIFT, groundNoiseTexture, NOISE_CELLS, NOISE_STORE, PATCH_AMP, PATCH_W, ROT_B, ROT_C, SPECKLE_AMP, SPECKLE_FADE_M, SPECKLE_W, TILE_PATCH_A, TILE_PATCH_B, TILE_SPECKLE, WOOD_CLUMP, WOOD_DARK, WOOD_GREY } from './ground-detail'

/**
 * The world position of a fragment as `vPaintW` (v1's paintedGround provides it; the strata read it). Adds the varying only when
 * the material does not carry it yet, so it goes on a painted or a plain terrain alike
 */
export function withWorldPos<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (sh.vertexShader.includes('vPaintW')) return
    sh.vertexShader = 'varying vec3 vPaintW;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvPaintW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    sh.fragmentShader = 'varying vec3 vPaintW;\n' + sh.fragmentShader
  }
  m.customProgramCacheKey = () => prevKey + '|wpos'
  return m
}

/**
 * GP1 soft shading (EngineDebug.softShade): the lit normal leans from the facet's own normal to the mesh's smooth vertex normal with
 * the view distance, SOFT_SHADE_M[0] to [1], at most SOFT_SHADE_MAX of the way. Near ground keeps its Painted Facets; a range
 * kilometres away from a plane reads as one modelled mountain, not as a field of flat cuts. Colours (rock facets, strata) stay
 * on the facet normal: only the light changes
 */
export const SOFT_SHADE_M: readonly [number, number] = [250, 2500]
export const SOFT_SHADE_MAX = 0.85
export function softShade<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (!sh.vertexShader.includes('#include <normal_vertex>') || !sh.fragmentShader.includes('#include <normal_fragment_maps>')) return
    sh.vertexShader = 'varying vec3 vSoftN;\n' + sh.vertexShader.replace('#include <normal_vertex>', '#include <normal_vertex>\nvSoftN = transformedNormal;')
    sh.fragmentShader = 'varying vec3 vSoftN;\n' + sh.fragmentShader.replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
{
  float softK = ${SOFT_SHADE_MAX.toFixed(3)} * smoothstep(${SOFT_SHADE_M[0].toFixed(1)}, ${SOFT_SHADE_M[1].toFixed(1)}, length(vViewPosition));
  vec3 softN = normalize(vSoftN);
  if (softK > 0.0 && dot(softN, normal) > 0.0) normal = normalize(mix(normal, softN, softK));
}`,
    )
  }
  m.customProgramCacheKey = () => prevKey + '|soft'
  return m
}

/** The soft shading on when the switch is (EngineDebug.softShade), else the material as it was */
const maybeSoft = <M extends THREE.Material>(m: M): M => (engineDebug().softShade ? softShade(m) : m)

/** Flat shading plus the face hash and the NaN-safe normalize (grazing far triangles): v1's toon + facetted + safeNormals */
export function facetTerrain<M extends THREE.MeshLambertMaterial>(m: M): M {
  m.flatShading = true
  return maybeSoft(safeNormals(facetted(m)))
}

/** ?w3dfacets=off with the dev hooks (w3ddev, or a dev build): the ground is shaded as before PF2 (one URL param for a before/after pair) */
export function facetsOff(): boolean {
  return engineDebug().facetsOff
}

/**
 * PF2 Paper Facets for the near ground (paper-facets.ts): flat shading, the NaN-safe normalize, then after the face normal is known the
 * lattice normal, the +-3 % facet tone and the rock facets. Replaces facetted()'s view-space hash (which swam with the camera)
 */
export function paperTerrain<M extends THREE.MeshLambertMaterial>(m: M, rock = true): M {
  m.flatShading = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, PAPER_FACETS)
    const hasVertN = sh.vertexShader.includes('#include <normal_vertex>')
    if (hasVertN) {
      sh.vertexShader = 'varying vec3 vPfSmoothN;\n' + sh.vertexShader.replace('#include <normal_vertex>', '#include <normal_vertex>\nvPfSmoothN = transformedNormal;')
    }
    const smoothPre = hasVertN
      ? '{ if (pfFacet < 0.999 && dot(vPfSmoothN, vPfSmoothN) > 1e-6) { vec3 pfSm = normalize(vPfSmoothN); if (dot(pfSm, normal) > -0.2) normal = normalize(mix(pfSm, normal, pfFacet)); } }\n'
      : ''
    sh.fragmentShader = `${hasVertN ? 'varying vec3 vPfSmoothN;\n' : ''}uniform vec3 pfRock;\nuniform float pfFacet;\n` + sh.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + smoothPre + paperFacetsGLSL(rock))
  }
  m.customProgramCacheKey = () => prevKey + (rock ? '|pf2r' : '|pf2')
  return maybeSoft(safeNormals(m))
}

/** ?w3dshade=off with the dev hooks on (w3ddev, or a dev build) */
function shadeOff(): boolean {
  return engineDebug().shadeOff
}

/**
 * The ground detail mode. 'flat' is the default (L1k): slope tint, a solid lighter mown strip and the forest-floor colour, all rule
 * based, no noise texture. 'noise' (?w3dground=noise with the dev hooks) turns the rejected L1/L1b/L1c noise back on for a dev
 * comparison. 'off' (?w3dground=off, or ?w3dshade=off) leaves the ground detail out altogether
 */
export type GroundDetailMode = 'off' | 'flat' | 'noise'
export function groundDetailMode(): GroundDetailMode {
  const ground = engineDebug().ground
  if (shadeOff() || ground === 'off') return 'off'
  if (ground === 'noise') return 'noise'
  return 'flat'
}

/** ?w3dground=off: only the ground detail is left out, so a render can isolate it. ?w3dshade=off takes it away too */
export function groundDetailOff(): boolean {
  return groundDetailMode() === 'off'
}

const f = (n: number) => n.toFixed(4)
const LUMA = 'vec3(0.2126, 0.7152, 0.0722)'
const lumaOf = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b
/** A tint as a multiplier that leaves the luma alone */
const tintMul = (r: number, g: number, b: number): string => {
  const l = lumaOf(r, g, b)
  return `vec3(${f(r / l)}, ${f(g / l)}, ${f(b / l)})`
}

export interface GroundDetailOpts {
  /** Dev only (?w3dground=noise): the L1/L1b/L1c noise patches, speckle, swathes and clumps. Default false: flat rule-based colour, no texture */
  noise?: boolean
  /** The fine speckle (0.3-1.5 m): medium tier and up */
  speckle: boolean
  /** Read the aMown vertex attribute (the mown band along the tarmac): the near cells only */
  mown: boolean
  /** Slope tint from the face normal (needs vPaintW: the near cells) */
  slope: boolean
  /** PF2: the mown strip is one solid step with a darker crease where it meets the verge (default: today's soft lift) */
  crease?: boolean
}

/**
 * The default fragment block (L1k): no texture read at all. Slope tint, the mown strip as a solid lift (aMown, vGd.z) and the forest
 * floor (aWood, vGw: darker, warmer, greyer). Every term is a rule on geometry or a flag, so it never reads as a texture
 */
export function groundFlatGLSL(o: GroundDetailOpts): string {
  const slope = o.slope ? `
  #ifdef RP_LITE_BEDS
    float gny = vSlBed.x;
  #else
    vec3 gn = cross(dFdx(vPaintW), dFdy(vPaintW));
    float gny = abs(gn.y) / max(length(gn), 1e-6);
  #endif
  float steep = 1.0 - smoothstep(0.66, 0.92, gny);
  float flatG = smoothstep(0.93, 0.99, gny);
  float gl2 = dot(c, ${LUMA});
  c = mix(c, vec3(gl2) * ${tintMul(0.95, 1.0, 1.08)}, 0.4 * steep * veg);
  c *= mix(vec3(1.0), ${tintMul(0.975, 1.03, 0.975)}, 0.8 * flatG * clamp((c.g - max(c.r, c.b)) * 10.0, 0.0, 1.0));` : ''
  return `{
  vec3 c = diffuseColor.rgb;
  float gm = vGd.z;
  float gwd = vGw;
  float lum0 = dot(c, ${LUMA});
  float veg = (1.0 - smoothstep(0.55, 0.8, lum0)) * (1.0 - 0.6 * gwd);
  ${o.crease ? `float gfw = max(fwidth(gm), 0.02);
  float gs = smoothstep(0.5 - gfw, 0.5 + gfw, gm);
  float gcr = (1.0 - smoothstep(0.0, 1.0, abs(gm - 0.5) / max(0.07, 1.5 * gfw))) * step(0.02, gm) * step(gm, 0.98);
  c *= clamp(1.0 - ${f(WOOD_DARK)} * gwd + ${f(MOWN_LIFT)} * gs, ${f(VALUE_MIN)}, ${f(VALUE_MAX)}) * (1.0 - ${f(1 - CREASE_VALUE)} * gcr);` : `c *= clamp(1.0 - ${f(WOOD_DARK)} * gwd + ${f(MOWN_LIFT)} * gm, ${f(VALUE_MIN)}, ${f(VALUE_MAX)});`}
  c = mix(c, vec3(dot(c, ${LUMA})) * ${tintMul(1.1, 0.98, 0.78)}, ${f(WOOD_GREY)} * gwd);${slope}
  diffuseColor.rgb = max(c, vec3(0.0));
}`
}

/** The noise fragment block (dev, ?w3dground=noise): patches (2.5-40 m), speckle (0.8-2 m, distance faded and band limited), hue drift, slope tint, mown band, forest floor */
export function groundDetailGLSL(o: GroundDetailOpts): string {
  const noise = (uv: string) => `(texture2D(gdNoise, ${uv}) - 0.5) * ${f(1 / NOISE_STORE)}`
  const rot = (r: readonly number[], v: string) => `vec2(${f(r[0])} * ${v}.x + ${f(r[1])} * ${v}.y, ${f(r[2])} * ${v}.x + ${f(r[3])} * ${v}.y)`
  // pixel footprint in metres (the coordinate is in metres): a cell fades out as it gets smaller than ~4 pixels (0.2-0.5 cells per pixel)
  const cellB = TILE_PATCH_B / NOISE_CELLS[3]
  const cellC = TILE_SPECKLE / NOISE_CELLS[3]
  const speckle = o.speckle ? `
  float gf = length(fwidth(gq));
  float gsp = (${f(SPECKLE_W[0])} * g2.a * (1.0 - smoothstep(0.2, 0.5, gf / ${f(cellB)})) + ${f(SPECKLE_W[1])} * g3.a * (1.0 - smoothstep(0.2, 0.5, gf / ${f(cellC)}))) * (0.8 + 0.2 * gp)
    * (1.0 - smoothstep(${f(SPECKLE_FADE_M[0])}, ${f(SPECKLE_FADE_M[1])}, length(vViewPosition)));` : `
  float gsp = 0.0;`
  const slope = o.slope ? `
  #ifdef RP_LITE_BEDS
    float gny = vSlBed.x;
  #else
    vec3 gn = cross(dFdx(vPaintW), dFdy(vPaintW));
    float gny = abs(gn.y) / max(length(gn), 1e-6);
  #endif
  float steep = 1.0 - smoothstep(0.66, 0.92, gny);
  float flatG = smoothstep(0.93, 0.99, gny);
  float gl2 = dot(c, ${LUMA});
  c = mix(c, vec3(gl2) * ${tintMul(0.95, 1.0, 1.08)}, 0.4 * steep * veg);
  c *= mix(vec3(1.0), ${tintMul(0.975, 1.03, 0.975)}, 0.8 * flatG * clamp((c.g - max(c.r, c.b)) * 10.0, 0.0, 1.0));` : ''
  const p = PATCH_W
  const h = HUE_W
  return `{
  vec3 c = diffuseColor.rgb;
  vec2 gq = vGd.xy;
  vec4 g1 = ${noise(`gq / ${f(TILE_PATCH_A)} + vec2(0.37, 0.61)`)};
  vec2 gb = ${rot(ROT_B, 'gq')};
  vec4 g2 = ${noise(`gb / ${f(TILE_PATCH_B)} + vec2(0.13, 0.71)`)};
  vec2 gc = ${rot(ROT_C, 'gq')} / ${f(TILE_SPECKLE)} + vec2(0.29, 0.83);
  vec4 g3 = ${noise('gc')};
  float gp = ${f(p[0])} * g1.r + ${f(p[1])} * g1.g + ${f(p[2])} * g1.b + ${f(p[3])} * g2.r + ${f(p[4])} * g2.g + ${f(p[5])} * g2.b + ${f(p[6])} * g3.r + ${f(p[7])} * g3.g + ${f(p[8])} * g3.b;
  float gh = ${f(h[0])} * g1.r + ${f(h[1])} * g2.r + ${f(h[2])} * g3.r;${speckle}
  float gm = vGd.z;
  float gwd = vGw;
  float calm = 1.0 - ${f(MOWN_CALM_PATCH)} * gm;
  float calmS = 1.0 - ${f(MOWN_CALM_SPECKLE)} * gm;
  float lum0 = dot(c, ${LUMA});
  float veg = (1.0 - smoothstep(0.55, 0.8, lum0)) * (1.0 - 0.6 * gwd);
  float gA = ${f(PATCH_AMP)} * (1.0 + ${f(WOOD_CLUMP)} * gwd);
  c *= clamp(exp(gA * gp * calm - 0.5 * gA * gA) + ${f(SPECKLE_AMP)} * gsp * calmS + ${f(HUE_VALUE)} * gh * (1.0 - gm) - ${f(WOOD_DARK)} * gwd + ${f(MOWN_LIFT)} * gm, ${f(VALUE_MIN)}, ${f(VALUE_MAX)});
  float gw = gh > 0.0 ? gh * (0.4 + 0.6 * gdDry) : -gh * (1.0 - 0.5 * gdDry);
  c *= mix(vec3(1.0), gh > 0.0 ? ${tintMul(1.0, 0.86, 0.52)} : ${tintMul(0.7, 0.95, 0.8)}, clamp(gw * ${f(DRIFT)} * calm * veg, 0.0, 0.5));
  c = mix(c, vec3(dot(c, ${LUMA})) * ${tintMul(1.1, 0.98, 0.78)}, ${f(WOOD_GREY)} * gwd);${slope}
  diffuseColor.rgb = max(c, vec3(0.0));
}`
}

/**
 * Ground detail (L1), on top of the ground look's colour: it modulates value and hue, it never replaces colour.
 * Two octaves from one tiling 128x128 noise texture: patches of 8-40 m (value +-6 %, a slight drift towards straw or moss by season)
 * and a speckle of 0.3-1.5 m (+-4 %) that fades out between 25 and 60 m and is band limited with fwidth. Steeper facets go a touch
 * cooler and greyer, flat green ground a touch greener, and a mown band along the tarmac (aMown) flattens the patches and lifts
 * the value. The noise coordinate is the world position minus a CPU-side origin (gdOrigin, snapped near the rider), computed in
 * the vertex shader, so no big world metre ever reaches a fragment float
 */
export function withGroundDetail<M extends THREE.MeshLambertMaterial>(m: M, o: GroundDetailOpts): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  if (!o.noise) {
    // L1k default: flat rule-based colour. No noise texture is created, no sampler or origin uniform is added
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r)
      sh.vertexShader = `varying vec3 vGd;\nvarying float vGw;\n${o.mown ? 'attribute float aMown;\nattribute float aWood;\n' : ''}` + sh.vertexShader.replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>\nvGd = vec3(0.0, 0.0, ${o.mown ? 'aMown' : '0.0'});\nvGw = ${o.mown ? 'aWood' : '0.0'};`,
      )
      sh.fragmentShader = 'varying vec3 vGd;\nvarying float vGw;\n' + sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + groundFlatGLSL(o))
    }
    m.customProgramCacheKey = () => `${prevKey}|gdflat${o.mown ? 'm' : ''}${o.slope ? 'o' : ''}${o.crease ? 'c' : ''}`
    return m
  }
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    GROUND_DETAIL.gdNoise.value ??= groundNoiseTexture()
    Object.assign(sh.uniforms, GROUND_DETAIL)
    sh.vertexShader = `uniform vec2 gdOrigin;\nvarying vec3 vGd;\nvarying float vGw;\n${o.mown ? 'attribute float aMown;\nattribute float aWood;\n' : ''}` + sh.vertexShader.replace(
      '#include <fog_vertex>',
      `#include <fog_vertex>\nvGd = vec3((modelMatrix * vec4(transformed, 1.0)).xz - gdOrigin, ${o.mown ? 'aMown' : '0.0'});\nvGw = ${o.mown ? 'aWood' : '0.0'};`,
    )
    sh.fragmentShader = 'uniform sampler2D gdNoise;\nuniform float gdDry;\nvarying vec3 vGd;\nvarying float vGw;\n' + sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + groundDetailGLSL(o))
  }
  m.customProgramCacheKey = () => `${prevKey}|gdn${o.speckle ? 's' : ''}${o.mown ? 'm' : ''}${o.slope ? 'o' : ''}`
  return m
}

/** The near cells' ground: strata (Epic: full beds, else interpolated beds), facets, baked AO and the alpenglow, in v1's order */
export function shadeTerrain<M extends THREE.MeshLambertMaterial>(m: M, strata: boolean, speckle = true, enhanced = false): M {
  // Dev A/B (w3ddev only): ?w3dshade=off draws the ground as before P3 (smooth Lambert, baked AO only)
  if (shadeOff()) return withBakedAO(m)
  m.userData.paintLand = true
  if (!engineDebug().mountOff) rangeAir(mountainLight(m))
  withWorldPos(m)
  // Use the virtual landscapes' smooth land and directional brushwork.
  // Keep the map's own cover colours, roads and seasonal snow underneath.
  if (engineDebug().paintedRelief && !groundDetailOff()) {
    const meadow = withGroundDetail(m, { noise: false, speckle: false, mown: true, slope: true, crease: true })
    return withAlpenglow(withBakedAO(wrapRamp(paintedRelief(withWindWaves(meadow), true, enhanced))))
  }
  const base = strata ? strataGround(m) : withStrataLite(m)
  const mode = groundDetailMode()
  // PF2: Paper Facets unless ?w3dfacets=off (dev): lattice normals, facet tone, rock facets and the mown crease
  const paper = !facetsOff()
  const detailed = mode === 'off' ? base : withWindWaves(withGroundDetail(base, { noise: mode === 'noise', speckle, mown: true, slope: true, crease: paper && mode === 'flat' }))
  return withAlpenglow(withBakedAO(wrapRamp(paper ? paperTerrain(detailed) : facetTerrain(detailed))))
}

/** Far facets fade out between these view distances (m): far triangles are a few pixels wide and the face hash would shimmer there */
export const FAR_FACET_FADE_M: readonly [number, number] = [1800, 5500]

/**
 * The far rings' ground: the same facets, fading with distance (facetted() reads RP_FACET as "this much of the pixel is clean":
 * here it is the distance fade, so far hills keep their flat light and lose the per-face hash)
 */
export function facetFar<M extends THREE.MeshLambertMaterial>(m: M): M {
  if (engineDebug().paintedRelief && !groundDetailOff()) return wrapRamp(paintedRelief(m))
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.fragmentShader = 'float rpFacet = 0.0;\n#define RP_FACET rpFacet\n' + sh.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>\nrpFacet = smoothstep(${FAR_FACET_FADE_M[0].toFixed(1)}, ${FAR_FACET_FADE_M[1].toFixed(1)}, length(vViewPosition));`,
    )
  }
  m.customProgramCacheKey = () => prevKey + '|farfade'
  // L1: macro patches only on the far ground, and only in the dev noise mode (the default far ground carries no ground detail)
  return wrapRamp(facetTerrain(groundDetailMode() === 'noise' ? withGroundDetail(m, { noise: true, speckle: false, mown: false, slope: false }) : m))
}
