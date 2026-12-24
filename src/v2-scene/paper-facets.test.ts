import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setEngineDebug } from '../engine/debug'
import { CREASE_VALUE, FACET_STEP, FACET_TONE, ROCK_NY, facetCell, facetHash, facetNormal, facetTone, isRockFacet, quantiseNormal } from './paper-facets'
import { facetsOff, paperTerrain, shadeTerrain } from './terrain-look'

// This suite exercises the optional faceted terrain path.
beforeEach(() => { setEngineDebug({ paintedRelief: false }) })
afterEach(() => { setEngineDebug(null) })

const unit = (x: number, y: number, z: number): [number, number, number] => {
  const l = Math.hypot(x, y, z)
  return [x / l, y / l, z / l]
}

function compile(m: THREE.Material): string {
  const sh = {
    uniforms: {} as Record<string, unknown>,
    vertexShader: '#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader: '#include <color_fragment>\n#include <normal_fragment_begin>\n#include <lights_fragment_end>\n#include <dithering_fragment>',
  }
  m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as unknown as THREE.WebGLRenderer)
  return sh.fragmentShader
}

describe('near terrain material transitions', () => {
  it('paints bedding over the final rock colour while retaining the snow and road masks', () => {
    const fs = compile(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false))
    expect(fs).toContain('#define RP_LITE_BEDS')
    expect(fs).toContain('mix(pfSlope, vSlBed.x')
    expect(fs).toContain('pfLum')
    expect(fs).toContain('slSteep *= 1.0 - RP_FACET')
    expect(fs.indexOf('float slBand')).toBeGreaterThan(fs.indexOf('vec3 pfRockC'))
    expect(fs.indexOf('fwidth(vSlBed.y)')).toBeLessThan(fs.indexOf('if (slSteep'))
    expect(compile(shadeTerrain(new THREE.MeshLambertMaterial(), true))).not.toContain('#define RP_LITE_BEDS')
  })
})

describe('PF2 facet lattice', () => {
  it('maps every child of a parent facet to the same normal', () => {
    // The parent leans 0.30 / -0.17 (slope units): the children of a denser mesh scatter by less than half a step around it
    const parent = facetNormal([4, -2])
    const want = quantiseNormal(...parent)
    for (const [dx, dz] of [[0.3, 0], [-0.3, 0.3], [0, -0.3], [0.25, 0.25], [-0.2, -0.28]]) {
      const sx = (4 + dx) * FACET_STEP
      const sz = (-2 + dz) * FACET_STEP
      expect(quantiseNormal(...unit(sx, 1, sz))).toEqual(want)
    }
    // two steps away is a different parent
    expect(quantiseNormal(...unit(6 * FACET_STEP, 1, -2 * FACET_STEP))).not.toEqual(want)
  })

  it('keeps flat ground one plane and returns unit up normals', () => {
    expect(facetCell(0.01, 1, -0.02)).toEqual([0, 0])
    const n = quantiseNormal(0.02, 1, 0.01)
    expect(n[1]).toBeCloseTo(1, 6)
    expect(Math.hypot(...n)).toBeCloseTo(1, 9)
  })

  it('tone stays within +-3 % and is stable', () => {
    let lo = 2
    let hi = 0
    for (let x = -60; x <= 60; x++) {
      for (let z = -60; z <= 60; z++) {
        const t = facetTone([x, z])
        lo = Math.min(lo, t)
        hi = Math.max(hi, t)
        expect(t).toBe(facetTone([x, z]))
      }
    }
    expect(lo).toBeGreaterThanOrEqual(1 - FACET_TONE - 1e-9)
    expect(hi).toBeLessThanOrEqual(1 + FACET_TONE + 1e-9)
    expect(hi - lo).toBeGreaterThan(0.05)
    expect(facetHash([3, 4])).toBe(facetHash([3, 4]))
    expect(facetHash([3, 4])).not.toBe(facetHash([4, 3]))
  })

  it('rock starts at 35 degrees read off the facet normal', () => {
    expect(ROCK_NY).toBeCloseTo(Math.cos((35 * Math.PI) / 180), 9)
    const slope = (deg: number) => unit(Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180), 0)
    expect(isRockFacet(...slope(20))).toBe(false)
    expect(isRockFacet(...slope(31))).toBe(false)
    expect(isRockFacet(...slope(40))).toBe(true)
    expect(isRockFacet(...slope(60))).toBe(true)
  })
})

describe('PF2 shader', () => {
  it('the near ground takes the lattice normal, the tone and the rock, not the view-space hash', () => {
    expect(facetsOff()).toBe(false)
    const fs = compile(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false))
    expect(fs).toContain('pfQ')
    expect(fs).toContain('uniform vec3 pfRock;')
    expect(fs).toContain('pfRk')
    expect(fs).not.toContain('floor(fn * 40.0)')
  })

  it('the mown strip is one step with a crease', () => {
    const fs = compile(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false))
    expect(fs).toContain('gcr')
    expect(fs).toContain(`(1.0 - ${(1 - CREASE_VALUE).toFixed(4)} * gcr)`)
  })

  it('paperTerrain is flat shaded and carries its own cache key', () => {
    const a = paperTerrain(new THREE.MeshLambertMaterial())
    const b = paperTerrain(new THREE.MeshLambertMaterial(), false)
    expect(a.flatShading).toBe(true)
    expect(a.customProgramCacheKey()).not.toBe(b.customProgramCacheKey())
    expect(compile(b)).not.toContain('pfRk')
  })
})
