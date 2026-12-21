import { describe, expect, it } from 'vitest'
import { curvatureDrop, horizonGrid, horizonPlan, horizonTris, patchGrid, patchHeightAt, peakPlan, pickPeaks, ringHeightAt, ringRadii } from './horizon'

describe('the horizon ring', () => {
  it('stays inside the phone budget on Low and grows with the detail', () => {
    const low = horizonPlan({ terrainDensity: 1, drawDistance: 1 })
    const ultra = horizonPlan({ terrainDensity: 2.5, drawDistance: 1.6 })
    expect(low.reachM).toBe(90000)
    expect(ultra.reachM).toBe(110000)
    expect(horizonTris(low)).toBeLessThanOrEqual(1500)
    expect(horizonTris(ultra)).toBeLessThanOrEqual(6000)
    expect(horizonTris(ultra)).toBeGreaterThan(horizonTris(low))
  })
  it('rings grow geometrically from the inner radius to the reach', () => {
    const r = ringRadii({ segs: 8, rings: 4, innerM: 10000, reachM: 160000 })
    expect(r.map(Math.round)).toEqual([10000, 20000, 40000, 80000, 160000])
  })
  it('the Earth drops ~680 m at 100 km with refraction', () => {
    expect(curvatureDrop(100000)).toBeGreaterThan(650)
    expect(curvatureDrop(100000)).toBeLessThan(700)
  })
  it('heights come from the DEM, sunk under the nearer layer, upward-facing triangles', () => {
    const plan = { segs: 16, rings: 3, innerM: 9000, reachM: 60000 }
    const { pos, idx } = horizonGrid({ plan, cx: 0, cz: 0, heightAt: (x) => (x > 0 ? 1000 : 200), sinkAt: (x, z) => (Math.hypot(x, z) < 20000 ? 500 : 0), floorY: -10 })
    expect(pos.length).toBe(4 * 16 * 3)
    expect(idx.length).toBe(3 * 16 * 6)
    // Inner ring (9 km) sunk, outer ring true
    expect(pos[1]).toBe(500)
    expect(pos[(3 * 16) * 3 + 1]).toBe(1000)
    // Every triangle faces up
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => [pos[3 * i], pos[3 * i + 2]])
      const cross = (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])
      expect(cross).toBeGreaterThan(0)
    }
  })
})

describe('peak patches', () => {
  it('picks the summits standing highest over the horizon, apart', () => {
    const pts = [
      { x: 45000, z: 0, h: 4300 },
      { x: 46000, z: 1000, h: 4200 },
      { x: 0, z: 30000, h: 2500 },
      { x: 0, z: -12000, h: 3000 },
      { x: -50000, z: 0, h: 800 },
    ]
    const p = pickPeaks(pts, { x: 0, y: 0, z: 0 }, 3, { minRiseM: 1200, minDistM: 16000, sepM: 14000 })
    expect(p.map((q) => q.h)).toEqual([4300, 2500])
  })
  it('a patch is a grid with a skirt, upward-facing', () => {
    const { pos, idx } = patchGrid(0, 0, 1000, 250, () => 100, () => 0, 50)
    expect(pos.length).toBe(25 * 3)
    expect(idx.length).toBe(16 * 6)
    expect(pos[1]).toBe(50)
    expect(pos[(2 * 5 + 2) * 3 + 1]).toBe(100)
    for (let t = 0; t < idx.length; t += 3) {
      const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]].map((i) => [pos[3 * i], pos[3 * i + 2]])
      expect((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])).toBeGreaterThan(0)
    }
  })
  it('Low gets one patch, the rich tiers three', () => {
    expect(peakPlan({ terrainDensity: 1, drawDistance: 1 }).count).toBe(1)
    expect(peakPlan({ terrainDensity: 2.5, drawDistance: 1.6 }).count).toBe(3)
  })
})

/** The highest triangle of (pos, idx) over (x, z) by brute force, null off the mesh */
function drawnBrute(pos: Float32Array, idx: Uint32Array, x: number, z: number): number | null {
  let best: number | null = null
  for (let t = 0; t < idx.length; t += 3) {
    const [a, b, c] = [idx[t], idx[t + 1], idx[t + 2]]
    const d = (pos[3 * b + 2] - pos[3 * c + 2]) * (pos[3 * a] - pos[3 * c]) + (pos[3 * c] - pos[3 * b]) * (pos[3 * a + 2] - pos[3 * c + 2])
    const u = ((pos[3 * b + 2] - pos[3 * c + 2]) * (x - pos[3 * c]) + (pos[3 * c] - pos[3 * b]) * (z - pos[3 * c + 2])) / d
    const v = ((pos[3 * c + 2] - pos[3 * a + 2]) * (x - pos[3 * c]) + (pos[3 * a] - pos[3 * c]) * (z - pos[3 * c + 2])) / d
    const w = 1 - u - v
    if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue
    const h = u * pos[3 * a + 1] + v * pos[3 * b + 1] + w * pos[3 * c + 1]
    if (best === null || h > best) best = h
  }
  return best
}

describe('the drawn ground of the ring and the peak patches (what far blocks stand on)', () => {
  // A ridged land: 200 m valleys between 1400 m crests every 3 km
  const land = (x: number, z: number) => 800 + 600 * Math.sin(x / 480) * Math.cos(z / 520)
  it('the ring height is its own triangles, not the DEM at the point', () => {
    const plan = { segs: 64, rings: 12, innerM: 9000, reachM: 110000 }
    const cx = 300
    const cz = -700
    const { pos, idx } = horizonGrid({ plan, cx, cz, heightAt: land, sinkAt: () => 0, floorY: -10 })
    let worstDem = 0
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let k = 0; k < 400; k++) {
      const r = 9000 + rnd() * 99000
      const a = rnd() * Math.PI * 2
      const x = cx + Math.cos(a) * r
      const z = cz + Math.sin(a) * r
      const want = drawnBrute(pos, idx, x, z)
      const got = ringHeightAt(pos, plan, cx, cz, x, z)
      if (want === null) continue
      expect(got).not.toBeNull()
      expect(Math.abs((got as number) - want)).toBeLessThan(0.01)
      worstDem = Math.max(worstDem, want - land(x, z))
    }
    // The DEM at a point lies hundreds of metres under the ring's triangle there: a block on the DEM is buried
    expect(worstDem).toBeGreaterThan(300)
    // Inside the inner ring and past the reach: none
    expect(ringHeightAt(pos, plan, cx, cz, cx + 1000, cz)).toBeNull()
    expect(ringHeightAt(pos, plan, cx, cz, cx + 120000, cz)).toBeNull()
  })
  it('a peak patch height is its own triangles, skirt included, null off the patch', () => {
    const { pos, idx } = patchGrid(5000, -3000, 16000, 200, land, () => 0, 450)
    let seed = 11
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (let k = 0; k < 300; k++) {
      const x = 5000 - 8000 + rnd() * 16000
      const z = -3000 - 8000 + rnd() * 16000
      const want = drawnBrute(pos, idx, x, z)
      const got = patchHeightAt(pos, 5000, -3000, 16000, 200, x, z)
      expect(want).not.toBeNull()
      expect(Math.abs((got as number) - (want as number))).toBeLessThan(0.01)
    }
    expect(patchHeightAt(pos, 5000, -3000, 16000, 200, 5000 + 8100, -3000)).toBeNull()
  })
})
