import type * as THREE from 'three'
import { FRONT_GLSL, RANGE_WEATHER } from './range-weather'

// The same elevation- and distance-dependent wash on near terrain and
// distant rings. No change to cloud decks, visibility or the sky itself.
// Interpolate along the ground, so camera turns do not move a haze band.
export function rangeAir<M extends THREE.Material>(m: M): M {
  const prior = m.onBeforeCompile
  const key = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prior.call(m, sh, r)
    const decl = '#ifdef USE_FOG\nvarying vec2 vRangeAir;\n#endif\n'
    Object.assign(sh.uniforms, RANGE_WEATHER)
    sh.vertexShader = FRONT_GLSL + decl + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
#ifdef USE_FOG
{
  float rangeM = length(mvPosition.xyz);
  float valley = 1.0 - smoothstep(-420., 680., (modelMatrix * vec4(position, 1.)).y - cameraPosition.y);
  float nearRange = smoothstep(460., 3400., rangeM);
  float outer = smoothstep(3800., 28000., rangeM);
  float horizon = smoothstep(26000., 80000., rangeM);
  vRangeAir.x = nearRange * (1.0 - horizon) * (.44 + .40 * valley);
  vec3 site = (modelMatrix * vec4(position,1.)).xyz;
  float basin = 1. - smoothstep(-180., 110., site.y - cameraPosition.y);
  float moisture = rangeState.x * (.32 + .62 * valley);
  // Narrow banks lie in the valleys. Keep mountain crests and the
  // near carriageway clear even when the air below is milky at dawn.
  float bank = rainBank(site.xz * .38);
  float mist = basin * rangeState.y * (.55 + .45 * rangeState.x) * (.78 + .98 * bank);
  float curtain = rangeState.z * rainBank(site.xz) * (.44 + .56 * valley);
  float layer = smoothstep(140.,1550.,rangeM) * (1. - horizon);
  vRangeAir.x += layer * (.36 * moisture + .42 * mist + .76 * curtain);
  // The valley inversion lives in the terrain pass so it cannot hide
  // a road crest or add another full screen alpha blend.
  float below = smoothstep(130.,540.,cameraPosition.y - site.y);
  float inversion = below * layer * (.08 + .56 * rangeState.x + .26 * rangeState.y) * (.55 + .45 * bank);
  vRangeAir.x += .68 * inversion;
  vRangeAir.y = min(1., outer + inversion);
  #ifdef USE_COLOR
    float dawn = rangeState.y * (1. - .83 * rangeState.x) * layer;
    vColor.rgb *= mix(vec3(1.), vec3(1.20,1.055,.91), dawn * (1. - basin));
    vColor.rgb *= 1. - .23 * curtain * layer;
  #endif
}
#endif`)
    sh.fragmentShader = decl + sh.fragmentShader.replace('#include <fog_fragment>', `#include <fog_fragment>
#ifdef USE_FOG
{
  // Preserve weather visibility and the horizon's natural colour.
  float veil = min(1.47, vRangeAir.x) * (.22 + .78 * smoothstep(2400., 9000., fogFar));
  vec3 airTint = mix(vec3(.32, .48, .70), vec3(.63, .77, .97), vRangeAir.y);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor * airTint, veil * (.44 + .28 * vRangeAir.y));
}
#endif`)
  }
  m.customProgramCacheKey = () => key + '|range-air'
  return m
}
