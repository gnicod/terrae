import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildCityBlocks, cityBoxGeometry, cityMaterial, CITY_BEHIND_HOUSES, CITY_FREE, CITY_SKIP, type CityFarCtx } from './city-far-scene'
import { cityTierFor, OUTSIDE, type BuiltGrid } from '../shared/city-far'
import { runSync } from '../shared/steps'

// A flat local projection around (2.1, 41.4): x east, z south, metres
const LNG0 = 2.1
const LAT0 = 41.4
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180)
const KZ = 110574
const proj = {
  toLocal: (lng: number, lat: number): [number, number] => [(lng - LNG0) * KX, -(lat - LAT0) * KZ],
  toLngLat: (x: number, z: number): [number, number] => [LNG0 + x / KX, LAT0 - z / KZ],
}

/** A city filling the grid's middle (40 %, 16 m), 150 m cells, 10 km square */
function city(): BuiltGrid {
  const res = 150
  const dLng = res / KX
  const dLat = res / KZ
  const w = 66
  const h = 66
  const frac = new Uint8Array(w * h)
  const hgt = new Uint8Array(w * h)
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const k = r * w + c
    const inner = c > 10 && c < 56 && r > 10 && r < 56
    frac[k] = c === 0 ? OUTSIDE : inner ? 40 : 0
    hgt[k] = inner ? 32 : 0
  }
  return { west: LNG0 - (w / 2) * dLng, north: LAT0 + (h / 2) * dLat, dLng, dLat, w, h, res, frac, hgt, heightUnitM: 0.5 }
}

const ctx = (over: Partial<CityFarCtx> = {}): CityFarCtx => ({
  grid: city(),
  tier: cityTierFor(1.3),
  proj,
  bounds: { x0: -6000, z0: -6000, x1: 6000, z1: 6000 },
  rider: { x: 0, z: 0 },
  // Our road runs north-south through x = 0
  kindAt: (x, _z, r) => (Math.abs(x) < r + 80 ? CITY_SKIP : Math.abs(x) < 400 ? CITY_BEHIND_HOUSES : CITY_FREE),
  // A sea east of x = 3000
  groundAt: (x) => (x > 3000 ? null : 100 + x * 0.01),
  curveAt: () => 1,
  colours: () => ({ walls: [[0.8, 0.7, 0.6]], roofs: [[0.5, 0.2, 0.1]] }),
  houseCullM: 6500,
  ...over,
})

const mat = new THREE.MeshLambertMaterial()

describe('the distant cities on the far ground', () => {
  it('a box with no bottom: 10 triangles standing on y = 0', () => {
    const g = cityBoxGeometry()
    expect(g.getIndex()!.count / 3).toBe(10)
    g.computeBoundingBox()
    expect(g.boundingBox!.min.y).toBeCloseTo(0)
    expect(g.boundingBox!.max.y).toBeCloseTo(1)
    // No face looks down
    const n = g.getAttribute('normal')
    const idx = g.getIndex()!
    for (let i = 0; i < idx.count; i++) expect(n.getY(idx.getX(i))).toBeGreaterThan(-0.5)
  })

  it('one instanced mesh: never on our road nor at sea, standing on the ground, late where the houses are', () => {
    const r = runSync(buildCityBlocks(ctx(), mat))
    expect(r.mesh).not.toBeNull()
    const m = r.mesh!
    expect(m.count).toBe(r.count)
    expect(r.count).toBeGreaterThan(500)
    const M = new THREE.Matrix4()
    const P = new THREE.Vector3()
    const Q = new THREE.Quaternion()
    const S = new THREE.Vector3()
    const fade = m.geometry.getAttribute('aFade')
    let late = 0
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, M)
      M.decompose(P, Q, S)
      const rad = 0.5 * Math.hypot(S.x, S.z)
      expect(Math.abs(P.x)).toBeGreaterThan(rad + 80 - 1e-6)
      expect(P.x).toBeLessThan(3000)
      // The base under the ground (1.5 m), the top at the block's height over it
      expect(P.y).toBeLessThan(100 + P.x * 0.01)
      expect(P.y + S.y).toBeGreaterThan(100 + P.x * 0.01 + 3)
      if (fade.getX(i) > 2000) late++
      if (Math.abs(P.x) < 400) expect(fade.getX(i)).toBeGreaterThan(5000)
      else expect(fade.getX(i)).toBeLessThan(1000)
    }
    expect(late).toBeGreaterThan(0)
    expect(m.geometry.getAttribute('aRoof').count).toBe(m.count)
    expect(m.castShadow).toBe(false)
  })

  it('the tier caps the blocks, the nearest to the rider kept; Low draws few', () => {
    const tier = { ...cityTierFor(1.3), maxBlocks: 200 }
    const r = runSync(buildCityBlocks(ctx({ tier }), mat))
    expect(r.count).toBe(200)
    expect(r.dropped).toBeGreaterThan(0)
    const M = new THREE.Matrix4()
    const P = new THREE.Vector3()
    let far = 0
    for (let i = 0; i < r.count; i++) {
      r.mesh!.getMatrixAt(i, M)
      P.setFromMatrixPosition(M)
      far = Math.max(far, Math.hypot(P.x, P.z))
    }
    expect(far).toBeLessThan(3500)
    const low = runSync(buildCityBlocks(ctx({ tier: cityTierFor(1) }), mat))
    const high = runSync(buildCityBlocks(ctx(), mat))
    expect(low.count).toBeLessThan(high.count / 3)
  })

  it('nothing to draw: no mesh', () => {
    const r = runSync(buildCityBlocks(ctx({ groundAt: () => null }), mat))
    expect(r.mesh).toBeNull()
    expect(r.count).toBe(0)
  })

  it('the material patches the toon shading once, with its own program key', () => {
    const m = cityMaterial((o) => new THREE.MeshLambertMaterial(o), { value: 1 })
    expect(m.customProgramCacheKey()).toContain('city-far')
    const sh = { uniforms: {}, vertexShader: '#include <begin_vertex>', fragmentShader: '#include <color_fragment>' } as unknown as THREE.WebGLProgramParametersWithUniforms
    m.onBeforeCompile(sh, {} as THREE.WebGLRenderer)
    expect(sh.vertexShader).toContain('aFade')
    expect(sh.vertexShader).toContain('uCityRise')
    expect(sh.fragmentShader).toContain('vCityRoof')
  })
})
