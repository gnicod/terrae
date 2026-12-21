// The same shallow folds reach across adjacent terrain triangles. Interpolate
// slope and bedding height from the existing terrain vertices so the cheaper
// tiers need neither a texture nor a second face normal per fragment.
// Epic has its own rock material in epic-scene.ts.
import * as THREE from 'three'

export function withStrataLite<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (!sh.fragmentShader.includes('vPaintW')) return
    const decl = 'varying vec2 vSlBed;\n'
    sh.vertexShader = decl + sh.vertexShader.replace(
      '#include <fog_vertex>',
      `#include <fog_vertex>
{
  vec3 slP = (modelMatrix * vec4(transformed, 1.0)).xyz;
  float slFold = 1.8 * sin(dot(slP.xz, vec2(.021, -.016)));
  vSlBed = vec2(abs(normal.y), slP.y + dot(slP.xz, vec2(.057, .028)) + slFold);
}`,
    )
    // Insert after the terrain colour and the rock mask. Derivatives must
    // be available across the whole pixel quad, even at the grass edge.
    sh.fragmentShader = '#define RP_LITE_BEDS\n' + decl + sh.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      `#include <normal_fragment_begin>
{
  float slSteep = 1.0 - smoothstep(.57, .87, vSlBed.x);
  #ifdef RP_FACET
    slSteep *= 1.0 - RP_FACET;
  #endif
  float slWidth = fwidth(vSlBed.y);
  slSteep *= 1.0 - smoothstep(1.0, 4.0, slWidth);
  if (slSteep > .001) {
    float slBand = abs(fract(vSlBed.y / 10.5) - .5);
    float slSeam = abs(fract(vSlBed.y / 4.3 + .24) - .5);
    float slBed = 1.0 - smoothstep(.13, .25 + .025 * slWidth, slBand);
    float slJoint = 1.0 - smoothstep(.012, .075 + .09 * slWidth, slSeam);
    slJoint *= 1.0 - smoothstep(.12, 1.25, slWidth);
    vec3 slTone = mix(vec3(.94, .94, .97), vec3(1.15, 1.10, 1.02), slBed);
    diffuseColor.rgb *= mix(vec3(1.0), slTone * (1.0 - .18 * slJoint), slSteep);
  }
}`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|strata-lite-2`
  return m
}
