import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { makeSky } from '../shared-scene/gouache'
import { COMBINE_FRAG } from '../shared-scene/post'
import { LONG_SKY_UNIFORMS, bindLongViewDome, domeColour, longViewCombine, unbindLongViewDome } from './far-haze'
import { withRainFrag } from './weather-v2'

const dome = () => ({
  top: { value: new THREE.Color(0.1, 0.3, 0.8) },
  mid: { value: new THREE.Color(0.4, 0.5, 0.7) },
  bot: { value: new THREE.Color(0.9, 0.8, 0.6) },
  ramp: { value: new THREE.Vector2(0.1, 0.5) },
  sunDir: { value: new THREE.Vector3(0, 0.2, -1) },
  sunCol: { value: new THREE.Color(1, 0.8, 0.5) },
})

describe('long view: haze ends on the dome (LV2)', () => {
  it('patches the post combine, with and without rain, and leaves it alone otherwise', () => {
    for (const frag of [COMBINE_FRAG, withRainFrag(COMBINE_FRAG)]) {
      const out = longViewCombine(frag)
      expect(out).toContain('float lvSky = clamp(col4.a - 1.0, 0.0, 1.0);')
      expect(out).toContain('(1.0 - max(sky, lvSky))')
      expect(out.length).toBeGreaterThan(frag.length)
    }
    expect(COMBINE_FRAG).not.toContain('lvSky')
  })

  it('throws when the combine shader changed under it', () => {
    expect(() => longViewCombine('void main() {}')).toThrow()
  })

  it('reads the live dome uniforms while bound, and only the bound dome unbinds', () => {
    const a = dome()
    const b = dome()
    bindLongViewDome(a)
    expect(LONG_SKY_UNIFORMS.lvBot.value).toBe(a.bot.value)
    a.bot.value = new THREE.Color(0, 1, 0)
    expect(LONG_SKY_UNIFORMS.lvBot.value).toBe(a.bot.value)
    unbindLongViewDome(b)
    expect(LONG_SKY_UNIFORMS.lvBot.value).toBe(a.bot.value)
    unbindLongViewDome(a)
    expect(LONG_SKY_UNIFORMS.lvBot.value).not.toBe(a.bot.value)
  })

  it('gives the bottom colour at the horizon away from the sun, and adds the sun glow toward it', () => {
    const d = dome()
    const u = { top: d.top.value, mid: d.mid.value, bot: d.bot.value, ramp: d.ramp.value, sunDir: d.sunDir.value, sunCol: d.sunCol.value }
    const away = domeColour([0, -0.02, 1], u)
    expect(away.r).toBeCloseTo(0.9, 6)
    expect(away.g).toBeCloseTo(0.8, 6)
    const sunward = domeColour([0, 0, -1], u)
    expect(sunward.r).toBeGreaterThan(0.9)
  })
})

it('draws the late dome behind opaque peaks without filling the depth buffer', () => {
  const sun = new THREE.Vector3(0, 1, 0)
  const early = makeSky(sun)
  const late = makeSky(sun, undefined, true)
  const material = late.material as THREE.ShaderMaterial
  expect(early.renderOrder).toBeLessThan(0)
  expect(late.renderOrder).toBeGreaterThan(0)
  expect(late.renderOrder).toBeLessThan(0.5)
  expect(material.depthTest).toBe(true)
  expect(material.depthWrite).toBe(false)
  expect(material.vertexShader).toContain('gl_Position.z = gl_Position.w;')
  expect(material.fragmentShader).toBe((early.material as THREE.ShaderMaterial).fragmentShader)
})
