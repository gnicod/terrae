import { describe, expect, it } from 'vitest'
import { trackFromLocal } from '../shared/route-track'
import type { BiomeId } from '../shared/biome-palette'
import { itemTris, MOWN_M } from './verge-kit'
import { planSkirt, planSkirtSteps, SKIRT_CLUSTER, SKIRT_DEPTH_M, SKIRT_MAX_TRIS, type SkirtProbes } from './forest-skirt'

const HALF = 3.5
const L = 6000
const track = trackFromLocal([[0, 0], [L, 0]], () => 100)!
/** North wood: z > 40 for x 1000-3000; south wood: z < -60 for x 4000-5500 (a hard edge facing the road each); a pond and a house in front of the north wood */
const north = (x: number, z: number) => x >= 1000 && x < 3000 && z > 40
const south = (x: number, z: number) => x >= 4000 && x < 5500 && z < -60
const POND = { x0: 1500, x1: 1560, z0: 28, z1: 38 }
const HOUSE = { x0: 2200, x1: 2230, z0: 20, z1: 36 }
const inBox = (b: typeof POND, x: number, z: number, pad = 0) => x > b.x0 - pad && x < b.x1 + pad && z > b.z0 - pad && z < b.z1 + pad

function probes(biome: BiomeId = 'alpine-valley', wood: (x: number, z: number) => boolean = (x, z) => north(x, z) || south(x, z)): SkirtProbes {
  return {
    owns: (x) => x >= 0 && x < L,
    wood,
    open: (x, z) => !inBox(POND, x, z) && !inBox(HOUSE, x, z, 3),
    clear: (x, z, minEdge, r) => (Math.abs(z) - HALF < minEdge || inBox(HOUSE, x, z, 0.6 + r) || inBox(POND, x, z, r) ? null : 100),
    steep: () => false,
    biomeAt: () => ({ a: biome, b: null, t: 0 }),
  }
}
const lay = (seed = 5, density = 1, p = probes()) => planSkirt({ runs: [{ track, half: HALF }], probes: p, seed, density })

describe('forest skirt (F3)', () => {
  it('lays domes along a wood edge that faces the road, on the open side only', () => {
    const items = lay()
    expect(items.length).toBeGreaterThan(15)
    expect(items.every((i) => i.shape === 'dome')).toBe(true)
    for (const i of items) {
      expect(north(i.x, i.z) || south(i.x, i.z)).toBe(false)
      // Distance to the nearest wood edge: the north wood's foot is z = 40, the south wood's z = -60
      const d = i.z > 0 ? 40 - i.z : i.z + 60
      expect(d).toBeGreaterThan(0)
      expect(d).toBeLessThanOrEqual(SKIRT_DEPTH_M[1] + 0.5)
    }
    // Both edges got one, and nothing stands in front of open fields
    expect(items.some((i) => i.z > 0)).toBe(true)
    expect(items.some((i) => i.z < 0)).toBe(true)
    for (const i of items) expect((i.x > 700 && i.x < 3300) || (i.x > 3700 && i.x < 5800)).toBe(true)
  })

  it('sweeps clean: not on the road, shoulders or mown strip, not in the pond or beside a house', () => {
    for (const seed of [1, 2, 3, 4]) {
      for (const i of lay(seed)) {
        expect(Math.abs(i.z) - HALF).toBeGreaterThanOrEqual(MOWN_M)
        expect(inBox(POND, i.x, i.z)).toBe(false)
        expect(inBox(HOUSE, i.x, i.z, 0.6)).toBe(false)
      }
    }
  })

  it('clusters of 3-7 along the edge, deep 4-8 m', () => {
    const items = lay(2)
    const by = new Map<string, typeof items>()
    for (const i of items) by.set(`${i.run}:${i.s}:${Math.sign(i.z)}`, [...(by.get(`${i.run}:${i.s}:${Math.sign(i.z)}`) ?? []), i])
    expect(by.size).toBeGreaterThan(3)
    for (const c of by.values()) expect(c.length).toBeLessThanOrEqual(SKIRT_CLUSTER[1])
    const sizes = [...by.values()].map((c) => c.length)
    expect(sizes.reduce((a, b) => a + b, 0) / sizes.length).toBeGreaterThan(SKIRT_CLUSTER[0] - 1.2)
    // The band's depth: the deepest dome of the lot reaches into the 4-8 m band
    const depths = items.map((i) => (i.z > 0 ? 40 - i.z : i.z + 60))
    expect(Math.max(...depths)).toBeGreaterThan(SKIRT_DEPTH_M[0])
  })

  it('is seeded, capped in triangles, thinner on the base tier, and absent without a wood', () => {
    expect(lay(9)).toEqual(lay(9))
    const tris = (items: ReturnType<typeof lay>) => items.reduce((t, i) => t + itemTris(i), 0)
    expect(tris(lay(9))).toBeLessThanOrEqual(SKIRT_MAX_TRIS)
    expect(tris(lay(9, 0.5))).toBeLessThanOrEqual(SKIRT_MAX_TRIS * 0.5)
    expect(lay(9, 0)).toEqual([])
    expect(lay(9, 1, probes('temperate', () => false))).toEqual([])
    // A wood too far (beyond 200 m) gets none
    expect(lay(9, 1, probes('temperate', (x, z) => x > 1000 && x < 3000 && z > 260))).toEqual([])
  })
})

it('yields during long roadside scans and preserves deterministic placements', () => {
  const args = { runs: [{ track, half: HALF }], probes: probes(), seed: 5, density: 1 }
  const job = planSkirtSteps(args)
  let result = job.next()
  let pieces = 0
  while (!result.done) {
    pieces++
    result = job.next()
  }
  expect(pieces).toBeGreaterThan(10)
  expect(result.value).toEqual(lay())
})
