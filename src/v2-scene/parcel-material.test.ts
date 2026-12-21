// S7b: the terrain material that samples a cell's parcel raster. The raster itself is filled in ground-parcels.test.ts.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { buildParcelGrid } from '../v2/field-patchwork'
import { createParcelRaster, withParcels } from './parcel-material'
import { shadeTerrain } from './terrain-look'

const bounds = { minX: 0, minZ: 0, maxX: 400, maxZ: 400 }
const grid = buildParcelGrid([{ ring: [[50, 50], [300, 50], [300, 300], [50, 300], [50, 50]], holes: [], clip: bounds }], bounds)!

const compile = (m: THREE.Material) => {
  const sh = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: '#include <begin_vertex>\n#include <fog_vertex>\n', fragmentShader: '#include <clipping_planes_fragment>\n#include <color_fragment>\nvoid main(){}\n' }
  m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer)
  return sh
}

describe('parcel material', () => {
  it('sizes the raster from the grid and reads sRGB', () => {
    const r = createParcelRaster(grid)
    expect(r.bytes.length).toBe(grid.nx * grid.nz * 4)
    expect(r.texture.colorSpace).toBe(THREE.SRGBColorSpace)
    expect(r.inv.x).toBeCloseTo(1 / (grid.nx * grid.step), 9)
  })
  it('lays the tone over the vertex colour before the ground detail, with its own uniforms and cache key', () => {
    const base = shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false, true)
    const baseKey = base.customProgramCacheKey()
    const baseSh = compile(base)
    const r = createParcelRaster(grid)
    const m = withParcels(shadeTerrain(new THREE.MeshLambertMaterial({ vertexColors: true }), false, true), r)
    expect(m.customProgramCacheKey()).toBe(baseKey + '|parcel')
    const sh = compile(m)
    expect(sh.uniforms.parcelTex.value).toBe(r.texture)
    const f = sh.fragmentShader
    const at = f.indexOf('texture2D(parcelTex')
    expect(at).toBeGreaterThan(f.indexOf('#include <color_fragment>'))
    // Ahead of the chain's own colour code
    expect(f.indexOf('vec3 c = diffuseColor.rgb')).toBeGreaterThan(at)
    // Without parcels the chain is untouched: no sampler
    expect(baseSh.fragmentShader).not.toContain('parcelTex')
  })
})
