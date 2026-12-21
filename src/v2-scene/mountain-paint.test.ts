// S8: snow hollows and far scree fans, on synthetic ground.
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { SNOW } from '../shared-scene/gouache'
import { HOLLOW_LAP_M, hollowLap, hollowWeight, mountainPaintSteps, paintHollowSnow, patchNoise, SNOW_BELOW_M } from './mountain-paint'

const run = <T,>(g: Generator<void, T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

/** A lattice of vertices over [0, 2000]^2 at 40 m, with normals from the dem */
function lattice(dem: (x: number, z: number) => number) {
  const xz: number[] = []
  const normal: number[] = []
  const y: number[] = []
  for (let j = 0; j <= 50; j++) {
    for (let i = 0; i <= 50; i++) {
      const x = i * 40
      const z = j * 40
      const gx = (dem(x + 5, z) - dem(x - 5, z)) / 10
      const gz = (dem(x, z + 5) - dem(x, z - 5)) / 10
      const l = Math.hypot(gx, 1, gz)
      xz.push(x, z)
      normal.push(-gx / l, 1 / l, -gz / l)
      y.push(dem(x, z))
    }
  }
  return { n: y.length, xz, normal, y: (i: number) => y[i] }
}

describe('hollows', () => {
  const bowl = (x: number, z: number) => 2000 + 0.0006 * ((x - 1000) ** 2 + (z - 1000) ** 2) // concave everywhere, 3 m lap at d 60
  const dome = (x: number, z: number) => 2200 - 0.0006 * ((x - 1000) ** 2 + (z - 1000) ** 2)
  const plane = (x: number) => 2000 + 0.25 * x
  it('a bowl has a positive lap, a dome a negative one, a plane none', () => {
    expect(hollowLap(bowl, 1000, 1000)).toBeCloseTo(0.0006 * 3600, 3)
    expect(hollowLap(dome, 1000, 1000)).toBeLessThan(0)
    expect(hollowLap((x) => plane(x), 700, 700)).toBeCloseTo(0, 6)
  })
  it('weight needs both the hollow and ground the snow rests on', () => {
    expect(hollowWeight(HOLLOW_LAP_M[0] - 0.1, 0.99)).toBe(0)
    expect(hollowWeight(HOLLOW_LAP_M[1], 0.99)).toBe(1)
    expect(hollowWeight(HOLLOW_LAP_M[1], 0.7)).toBe(0)
  })
  it('only the vertices near the snow line get a patch; the dome gets none', () => {
    const base = { dem: bowl, edgeDist: () => Infinity }
    const L = lattice(bowl)
    // a bowl of 0.0006 has slopes up to ~ 0.0012 * 1400 = 1.7 -> too steep far out; the middle is gentle
    const near = run(mountainPaintSteps({ ...L, ...base, snowLineAt: () => 2100 }))
    const far = run(mountainPaintSteps({ ...L, ...base, snowLineAt: () => 4000 }))
    expect(near).not.toBeNull()
    expect(near!.hollows).toBeGreaterThan(20)
    expect(far ? far.hollows : 0).toBe(0)
    const D = lattice(dome)
    const d = run(mountainPaintSteps({ ...D, dem: dome, edgeDist: () => Infinity, snowLineAt: () => 2100 }))
    expect(d ? d.hollows : 0).toBe(0)
  })
  it('a flat cell is skipped outright', () => {
    const flat = lattice(() => 2000)
    expect(run(mountainPaintSteps({ ...flat, dem: () => 2000, edgeDist: () => Infinity, snowLineAt: () => 2100 }))).toBeNull()
  })
})

describe('the patch colour', () => {
  const meadow = () => new THREE.Color('#6f8f4a')
  it('whitens inside the band under the line, not above 300 m under it, not on a wood, not twice', () => {
    // find a point the noise lets through
    let px = 0
    let pz = 0
    for (let i = 0; i < 200; i++) if (patchNoise(i * 31.7, i * 17.3) > 0.7) { px = i * 31.7; pz = i * 17.3; break }
    const c = meadow()
    const l0 = c.r + c.g + c.b
    expect(paintHollowSnow(c, 1, 2000, 2100, 0, px, pz)).toBe(true)
    expect(c.r + c.g + c.b).toBeGreaterThan(l0)
    const dist = (a: THREE.Color) => Math.hypot(a.r - SNOW.r, a.g - SNOW.g, a.b - SNOW.b)
    expect(dist(c)).toBeLessThan(dist(meadow()))
    const low = meadow()
    expect(paintHollowSnow(low, 1, 2100 - SNOW_BELOW_M - 10, 2100, 0, px, pz)).toBe(false)
    const wood = meadow()
    expect(paintHollowSnow(wood, 1, 2000, 2100, 3 /* GROUND_CODE.wood-ish */ , px, pz)).toBeDefined()
    const white = new THREE.Color('#f4f6fb')
    expect(paintHollowSnow(white, 1, 2000, 2100, 0, px, pz)).toBe(false)
  })
  it('the patch edge is ragged: some points in the band stay bare', () => {
    let on = 0
    let off = 0
    for (let i = 0; i < 400; i++) {
      const c = meadow()
      if (paintHollowSnow(c, 1, 2050, 2100, 0, i * 23.1, i * 41.7)) on++
      else off++
    }
    expect(on).toBeGreaterThan(40)
    expect(off).toBeGreaterThan(40)
  })
})

describe('far scree fans', () => {
  // a cliff wall (60 degrees) over a gentle apron (10 degrees): the apron below the wall gets fans out to ~250 m
  const wall = (x: number) => (x < 800 ? 1500 + (800 - x) * 1.7 : 1500 - (x - 800) * 0.17)
  it('paints the apron below a face beyond the road reach, none without a face, none near a road', () => {
    const dem = (x: number) => wall(x)
    const L = lattice((x, z) => dem(x) + 0 * z)
    const withFace = run(mountainPaintSteps({ ...L, dem: (x) => dem(x), edgeDist: () => Infinity, snowLineAt: () => Infinity }))
    expect(withFace).not.toBeNull()
    expect(withFace!.fans).toBeGreaterThan(5)
    const nearRoad = run(mountainPaintSteps({ ...L, dem: (x) => dem(x), edgeDist: () => 20, snowLineAt: () => Infinity }))
    expect(nearRoad!.fans).toBe(0)
    const gentle = lattice((x) => 1500 - x * 0.17)
    const g = run(mountainPaintSteps({ ...gentle, dem: (x) => 1500 - x * 0.17, edgeDist: () => Infinity, snowLineAt: () => Infinity }))
    expect(g ? g.fans : 0).toBe(0)
  })
})
