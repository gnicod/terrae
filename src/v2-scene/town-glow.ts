// World v2 S5 item 5: the far town at night. The far city blocks (instanced boxes, cityMaterial) get warm lit walls by a per-block hash
// (about 60 % of the blocks show light, each at its own strength) on the one night amount; the roofs stay dark. The dome's horizon glow
// toward the town lives in sky-rig.ts (NIGHT_UNIFORMS.town). Off under ?w3dnight=off (the material is then today's, byte for byte).
import * as THREE from 'three'
import { nightOff } from './night-flag'
import { NIGHT_UNIFORMS } from './painted-night'

/** Share of far blocks with lit walls: a hash step at 1 - this */
export const TOWN_LIT_SHARE = 0.6

export function cityNight<M extends THREE.MeshLambertMaterial>(m: M): M {
  if (nightOff()) return m
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uNight = NIGHT_UNIFORMS.night
    sh.vertexShader = 'varying float vTownH;\nvarying float vTownWall;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
  vTownH = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898, 78.233))) * 43758.5453);
#else
  vTownH = 0.0;
#endif
  vTownWall = 1.0 - step(0.5, objectNormal.y);`,
    )
    sh.fragmentShader = 'uniform float uNight;\nvarying float vTownH;\nvarying float vTownWall;\n' + sh.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
  totalEmissiveRadiance += vec3(1.0, 0.55, 0.2) * (step(${(1 - TOWN_LIT_SHARE).toFixed(2)}, vTownH) * vTownWall * uNight * (0.28 + 0.5 * vTownH));`,
    )
  }
  m.customProgramCacheKey = () => prevKey + '|town-night'
  return m
}
