import { describe, expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import { buildFarTerrain, farGridStep, farHeightAt, openSeaFrom, seaQuads } from './far-terrain'

const clip = { minX: -2000, minZ: -2000, maxX: 2000, maxZ: 2000 }

describe('farGridStep', () => {
  it('is 360 m at density 1 and finer, never under 160, on denser tiers', () => {
    expect(farGridStep(1)).toBe(360)
    expect(farGridStep(4)).toBe(180)
    expect(farGridStep(100)).toBe(160)
  })
})

describe('buildFarTerrain', () => {
  it('puts vertices on a lattice fixed to the origin, whatever the clip', () => {
    const a = runSync(buildFarTerrain({ clip, step: 400, heightAt: () => 10, seaY: 0 }))
    const b = runSync(buildFarTerrain({ clip: { ...clip, minX: -2100, minZ: -2300 }, step: 400, heightAt: () => 10, seaY: 0 }))
    expect(Math.abs((a.x0 / 400) % 1)).toBe(0)
    expect(Math.abs((b.x0 / 400) % 1)).toBe(0)
    expect(Math.abs((b.z0 / 400) % 1)).toBe(0)
    expect(a.nx).toBe(11)
  })

  it('draws a quad only where its four corners have a height', () => {
    const t = runSync(buildFarTerrain({ clip, step: 400, heightAt: (x) => (x < 0 ? 5 : null), seaY: 0 }))
    // Columns at x < 0 hold heights: 5 columns (-2000..0 exclusive of 0), quads between them 4 columns of 10 rows
    expect(t.idx.length / 6).toBe(4 * 10)
    expect(Number.isNaN(t.h[t.nx - 1])).toBe(true)
  })

  it('has a low surface that never rises over the heights around it', () => {
    const peak = (x: number, z: number) => 100 + (Math.abs(x) < 50 && Math.abs(z) < 50 ? 300 : 0)
    const t = runSync(buildFarTerrain({ clip, step: 400, heightAt: peak, seaY: 0 }))
    const c = (t.nz >> 1) * t.nx + (t.nx >> 1)
    expect(t.h[c]).toBe(400)
    expect(t.low[c]).toBe(100)
    for (let q = 0; q < t.h.length; q++) expect(t.low[q]).toBeLessThanOrEqual(t.h[q])
  })

  it('finds the sea reached from the edge, not an inland hollow', () => {
    // Open sea in the south (z > 800), a deep hollow inland at the middle (a quarry below sea level)
    const ground = (x: number, z: number) => (z > 800 ? -60 : Math.abs(x) < 300 && Math.abs(z + 600) < 300 ? -40 : 30)
    const t = runSync(buildFarTerrain({ clip, step: 200, heightAt: ground, seaY: 0 }))
    expect(t.sea).not.toBeNull()
    const at = (x: number, z: number) => t.sea![Math.round((z - t.z0) / t.step) * t.nx + Math.round((x - t.x0) / t.step)]
    expect(at(0, 1600)).toBe(1)
    expect(at(0, -600)).toBe(0)
    expect(at(0, 0)).toBe(0)
    const q = seaQuads(t, 0)
    expect(q.length).toBeGreaterThan(20)
  })

  it('takes the sea from where the DEM ends too', () => {
    const t = runSync(buildFarTerrain({ clip, step: 200, heightAt: (x, z) => (x > 1000 ? null : z > 0 ? -50 : 20), seaY: 0 }))
    expect(t.sea).not.toBeNull()
  })

  it('has no sea on land, nor in a hollow too small to be one', () => {
    expect(runSync(buildFarTerrain({ clip, step: 200, heightAt: () => 300, seaY: 0 })).sea).toBeNull()
    const pit = runSync(buildFarTerrain({ clip, step: 200, heightAt: (x, z) => (Math.abs(x) < 250 && Math.abs(z) < 250 ? -30 : 10), seaY: 0 }))
    expect(pit.sea).toBeNull()
  })

  it('reads the drawn surface back with farHeightAt', () => {
    const t = runSync(buildFarTerrain({ clip, step: 400, heightAt: (x) => x / 10, seaY: 0 }))
    expect(farHeightAt(t, 100, 100)).toBeCloseTo(10, 4)
    expect(farHeightAt(t, -1500, 700)).toBeCloseTo(-150, 4)
    expect(farHeightAt(t, 5000, 0)).toBeNull()
  })
})

describe('openSeaFrom', () => {
  it('is null with nothing wet', () => {
    expect(openSeaFrom(new Float32Array(16).fill(5), 4, 4, 0)).toBeNull()
  })
})
