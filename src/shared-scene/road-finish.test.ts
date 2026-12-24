import * as THREE from 'three'
import { expect, it } from 'vitest'
import { roadShading } from './road-material'
import { createRoadMaterial } from '../v2-scene/cell-road-mesh'
import { CLOUD_SHADOW, updateCloudShadows } from './cloud-shadow'

function compile(m: THREE.Material) {
  const sh = { ...THREE.ShaderLib.lambert, uniforms: {} as Record<string, THREE.IUniform> }
  m.onBeforeCompile(sh as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  return sh.fragmentShader
}

it('keeps repairs on asphalt and the gravel treatment off junction aprons', () => {
  for (const mat of [roadShading(new THREE.MeshLambertMaterial()), createRoadMaterial()]) {
    const source = compile(mat)
    expect(source).toContain('float crack =')
    expect(source).toContain('float trackDist =')
    expect(source).toContain('vRoadUv.z < -2. && vSurf < 1.5')
    expect(source).toContain('float gutter =')
    expect(source).toContain('vRoadUv.z > 0.0')
  }
  expect(compile(roadShading(new THREE.MeshLambertMaterial(), false))).not.toContain('float crack =')
})

it('warms low direct sunlight, with neutral shade at midday and night', () => {
  const light = (y: number) => {
    updateCloudShadows([], 0, new THREE.Vector3(1, y, 0), 0, 0, 0, .45)
    return CLOUD_SHADOW.csAmber.value
  }
  expect(light(.15)).toBeGreaterThan(.9)
  expect(light(1.2)).toBe(0)
  expect(light(-.1)).toBe(0)
})
