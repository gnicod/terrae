// World v2 S16 wind across the land: slow gouache value waves (+-3.8 %) rolling downwind across open meadows, pastures,
// garrigue and crop fields in step with the tree and flower gusts (LIFE_UNIFORMS.lifeTime, WIND_UNIFORMS.windDir / windK).
//
// Zero on roads, steep rock facets, snow/pale scree, and calmed on mown verges and dense forest floors. Fades smoothly
// between 180 m and 520 m so far hillsides never shimmer. 0 draw calls, 0 triangles, 0 textures, ~14 ALU.
// EngineDebug.windWavesOff (?w3dwind=off) disables the field waves.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import { LIFE_UNIFORMS, WIND_UNIFORMS } from '../shared-scene/gouache'
import { GROUND_DETAIL } from './ground-detail'

/** Wave amplitude on open meadow / crop facets (+-3.8 % value) */
export const WIND_WAVE_AMP = 0.038
/** Distance fade (metres): full near the rider, gone before far facets shrink to a few pixels */
export const WIND_FADE_M: readonly [number, number] = [180, 520]

export const windWavesOff = (): boolean => engineDebug().windWavesOff

const clamp01 = (v: number) => Math.max(0, Math.min(1, v))
const sstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

export interface WindWaveSample {
  x: number
  z: number
  time: number
  windX: number
  windZ: number
  windK: number
  luma: number
  normalY: number
  wood: number
  mown: number
  distM: number
}

/** Pure JS mirror of the shader's value multiplier (1 +- WIND_WAVE_AMP) for unit tests */
export function windWaveMultiplier(s: WindWaveSample): number {
  const wl = Math.hypot(s.windX, s.windZ)
  if (wl < 1e-5 || s.windK <= 0) return 1
  const wx = s.windX / wl
  const wz = s.windZ / wl
  const along = s.x * wx + s.z * wz
  const across = -s.x * wz + s.z * wx
  const bend = Math.sin(across * 0.092 + s.time * 0.45) * 6.5
  const speed = 4.2 + 2.4 * s.windK
  const w1 = Math.sin((along + bend - s.time * speed) * 0.1428)
  const w2 = Math.sin((along * 1.85 - bend * 0.6 - s.time * speed * 1.28) * 0.1428)
  const gust = 0.55 + 0.45 * Math.sin(s.time * 1.3 + s.x * 0.045 + s.z * 0.035)
  const wave = (0.68 * w1 + 0.32 * w2) * gust

  const veg = (1 - sstep(0.55, 0.74, s.luma)) * (1 - 0.85 * clamp01(s.wood)) * (1 - 0.7 * clamp01(s.mown))
  const flat = sstep(0.76, 0.9, s.normalY)
  const near = 1 - sstep(WIND_FADE_M[0], WIND_FADE_M[1], s.distM)
  const strength = Math.min(1.6, s.windK) * veg * flat * near
  return 1 + WIND_WAVE_AMP * wave * strength
}

const f = (n: number) => n.toFixed(4)

/** Attach rolling gouache wind waves to a near-terrain Lambert material (uses CPU-snapped gdOrigin, never gdNoise) */
export function withWindWaves<M extends THREE.MeshLambertMaterial>(m: M): M {
  if (windWavesOff()) return m
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.lifeTime = LIFE_UNIFORMS.lifeTime
    sh.uniforms.windDir = WIND_UNIFORMS.windDir
    sh.uniforms.windK = WIND_UNIFORMS.windK
    if (!sh.uniforms.gdOrigin) sh.uniforms.gdOrigin = GROUND_DETAIL.gdOrigin
    const needOriginDecl = !sh.vertexShader.includes('uniform vec2 gdOrigin;')
    sh.vertexShader = `${needOriginDecl ? 'uniform vec2 gdOrigin;\n' : ''}varying vec2 vWindXZ;\n` + sh.vertexShader.replace(
      '#include <fog_vertex>',
      '#include <fog_vertex>\nvWindXZ = (modelMatrix * vec4(transformed, 1.0)).xz - gdOrigin;',
    )
    sh.fragmentShader =
      'uniform float lifeTime;\nuniform vec2 windDir;\nuniform float windK;\nvarying vec2 vWindXZ;\n' +
      sh.fragmentShader.replace(
        'diffuseColor.rgb = max(c, vec3(0.0));',
        `{
  float wwK = min(1.6, max(windK, 0.0));
  float wwNear = 1.0 - smoothstep(${f(WIND_FADE_M[0])}, ${f(WIND_FADE_M[1])}, length(vViewPosition));
  if (wwK > 0.01 && wwNear > 0.005) {
    vec2 wwD = normalize(windDir + vec2(1e-6, 0.0));
    float wwAlong = dot(vWindXZ, wwD);
    float wwAcross = dot(vWindXZ, vec2(-wwD.y, wwD.x));
    float wwBend = sin(wwAcross * 0.092 + lifeTime * 0.45) * 6.5;
    float wwSpd = 4.2 + 2.4 * windK;
    float ww1 = sin((wwAlong + wwBend - lifeTime * wwSpd) * 0.1428);
    float ww2 = sin((wwAlong * 1.85 - wwBend * 0.6 - lifeTime * wwSpd * 1.28) * 0.1428);
    float wwGust = 0.55 + 0.45 * sin(lifeTime * 1.3 + vWindXZ.x * 0.045 + vWindXZ.y * 0.035);
    float wwFlat = smoothstep(0.76, 0.9, gny);
    float wwVeg = (1.0 - smoothstep(0.55, 0.74, lum0)) * (1.0 - 0.85 * gwd) * (1.0 - 0.7 * gm);
    float wwWave = (0.68 * ww1 + 0.32 * ww2) * wwGust * wwK * wwVeg * wwFlat * wwNear;
    c *= 1.0 + ${f(WIND_WAVE_AMP)} * wwWave;
  }
}
  diffuseColor.rgb = max(c, vec3(0.0));`,
      )
  }
  m.customProgramCacheKey = () => prevKey + '|wwave'
  return m
}
