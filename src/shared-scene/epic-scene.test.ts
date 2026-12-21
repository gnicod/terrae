import { describe, expect, it } from 'vitest'
import { GRASS_UNIFORMS, strataGround } from './epic-scene'
import * as THREE from 'three'

describe('Epic extras', () => {
  it('the grass wind hook is shared and starts calm-ish', () => {
    expect(GRASS_UNIFORMS.grassTime.value).toBe(0)
    expect(GRASS_UNIFORMS.grassWind.value.z).toBeGreaterThan(0)
  })
  it('strata keep the material program apart from the plain terrain', () => {
    const m = strataGround(new THREE.MeshLambertMaterial())
    expect(m.customProgramCacheKey()).toContain('strata')
  })
})
