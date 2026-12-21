// World v2 crown light (L2): the trees were flat cut-outs, one tone from foot to tip, no edge light. Three pieces:
//   - aShade, a baked per-vertex factor in the geometry copy the cell's trees draw (zero runtime): base x0.75 up to the top x1.1 over
//     the crown's height, the lower and inner faces darker (the crown's own shade), the trunk 0.85
//   - the sun-side wrap: the sun's light reaches a little past the terminator on the leaves (soft, never over the shadow)
//   - v1's rim light (gouache fx(rim)): the warm edge against the sky, reading FX.rimAmt / FX.rimColor, dimmed by the fog
// The cards (far trees, flat diamonds) take the wrap and a rim from the facet's own normal, no baked shade (their vertices carry it).
import * as THREE from 'three'
import { FX } from '../shared-scene/gouache'
import { airOff, gradeRimGlsl } from './gouache-air'
import { GRADE_UNIFORMS, gradeOff } from './painted-light'

/** Base and top factors over a crown's height, the trunk's, and the darkest underside / interior share */
export const SHADE = { base: 0.75, top: 1.1, trunk: 0.85, under: 0.9, inner: 0.96 } as const

const cache = new WeakMap<THREE.BufferGeometry, THREE.BufferAttribute>()

/** The aShade attribute of a species geometry (shared by every cell: made once per geometry) */
export function shadeAttribute(g: THREE.BufferGeometry): THREE.BufferAttribute {
  const hit = cache.get(g)
  if (hit) return hit
  const pos = g.getAttribute('position')
  const nor = g.getAttribute('normal')
  const crown = g.getAttribute('aCrown')
  const n = pos.count
  let y0 = Infinity
  let y1 = -Infinity
  let rMax = 1e-3
  for (let i = 0; i < n; i++) {
    if (crown && crown.getX(i) === 0) continue
    y0 = Math.min(y0, pos.getY(i))
    y1 = Math.max(y1, pos.getY(i))
    rMax = Math.max(rMax, Math.hypot(pos.getX(i), pos.getZ(i)))
  }
  if (!Number.isFinite(y0)) {
    y0 = 0
    y1 = 1
  }
  const span = Math.max(1e-3, y1 - y0)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    if (crown && crown.getX(i) === 0) {
      out[i] = SHADE.trunk
      continue
    }
    const h = Math.min(1, Math.max(0, (pos.getY(i) - y0) / span))
    let k = SHADE.base + (SHADE.top - SHADE.base) * h
    // The underside of a tier and the interior low down take their own shade (what the sun and sky cannot reach)
    const ny = nor ? nor.getY(i) : 0
    k *= 1 - (1 - SHADE.under) * Math.min(1, Math.max(0, -ny * 1.6))
    const rho = Math.hypot(pos.getX(i), pos.getZ(i)) / rMax
    k *= 1 - (1 - SHADE.inner) * (1 - Math.min(1, rho / 0.55)) * (1 - h)
    out[i] = k
  }
  const a = new THREE.BufferAttribute(out, 1)
  cache.set(g, a)
  return a
}

/** The vertex and fragment code of the crown light (exported for the shader-string test) */
export const CROWN_LIGHT = {
  vertexHead: 'attribute float aShade;\n',
  vertexBody: 'vColor.rgb *= aShade;\n',
  fragHead: 'uniform vec3 rimColor;\nuniform float rimAmt;\n',
  /** After the lights, in linear light: the sun reaches 0.4 of a facet past its terminator (the wrap), at 22 % of the sun's strength */
  wrap: (n: string) => [
    '#if NUM_DIR_LIGHTS > 0',
    '{ float cwNL = dot(' + n + ', directionalLights[0].direction);',
    '  float cwWrap = clamp((cwNL + 0.4) / 1.4, 0.0, 1.0) - clamp(cwNL, 0.0, 1.0);',
    '  reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * (cwWrap * 0.22 * RECIPROCAL_PI); }',
    '#endif',
  ].join('\n'),
  /** Before the fog (the rim is fogged with the leaves): v1's rim, scaled by FX.rimAmt */
  rim: (n: string) => [
    '{ float cwRim = 1.0 - clamp(abs(dot(' + n + ', normalize(vViewPosition))), 0.0, 1.0);',
    '  gl_FragColor.rgb += rimColor * smoothstep(0.6, 0.92, cwRim) * rimAmt; }',
  ].join('\n'),
}

/**
 * Put the crown light on a lit tree material. 'tree' reads the aShade attribute and the facet normals the geometry carries; 'card'
 * (far trees: flat diamonds whose stored normal points up) takes its normal from the screen derivatives; 'plain' is 'tree' without
 * the baked shade (geometry with no aShade: the orchards)
 */
export function crownLight<M extends THREE.Material>(m: M, mode: 'tree' | 'card' | 'plain' = 'tree'): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  // S1: with the grade on, the rim is the part's own: a value step on the crown edge that faces the sun (v1's rim lit every edge the same)
  const graded = !airOff() && !gradeOff()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (graded) {
      sh.uniforms.gdRim = GRADE_UNIFORMS.gdRim
      sh.uniforms.gdRimAmt = GRADE_UNIFORMS.gdRimAmt
    } else {
      sh.uniforms.rimColor = FX.rimColor
      sh.uniforms.rimAmt = FX.rimAmt
    }
    if (mode === 'tree') sh.vertexShader = CROWN_LIGHT.vertexHead + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + CROWN_LIGHT.vertexBody)
    const n = mode === 'card' ? 'cwFlatN' : 'normal'
    const flat = mode !== 'card' ? '' : 'vec3 cwFlatN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)) + vec3(0.0, 1e-12, 0.0));\n'
    sh.fragmentShader = (graded ? 'uniform vec3 gdRim;\nuniform float gdRimAmt;\n' : CROWN_LIGHT.fragHead) + sh.fragmentShader
      .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\n' + flat + (airOff() ? CROWN_LIGHT.wrap(n) : ''))
      .replace('#include <fog_fragment>', (graded ? gradeRimGlsl(n, 1) : CROWN_LIGHT.rim(n)) + '\n#include <fog_fragment>')
  }
  m.customProgramCacheKey = () => prevKey + '-crown' + mode + (airOff() ? '' : 'a') + (graded ? 'g' : '')
  return m
}
