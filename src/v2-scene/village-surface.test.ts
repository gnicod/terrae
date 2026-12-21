import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { getStyleTexturePack } from '../shared-scene/style-textures'
import { addHouse, resolveStyle, TriBuilder } from '../shared/buildings'
import { HOUSE_STYLES } from '../shared/zones'
import { createHouseMaterial, packWin } from './cell-buildings'

describe('village architecture material', () => {
  it('packs local coordinates for glass, shutters and doors in the existing facade frame', () => {
    const g = new TriBuilder(true)
    addHouse(g, resolveStyle(HOUSE_STYLES['franche-comte']), {
      rect: { cx: 0, cz: 0, ux: 1, uz: 0, w: 12, d: 8 },
      ground: [0, 0, 0, 0, 0], levels: 2, kind: 'house', details: true, rnd: () => .2,
    })
    const win = packWin(g.w!)
    for (const tag of [-1, -2, -5, -6]) {
      const corners = new Set<string>()
      for (let i = 0; i < win.length; i += 4) {
        if (win[i + 2] === tag * 32) corners.add(win[i] + ',' + win[i + 1])
      }
      expect(corners).toEqual(new Set(['0,0', '32,0', '32,32', '0,32']))
    }
  })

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
