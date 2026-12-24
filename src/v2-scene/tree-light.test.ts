import { MeshLambertMaterial, ShaderLib, type WebGLRenderer } from 'three'
import { expect, it } from 'vitest'
import { crownLight } from './tree-light'

it('shares green-selective shading between nearby crowns and distant cards', () => {
  for (const mode of ['plain', 'tree', 'card'] as const) {
    const m = crownLight(new MeshLambertMaterial({ vertexColors: true }), mode)
    const shader = { ...ShaderLib.lambert, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
    m.onBeforeCompile(shader, {} as WebGLRenderer)
    expect(shader.fragmentShader).toContain('diffuseColor.g - max(diffuseColor.r, diffuseColor.b)')
    expect(shader.fragmentShader).toContain('cwValue * cwNeedles')
    expect(shader.fragmentShader.indexOf('cwValue * cwNeedles')).toBeLessThan(shader.fragmentShader.indexOf('#include <lights_fragment_begin>'))
    m.dispose()
  }
})
