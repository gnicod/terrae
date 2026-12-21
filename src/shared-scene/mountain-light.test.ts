import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { mountainLight } from './mountain-light'
import { ALPENGLOW } from './alpenglow'
import { makeFarMats } from '../v2-scene/far-rings'
import { shadeTerrain } from '../v2-scene/terrain-look'

function compile(m: THREE.Material) {
  const sh = { ...THREE.ShaderLib.lambert, uniforms: {} as Record<string, THREE.IUniform> }
  m.onBeforeCompile(sh as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
  return sh
}

describe('mountain ground', () => {
  it('uses the mapped height and existing sun in the vertex pass only', () => {
    const m = new THREE.MeshLambertMaterial({ vertexColors: true })
    const plain = compile(m)
    const s = compile(mountainLight(m, 1260))
    expect(s.uniforms.ridgeBase.value).toBe(1260)
    expect(s.uniforms.ridgeSun).toBe(ALPENGLOW.agSun)
    expect(s.vertexShader.indexOf('float altitude')).toBeGreaterThan(s.vertexShader.indexOf('#include <color_vertex>'))
    expect(s.vertexShader).toContain('position.y + ridgeBase')
    expect(s.fragmentShader).toEqual(plain.fragmentShader)
    expect(m.customProgramCacheKey()).toContain('|mountain-light')
  })

  it('keeps the same elevation datum on all streamed ground and excludes water and buildings', () => {
    const far = makeFarMats({ value: new THREE.Vector2() }, { value: new THREE.Vector4() })
    for (const m of [shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false), far.terrain, far.horizon]) {
      const sh = compile(m)
      expect(sh.uniforms.ridgeBase.value).toBe(0)
      expect(sh.vertexShader.match(/uniform float ridgeBase/g)).toHaveLength(1)
      expect(sh.vertexShader).toContain('float ice = smoothstep')
      expect(sh.fragmentShader).not.toContain('fract(sin(vec4(dot(mtI')
    }
    for (const m of [far.city, far.sea]) expect(compile(m).vertexShader).not.toContain('ridgeBase')
  })
})
