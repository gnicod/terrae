import * as THREE from 'three'
import { expect, it } from 'vitest'
import { paintedGround } from './road-material'
import { withStrataLite } from './rock-strata'

it('reuses the live v1 terrain normals and masks painted road pixels after the road pass', () => {
  const mat = withStrataLite(paintedGround(new THREE.MeshLambertMaterial(), {
    ind: new THREE.DataTexture(), atlas: new THREE.DataTexture(),
    grid: new THREE.Vector4(), size: new THREE.Vector2(), dispose() {},
  }))
  const sh = { ...THREE.ShaderLib.lambert, uniforms: {} }
  mat.onBeforeCompile(sh as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  expect(sh.vertexShader).toContain('vSlBed = vec2(abs(normal.y)')
  expect(sh.fragmentShader).toContain('rpFacet = min')
  expect(sh.fragmentShader.indexOf('slSteep *= 1.0 - RP_FACET')).toBeGreaterThan(sh.fragmentShader.indexOf('rpFacet = min'))
  expect(sh.fragmentShader).not.toContain('normalize(cross(dFdx(vPaintW)')
})
