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
  float nearWeight = (1.0 - smoothstep(56.0, 155.0, -mvPosition.z)) * (1.0 - smoothstep(.93, .997, up));
  vMasonry = vec4(uv, tile, nearWeight);
}`)
    // The existing grid, glow, dusk lighting and fog all run after this wash.
    sh.fragmentShader = 'uniform sampler2D villageArch;\nvarying vec4 vMasonry;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
{
  vec3 arch = texture2D(villageArch, vMasonry.xy).rgb - .5;
  float plaster = smoothstep(.08, .33, diffuseColor.g);
  float tone = mix((arch.r * .48 + arch.b * .25) * plaster, arch.g * .74, vMasonry.z);
  diffuseColor.rgb *= 1.0 + tone * vMasonry.w;
}`)
  }
  m.customProgramCacheKey = () => key + '|village-surface'
}
