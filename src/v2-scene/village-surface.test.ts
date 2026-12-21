import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { getStyleTexturePack } from '../shared-scene/style-textures'
import { createHouseMaterial } from './cell-buildings'

describe('village architecture material', () => {
  it('shares one mipmapped roof and plaster map with the default live renderer', () => {
    const { arch } = getStyleTexturePack(0)
    expect(arch.image.width).toBe(128)
    expect(arch.generateMipmaps).toBe(true)
    expect(arch.anisotropy).toBe(1)
    const material = createHouseMaterial()
    const shader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: THREE.ShaderLib.lambert.vertexShader,
      fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
    }
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)
    expect(shader.uniforms.villageArch.value).toBe(arch)
    expect(shader.vertexShader).toContain('vMasonry = vec4')
    expect(shader.fragmentShader.match(/texture2D\(villageArch/g)).toHaveLength(1)
    expect(shader.fragmentShader.indexOf('texture2D(villageArch')).toBeLessThan(shader.fragmentShader.indexOf('float fwMask'))
    expect(shader.fragmentShader).toContain('float fwMask')
    material.dispose()
  })
})
