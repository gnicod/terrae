// The far ground's material patch (the far layer and the horizon ring, lib/world3d/horizon.ts):
// the Earth's curve taken off in the vertex shader (exact for wherever the camera is). Far summits
// clear the haze through the scene's height-aware fog (gouache.ts FOG_HIGH_*).
import * as THREE from 'three'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'

/** The far ranges' tone (a factor on the fog colour), from where to where, how much */
const FAR_TONE = ['0.60', '0.67', '0.80']
const AP_FROM_M = 15000
const AP_TO_M = 55000
const AP_AMT = 0.5

export function horizonGround<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    // Far, grazing, sub-pixel triangles give flat-shading derivatives of zero: normalize(0) is NaN,
    // and one NaN pixel spreads into a black block through the bloom and FXAA passes (seen on the
    // laptop GPU at Pau km 3). Every normalize in these materials falls back to facing the camera
    sh.fragmentShader = `vec3 hzSafeNormalize(vec3 v) { float l = length(v); return l > 1e-12 ? v / l : vec3(0.0, 0.0, 1.0); }
vec2 hzSafeNormalize(vec2 v) { float l = length(v); return l > 1e-12 ? v / l : vec2(0.0, 1.0); }
#define normalize hzSafeNormalize
` + sh.fragmentShader
    sh.vertexShader = sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
{ vec2 hzD = (modelMatrix * vec4(transformed, 1.0)).xz - cameraPosition.xz; transformed.y -= dot(hzD, hzD) / ${(2 * EARTH_R_REFRACTED_M).toFixed(1)}; }`,
    )
    // Far ranges: past the chunks' reach, high ground converges on a blue-grey of the haze instead of
    // the pale sky, so a range 40-100 km out reads as a silhouette (low ground keeps the plain fog)
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <fog_fragment>',
      `#include <fog_fragment>
#ifdef USE_FOG
gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * vec3(${FAR_TONE.join(', ')}), smoothstep(${AP_FROM_M.toFixed(1)}, ${AP_TO_M.toFixed(1)}, vFD) * smoothstep(hFog.y + 400.0, hFog.y + 1600.0, vFH) * ${AP_AMT.toFixed(2)});
#endif`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|horizon`
  return m
}

/**
 * Only the NaN-safe normalize (see horizonGround): for the chunk terrain, whose flat-shading
 * derivatives can vanish on far, grazing triangles of the fine mesh
 */
export function safeNormals<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.fragmentShader = `vec3 hzSafeNormalize(vec3 v) { float l = length(v); return l > 1e-12 ? v / l : vec3(0.0, 0.0, 1.0); }
vec2 hzSafeNormalize(vec2 v) { float l = length(v); return l > 1e-12 ? v / l : vec2(0.0, 1.0); }
#define normalize hzSafeNormalize
` + sh.fragmentShader
  }
  m.customProgramCacheKey = () => `${prevKey}|safe-n`
  return m
}
