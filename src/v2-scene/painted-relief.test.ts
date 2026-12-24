import { MeshLambertMaterial, ShaderLib, type WebGLRenderer } from 'three'
import { expect, it, vi } from 'vitest'
import { paintedRelief } from './painted-relief'

it('shares a brush atlas across cell swaps and releases it after the last material', () => {
  function compile() {
    const m = paintedRelief(new MeshLambertMaterial({ vertexColors: true, flatShading: true }))
    const shader = { ...ShaderLib.lambert, uniforms: {} } as Parameters<typeof m.onBeforeCompile>[0]
    m.onBeforeCompile(shader, {} as WebGLRenderer)
    expect(m.flatShading).toBe(false)
    expect(shader.vertexShader).toContain('vRelief = vec4(position')
    expect(shader.fragmentShader).toContain('texture2D(reliefMarks')
    expect(shader.fragmentShader).toContain('float bedding =')
    expect(shader.fragmentShader).toContain('float sward =')
    return { m, tex: shader.uniforms.reliefMarks.value }
  }
  const a = compile(), b = compile()
  expect(a.tex).toBe(b.tex)
  const dispose = vi.spyOn(a.tex, 'dispose')
  a.m.dispose()
  a.m.dispose()
  expect(dispose).not.toHaveBeenCalled()
  b.m.dispose()
  expect(dispose).toHaveBeenCalledOnce()
})
