import { describe, expect, it } from 'vitest'
import { horizonGrid, horizonGridSteps, horizonPlan } from '../shared/horizon'
import { BASE_CAMERA_FAR_M, LONG_LAYERS, altStretch, cameraFarFor, crestHeight, denseRing, layerAt, longFog, longViewPlan } from './long-view'

const STEPS = [1800, 3900, 17500, 50000]
const HIGH = { terrainDensity: 1.8, drawDistance: 1.3 }

describe('long view haze', () => {
  it('climbs with distance and ends on the haze at the ring edge', () => {
    let prev = -1
    for (let d = 0; d <= 110000; d += 500) {
      const f = longFog(d, d, STEPS, 1, 110000)
      expect(f).toBeGreaterThanOrEqual(prev - 1e-9)
      prev = f
    }
    expect(longFog(110000, 110000, STEPS, 1, 110000)).toBeCloseTo(1, 5)
  })

  it('keeps high ranges at 60-100 km off the plain haze while the low ground behind them melts', () => {
    // 2500 m over the haze floor: F5's hazeDepth shortens the depth 2.2 times
    for (const d of [60000, 80000, 100000]) {
      const f = longFog(d, d / 2.2, STEPS, 1, 110000)
      expect(f).toBeGreaterThan(0.6)
      expect(f).toBeLessThan(0.86)
    }
    expect(longFog(90000, 90000, STEPS, 1, 110000)).toBeGreaterThan(0.97)
  })

  it('starts with the PF3 quarter steps, so the join with the near fog shows no new value', () => {
    expect(longFog(3000, 3000, STEPS, 1, 110000)).toBeCloseTo(0.25, 3)
    expect(longFog(6000, 6000, STEPS, 1, 110000)).toBeCloseTo(0.5, 3)
    expect(LONG_LAYERS.reduce((a, l) => a + l[0], 0)).toBeCloseTo(1, 9)
  })

  it('lays the layers in order', () => {
    const at = LONG_LAYERS.map((l) => layerAt(STEPS, l))
    for (let k = 1; k < at.length; k++) expect(at[k]).toBeGreaterThan(at[k - 1])
  })

  it('stretches the bands with the eye height', () => {
    expect(altStretch(0)).toBe(1)
    expect(altStretch(1500)).toBeGreaterThan(1.2)
    expect(altStretch(5000)).toBeCloseTo(1.5, 5)
    expect(longFog(52000, 52000, STEPS, altStretch(1500), 150000)).toBeLessThan(longFog(52000, 52000, STEPS, 1, 150000))
  })
})

describe('long view plan', () => {
  it('keeps High on the ground at its reach, with the denser ring (LV2: 104 x 15 -> 256 x 30)', () => {
    const base = horizonPlan(HIGH)
    expect([base.segs, base.rings]).toEqual([104, 15])
    const p = longViewPlan(base, HIGH, 2)
    expect(p.reachM).toBe(base.reachM)
    expect(p.innerM).toBe(base.innerM)
    expect([p.segs, p.rings]).toEqual([256, 30])
    expect(p.maxTiles).toBe(16)
    expect(cameraFarFor(p.reachM)).toBe(BASE_CAMERA_FAR_M)
  })

  it('makes every tier denser by the same factors, segments a multiple of 8', () => {
    for (const geo of [{ terrainDensity: 1, drawDistance: 1 }, { terrainDensity: 1, drawDistance: 1.3 }, HIGH, { terrainDensity: 5, drawDistance: 2.4 }]) {
      const base = horizonPlan(geo)
      const d = denseRing(base)
      expect(d.segs % 8).toBe(0)
      expect(d.segs).toBeGreaterThanOrEqual(base.segs * 2.3)
      expect(d.rings).toBe(base.rings * 2)
    }
  })

  it('reaches further when flying (when grown), with the ring spacing kept', () => {
    const base = horizonPlan(HIGH)
    expect(longViewPlan(base, HIGH, 1500).reachM).toBe(base.reachM) // LONG_VIEW_GROW is off by default
    const p = longViewPlan(base, HIGH, 1500, true)
    expect(p.reachM).toBeCloseTo(148500, 0)
    expect(p.rings).toBe(34)
    expect(p.maxTiles).toBe(25)
    expect(cameraFarFor(p.reachM)).toBeGreaterThan(p.reachM)
  })

  it('gives Ultra and Epic more reach, capped', () => {
    const ultra = { terrainDensity: 2.5, drawDistance: 1.6 }
    const epic = { terrainDensity: 5, drawDistance: 2.4 }
    expect(longViewPlan(horizonPlan(ultra), ultra, 0, true).reachM).toBe(150000)
    expect(longViewPlan(horizonPlan(epic), epic, 0, true).reachM).toBe(180000)
    expect(longViewPlan(horizonPlan(epic), epic, 3000, true).reachM).toBe(220000)
  })
})

describe('dense ring in pieces', () => {
  it('builds the same grid as the one-piece builder, and yields', () => {
    const plan = denseRing(horizonPlan(HIGH))
    const input = { plan, cx: 100, cz: -50, heightAt: (x: number, z: number) => (x * 0.013 + z * 0.007) % 900, sinkAt: (x: number) => (x > 0 ? 40 : 0), floorY: -2 }
    const one = horizonGrid(input)
    const g = horizonGridSteps(input, 1024)
    let pieces = 0
    let r = g.next()
    while (!r.done) {
      pieces++
      r = g.next()
    }
    expect(pieces).toBeGreaterThanOrEqual(7)
    expect(Array.from(r.value.pos)).toEqual(Array.from(one.pos))
    expect(Array.from(r.value.idx)).toEqual(Array.from(one.idx))
    expect(r.value.idx.length / 3).toBe(2 * 256 * 30)
  })
})

describe('crest height', () => {
  const plan = horizonPlan(HIGH)
  // A ridge along x = 63 km, 2 km wide, 2500 m high, on 500 m ground
  const ridge = (x: number) => (Math.abs(x - 63000) < 1000 ? 2500 : 500)
  it('keeps the point height inside the R2 square', () => {
    expect(crestHeight((x) => ridge(x), plan, 0, 0, 20000, 0, 25000)).toBe(500)
  })
  it('lifts a far vertex next to a ridge it would miss', () => {
    // The vertex at 58 km misses the ridge; the taps towards the next ring (68.5 km, q ~ 1.18) reach over it
    expect(crestHeight((x) => ridge(x), plan, 0, 0, 58000, 0, 25000)).toBe(2500)
  })
  it('passes a hole through', () => {
    expect(crestHeight(() => null, plan, 0, 0, 58000, 0, 25000)).toBeNull()
  })
})
