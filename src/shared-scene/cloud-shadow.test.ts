import * as THREE from 'three'
import { afterEach, describe, expect, it } from 'vitest'
import { CLOUD_SHADOW, CLOUD_SHADOW_N, updateCloudShadows, withCloudShadow } from './cloud-shadow'
import { setEngineDebug } from '../engine/debug'
import { withFarShade } from '../v2-scene/weather-v2'

function compile(count: number, far = false, land = false) {
  CLOUD_SHADOW.csCount.value = count
  const m = withCloudShadow(new THREE.MeshLambertMaterial())
  m.userData.paintLand = land
  if (far) withFarShade(m)
  const sh = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: '#include <fog_vertex>', fragmentShader: '#include <lights_fragment_end>' }
  m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer)
  return { ...sh, key: m.customProgramCacheKey() }
}

afterEach(() => {
  setEngineDebug(null)
  CLOUD_SHADOW.csCount.value = CLOUD_SHADOW_N
})

describe('integrated cloud shadows', () => {
  it('keeps pale limestone out of the meadow wash on both graphics tiers', () => {
    for (const n of [4, CLOUD_SHADOW_N]) {
      const frag = compile(n, false, true).fragmentShader
      expect(frag).toContain('baseInk.g - max(baseInk.r, baseInk.b)')
      expect(frag).toContain('baseInk.r-baseInk.b')
      expect(compile(n).fragmentShader).not.toContain('float chalk')
    }
  })

  it('keeps far shade and uses one shared noise texture without the desktop loop', () => {
    const near = compile(4)
    const far = compile(4, true)
    expect(near.fragmentShader).not.toContain('csBlobs')
    expect(near.fragmentShader).not.toContain('sin(')
    expect(near.uniforms.csNoise.value).toBe(far.uniforms.csNoise.value)
    expect(far.fragmentShader).toContain('csK * csS * wxFarK')
    expect(far.fragmentShader).toContain('2.5 * wxW')
    const full = compile(16)
    expect(full.key).not.toEqual(near.key)
    expect(full.fragmentShader).toContain('csBlobs[16]')
    setEngineDebug({ weather2Off: true })
    expect(compile(4).fragmentShader).toEqual(compile(16).fragmentShader)
  })

  it('matches the four nearest projected ellipses, including turns, ties and empty slots', () => {
    const blobs = [20, 40, 20, 6, 1, 0, 3, 40, 1, 8, .3, 0, 1, 40, 3, 9, -.6, 0,
      1, 40, 3, 7, .8, 0, 9, 40, 2, 4, -.4, 0, 5, 40, 3, 2, 1, 0]
    const sun = new THREE.Vector3(.2, 1, .3)
    const update = (n: number) => updateCloudShadows(blobs, n, sun, 30, 0, 0, 1, 2, 3)
    update(6)
    expect(CLOUD_SHADOW.csBlobs.value.slice(0, 4).map(b => b.w)).toEqual([8, 9, 7, 2].map(r => r * .6))
    const { uniforms } = compile(4)
    update(6)
    for (let k = 0; k < 4; k++) {
      const val = (key: string) => (uniforms[key].value as THREE.Vector4).getComponent(k)
      const b = CLOUD_SHADOW.csBlobs.value[k]
      const t = CLOUD_SHADOW.csTurn.value[k]
      expect(val('csX')).toBe(b.x)
      expect(val('csZ')).toBe(b.y)
      const u = 2 * val('csXX') - 3 * val('csXZ')
      const v = 2 * val('csZX') - 3 * val('csZZ')
      expect(u * u + v * v + val('csEmpty')).toBeCloseTo(((2 * t.x - 3 * t.y) / b.z) ** 2 + ((-2 * t.y - 3 * t.x) / b.w) ** 2, 10)
    }
    update(1)
    expect(uniforms.csEmpty.value.toArray()).toEqual([0, 1, 1, 1])
    update(0)
    expect(uniforms.csEmpty.value.toArray()).toEqual([1, 1, 1, 1])
    expect(uniforms.csXX.value.toArray()).toEqual([0, 0, 0, 0])
  })
})
