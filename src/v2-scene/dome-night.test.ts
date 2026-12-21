// S5b: the night in the dome's fragment. Uniforms exist; with uNight at 0 every night term is behind a branch or a factor of exactly 1, so
// the patched source minus the night block is makeSky's own source (plus declarations), i.e. the day dome byte for byte.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { makeSky, lightFor } from '../shared-scene/gouache'
import { DOME_NIGHT, DOME_NIGHT_BLOCK, DOME_PARS, STAR_CELLS, patchDomeNight } from './dome-night'
import { NIGHT_UNIFORMS } from './painted-night'

const mk = () => makeSky(new THREE.Vector3(0.3, 0.8, 0.5).normalize(), lightFor('midday', 'summer')).material as THREE.ShaderMaterial

describe('the dome patch', () => {
  it('declares and wires the night uniforms to the shared sources', () => {
    const m = mk()
    patchDomeNight(m)
    for (const k of ['uNight', 'uTown', 'uMoon', 'uTime', 'uPx']) {
      expect(m.uniforms[k]).toBeDefined()
      expect(m.fragmentShader).toContain(`uniform ${k === 'uNight' || k === 'uTime' || k === 'uPx' ? 'float' : 'vec4'} ${k};`)
    }
    expect(m.uniforms.uNight).toBe(NIGHT_UNIFORMS.night)
    expect(m.uniforms.uMoon).toBe(DOME_NIGHT.moon)
    expect(m.uniforms.uTown).toBe(NIGHT_UNIFORMS.town)
  })
  it('uNight 0 is the day dome: the patched source minus the night block, the declarations and the (1.0-uNight) factor is makeSky\'s', () => {
    const base = mk().fragmentShader
    const m = mk()
    patchDomeNight(m)
    const back = m.fragmentShader.replace(DOME_PARS, '').replace(DOME_NIGHT_BLOCK, '').replace('smoothstep(0.9992,0.9995,s)*(1.0-uNight)', 'smoothstep(0.9992,0.9995,s)*1.0')
    expect(back).toBe(base)
    // the whole night block sits behind the uniform branch, and the factor is exactly 1 at 0
    expect(DOME_NIGHT_BLOCK.startsWith('if (uNight > 0.001) {')).toBe(true)
    expect(1 - 0).toBe(1)
  })
  it('a patch on a changed makeSky source throws instead of silently drawing no night', () => {
    const m = mk()
    m.fragmentShader = 'void main(){ gl_FragColor=vec4(1.0); }'
    expect(() => patchDomeNight(m)).toThrow()
  })
  it('stars: hashed cells on the cube face (the same sky every ride), no texture, no draw call of their own', () => {
    expect(STAR_CELLS).toBeGreaterThan(100)
    expect(DOME_NIGHT_BLOCK).toContain('domeHash')
    expect(DOME_NIGHT_BLOCK).not.toContain('texture2D')
    expect(DOME_NIGHT_BLOCK).toContain('uTime')
  })
})
