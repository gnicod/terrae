// LV3: one sea through the haze. The near cells' open sea is the unlit water shader (water-material.ts + water-v2.ts: the biome's deep
// tint mixed toward the mirrored sky by fresnel); the far R2 sea was a lit Lambert in a fixed blue, so where the near rings end a hard
// turquoise / dull-blue seam crossed the sea (seen from the plane at ~450 of 540 px). With far cities on, the far sea takes the near
// water's own open-sea colour (calm water: the normal straight up, no ripples or panes at that range) and keeps the far fog, which
// already meets the scene fog at the near rings' edge (patchFar, F5).
import * as THREE from 'three'
import { isWaterV2 } from './water-v2'

/** The near water's open-sea values, copied each time its light is pushed (create-world-v2.ts pushAir) */
export const FAR_SEA_UNIFORMS = {
  uSeaDeep: { value: new THREE.Color('#145c9e') },
  uSeaLow: { value: new THREE.Color('#9ec3dc') },
  uSeaMid: { value: new THREE.Color('#7fb0d8') },
  uSeaTop: { value: new THREE.Color('#5d93c8') },
  uSeaFres: { value: 0.8 },
}

const DEEP0 = new THREE.Color()

/**
 * Copy the open-sea colour of the v2 water (after setWaterV2). The sea class (index 0, amount 0) mixes the biome's deep tint in
 * twice: the class pipe's deep toward seaD, then the band's deep toward that by the same amount (water-v2.ts vertex patch)
 */
export function setFarSea(water: THREE.ShaderMaterial): void {
  if (!isWaterV2(water)) return
  const u = water.uniforms
  const a = u.seaAmt.value as number
  const wcD = (u.wcD.value as THREE.Color[])[0]
  DEEP0.copy(wcD).lerp(u.seaD.value as THREE.Color, a)
  FAR_SEA_UNIFORMS.uSeaDeep.value.copy(u.deep.value as THREE.Color).lerp(DEEP0, a)
  FAR_SEA_UNIFORMS.uSeaLow.value.copy(u.skyLow.value as THREE.Color)
  FAR_SEA_UNIFORMS.uSeaMid.value.copy(u.skyMid.value as THREE.Color)
  FAR_SEA_UNIFORMS.uSeaTop.value.copy(u.skyTop.value as THREE.Color)
  FAR_SEA_UNIFORMS.uSeaFres.value = u.fresAmt.value as number
}

const must = (src: string, from: string, to: string): string => {
  if (!src.includes(from)) throw new Error('far-sea: patch anchor missing: ' + from.slice(0, 40))
  return src.replace(from, to)
}

/** The open sea's colour at a world point in GLSL (needs FAR_SEA_PARS and FAR_SEA_UNIFORMS bound) */
export const FAR_SEA_PARS = 'uniform vec3 uSeaDeep;\nuniform vec3 uSeaLow;\nuniform vec3 uSeaMid;\nuniform vec3 uSeaTop;\nuniform float uSeaFres;\n'
export const FAR_SEA_FN = `vec3 rpFarSea(vec3 wp) {
  vec3 seaV = normalize(cameraPosition - wp);
  float seaFres = pow(1.0 - max(seaV.y, 0.0), 4.0);
  vec3 seaSky = mix(uSeaLow, uSeaMid, smoothstep(0.0, 0.3, seaV.y));
  seaSky = mix(seaSky, uSeaTop, smoothstep(0.4, 0.85, seaV.y));
  return mix(uSeaDeep, seaSky, clamp(0.04 + seaFres * uSeaFres * 0.55, 0.0, 0.38));
}
`

/** The far sea material drawn as the near open sea: unlit, the same deep tint, the same fresnel sky (v2 water's clamp), the far fog after */
export function withFarSea<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, FAR_SEA_UNIFORMS)
    sh.vertexShader = 'varying vec3 vSeaW;\n' + must(sh.vertexShader, '#include <project_vertex>', '#include <project_vertex>\nvSeaW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    sh.fragmentShader =
      'varying vec3 vSeaW;\n' + FAR_SEA_PARS + FAR_SEA_FN +
      must(sh.fragmentShader, '#include <opaque_fragment>', 'outgoingLight = rpFarSea(vSeaW);\n#include <opaque_fragment>')
  }
  m.customProgramCacheKey = () => `${prevKey}|far-sea`
  // The long view's layers ease through on the flat water instead of stepping (far-haze.ts SEA_LONG_EDGE)
  m.defines = { ...(m.defines ?? {}), RP_SEA_SOFT: '' }
  // The near water is unlit and never tone-mapped (its chunk list has no tonemapping_fragment)
  m.toneMapped = false
  return m
}
