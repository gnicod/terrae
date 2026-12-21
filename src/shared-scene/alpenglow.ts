// Alpenglow (realism roadmap L5): around sunrise and sunset the high pale rock and the snow catch
// a salmon-pink lift while the valleys below are already in blue shade. A few lines in the
// terrain, far-layer and horizon shaders: pale ground (limestone, granite, snow: rock-look.ts),
// above about 1,000 m, facing the low sun, gets a warm indirect light. Zero at midday (the branch
// is skipped), under overcast and at night. No pass, no texture, every tier.

import * as THREE from 'three'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'

/** Shared by the terrain, the far layer and the horizon ring */
export const ALPENGLOW = {
  agK: { value: 0 },
  agCol: { value: new THREE.Color('#ff9a86') },
  agSun: { value: new THREE.Vector3(0, 1, 0) },
  // World heights where the glow starts and reaches full strength
  agY: { value: new THREE.Vector2(1e6, 1e6 + 1) },
}

/** Salmon-pink, never our course magenta: a coral that leans toward the low sun's own colour */
const GLOW = new THREE.Color('#ff9a86')

/**
 * How strong the glow is for a sun elevation (degrees): rises from 5° under the horizon, full
 * from 1° under to 4° over, gone by 12° (golden hour at 17° has none); `sky` is the weather's
 * cloud cover factor (1 clear .. 0 overcast)
 */
export function alpenglowStrength(elDeg: number, sky = 1): number {
  const s = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
  }
  return s(-5, -1, elDeg) * (1 - s(4, 12, elDeg)) * Math.max(0, Math.min(1, sky))
}

/**
 * Set the glow for a light: its strength from the sun's elevation, its colour toward the sun's,
 * the heights (absolute 1,000 to 1,900 m, never lower than 250 m over the route's lowest road)
 */
export function setAlpenglow(elDeg: number, sunCol: THREE.Color, sunDir: THREE.Vector3, baseAlt: number, floorY: number, sky = 1): void {
  ALPENGLOW.agK.value = alpenglowStrength(elDeg, sky)
  ALPENGLOW.agCol.value.copy(GLOW).lerp(sunCol, 0.25)
  ALPENGLOW.agSun.value.copy(sunDir)
  const from = Math.max(1000 - baseAlt, floorY + 250)
  ALPENGLOW.agY.value.set(from, from + 900)
}

/**
 * Add the glow to a lit material (any: it carries its own world position); `curved` for the far
 * layer and horizon ring (horizon-material.ts drops them by the Earth's curve: the glow reads the true height)
 */
export function withAlpenglow<M extends THREE.Material>(m: M, curved = false): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, ALPENGLOW)
    sh.vertexShader = 'varying vec3 vAgW;\n' + sh.vertexShader.replace(
      '#include <fog_vertex>',
      `#include <fog_vertex>
vAgW = (modelMatrix * vec4(transformed, 1.0)).xyz;${curved ? `
{ vec2 agD = vAgW.xz - cameraPosition.xz; vAgW.y += dot(agD, agD) / ${(2 * EARTH_R_REFRACTED_M).toFixed(1)}; }` : ''}`,
    )
    sh.fragmentShader = `varying vec3 vAgW;
uniform float agK;
uniform vec3 agCol;
uniform vec3 agSun;
uniform vec2 agY;
` + sh.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
if (agK > 0.0) {
  vec3 agN = normalize(cross(dFdx(vAgW), dFdy(vAgW)));
  // The low sun's side of the mountain, lifted a little so the glow wraps the crest
  vec3 agL = normalize(vec3(agSun.x, max(agSun.y, 0.0) + 0.2, agSun.z));
  float agFace = clamp(dot(agN, agL) * 1.3 + 0.1, 0.0, 1.0);
  float agPale = smoothstep(0.12, 0.4, dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114)));
  float agHigh = smoothstep(agY.x, agY.y, vAgW.y);
  reflectedLight.indirectDiffuse += diffuseColor.rgb * agCol * (agK * agPale * agHigh * agFace);
}`,
    )
  }
  m.customProgramCacheKey = () => prevKey + (curved ? '|agc' : '|ag')
  return m
}
