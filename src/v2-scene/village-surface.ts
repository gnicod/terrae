import type * as THREE from 'three'
import { getStyleTexturePack } from '../shared-scene/style-textures'

/** One shared mipmapped texture for plaster, dressed stone and tiled roofs.
 * Project each triangle along its own eaves in the vertex shader. Both LODs
 * use the same local metres so the material stays put as their windows swap. */
export function villageSurface(m: THREE.MeshLambertMaterial) {
  const compile = m.onBeforeCompile
  const key = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, renderer) => {
    compile.call(m, sh, renderer)
    sh.uniforms.villageArch = { value: getStyleTexturePack(0).arch }
    sh.vertexShader = 'varying vec4 vMasonry;\n' + sh.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
{
  float up = abs(normal.y);
  float tile = smoothstep(.25, .48, up);
  vec2 along = vec2(normal.z, -normal.x) * inversesqrt(max(.001, dot(normal.xz, normal.xz)));
  vec2 uv = vec2(dot(position.xz, along), position.y);
  uv *= mix(vec2(.26, .34), vec2(.37, .54), tile);
  float nearWeight = (1.0 - smoothstep(75.0, 220.0, -mvPosition.z)) * (1.0 - smoothstep(.93, .997, up));
  vMasonry = vec4(uv, tile, nearWeight);
}`)
    // The existing grid, glow, dusk lighting and fog all run after this wash.
    sh.fragmentShader = 'uniform sampler2D villageArch;\nvarying vec4 vMasonry;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
float archH = 0.0;
float archBump = 0.0;
{
  vec3 arch = texture2D(villageArch, vMasonry.xy).rgb - .5;
  float plaster = smoothstep(.08, .33, diffuseColor.g);
  float roofRib = sin(vMasonry.x * 16.0) * 0.5 + sin(vMasonry.y * 12.0 + 0.8) * 0.25;
  float tone = mix((arch.r * .62 + arch.b * .32) * plaster, arch.g * .95 + roofRib * .14, vMasonry.z);
  diffuseColor.rgb *= 1.0 + tone * vMasonry.w;
  vec3 roofTint = mix(vec3(.88, .84, .88), vec3(1.12, 1.03, .90), smoothstep(-.24, .24, arch.g));
  diffuseColor.rgb *= mix(vec3(1.0), roofTint, vMasonry.z * vMasonry.w);
  archH = mix(arch.r * .55 + arch.b * .35, roofRib * .65 + arch.g * .45, vMasonry.z);
  archBump = vMasonry.w * (0.45 + 0.55 * vMasonry.z);
}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (archBump > 0.01) {
  vec3 arDpx = dFdx(-vViewPosition);
  vec3 arDpy = dFdy(-vViewPosition);
  vec3 arR1 = cross(arDpy, normal);
  vec3 arR2 = cross(normal, arDpx);
  float arDet = dot(arDpx, arR1);
  if (abs(arDet) > 1e-8) {
    vec3 arGrad = sign(arDet) * (dFdx(archH) * arR1 + dFdy(archH) * arR2);
    float arGL = length(arGrad);
    if (arGL > 1e-6) {
      float arMax = abs(arDet) * 0.45;
      if (arGL > arMax) arGrad *= arMax / arGL;
      normal = normalize(abs(arDet) * normal - archBump * 0.045 * arGrad);
    }
  }
}`)
  }
  m.customProgramCacheKey = () => key + '|village-surface'
}
