import { describe, expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import type { BuiltGrid } from '../shared/city-far'
import { GRAIN_MERGE_FULL, SKY_MAX_H, coreAmount, placeRank, skyHeight, skylineBlocks, type SkyCtx } from './far-skyline'

const grid = (w: number, h: number, f: (c: number, r: number) => number, hg = 0): BuiltGrid => {
  const frac = new Uint8Array(w * h)
  const hgt = new Uint8Array(w * h)
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    frac[r * w + c] = f(c, r)
    hgt[r * w + c] = f(c, r) ? hg : 0
  }
  return { west: 0, north: 0, dLng: 1 / 300, dLat: 1 / 300, w, h, res: 300, frac, hgt, heightUnitM: 1 }
}

// 1 degree = 300 cells = 90 km in this flat fake: x = lng * 90000 / 1, z = -lat * 90000
const ctxOf = (g: BuiltGrid, over: Partial<SkyCtx> = {}): SkyCtx => ({
  grids: [g],
  toLocal: (lng, lat) => [lng * 90000, -lat * 90000],
  density: (x, z, r) => {
    const c = Math.floor(x / 300)
    const row = Math.floor(z / 300)
    let s = 0
    let n = 0
    const k = Math.max(1, Math.round(r / 300))
    for (let dr = -k; dr <= k; dr++) for (let dc = -k; dc <= k; dc++) {
      const cc = c + dc
      const rr = row + dr
      n++
      if (cc >= 0 && rr >= 0 && cc < g.w && rr < g.h) s += g.frac[rr * g.w + cc] / 100
    }
    return s / n
  },
  centre: { x: 0, z: 0 },
  skip: null,
  cap: 100000,
  ...over,
})

describe('far skyline', () => {
  it('ranks a city above a village and a centre above a suburb', () => {
    expect(placeRank(0.005)).toBe(0)
    expect(placeRank(0.3)).toBe(1)
    expect(placeRank(0.1)).toBeGreaterThan(0.2)
    expect(coreAmount(0.1)).toBe(0)
    expect(coreAmount(0.7)).toBe(1)
  })

  it('climbs with the core, capped, and a tower stands over its neighbours', () => {
    const suburb = skyHeight(6.5, 0, 0.5, 0.1, 0.5)
    const centre = skyHeight(6.5, 1, 1, 0.1, 0.5)
    expect(centre).toBeGreaterThan(suburb * 2)
    expect(skyHeight(6.5, 1, 1, 0.99, 1)).toBeGreaterThan(centre)
    expect(skyHeight(80, 1, 1, 0.99, 1)).toBe(SKY_MAX_H)
  })

  it('stands blocks only where it is built, denser first, at most the cap', () => {
    const g = grid(60, 60, (c, r) => (c >= 20 && c < 40 && r >= 20 && r < 40 ? 80 : c === 5 && r === 5 ? 3 : 0), 12)
    const all = runSync(skylineBlocks(ctxOf(g)))
    expect(all.length).toBe(400)
    expect(all.every((b) => b.h > 0 && b.w > 0 && b.d > 0)).toBe(true)
    const capped = runSync(skylineBlocks(ctxOf(g, { cap: 50 })))
    expect(capped.length).toBe(50)
    expect(capped[0].score).toBeGreaterThanOrEqual(capped[49].score)
  })

  it('leaves the rectangle the R2 blocks cover to them', () => {
    const g = grid(60, 60, () => 80, 10)
    const all = runSync(skylineBlocks(ctxOf(g)))
    const inner = runSync(skylineBlocks(ctxOf(g, { skip: { x0: 3000, z0: 3000, x1: 9000, z1: 9000 } })))
    expect(inner.length).toBeLessThan(all.length)
    expect(inner.some((b) => b.x > 3500 && b.x < 8500 && b.z > 3500 && b.z < 8500)).toBe(false)
  })

  it('groups far cells into one to four 900 m blocks', () => {
    const g = grid(60, 60, () => 80, 10)
    const near = runSync(skylineBlocks(ctxOf(g, { centre: { x: 8000, z: 8000 } })))
    const far = runSync(skylineBlocks(ctxOf(g, { centre: { x: 8000 + 60000, z: 8000 } })))
    expect(far.length).toBeLessThan(near.length)
    expect(far.length).toBeGreaterThan(0)
  })


  it('LV7 grain: 300 m blocks to the whole reach, turned any way, dense centres as two blocks', () => {
    const g = grid(60, 60, (c, r) => (c >= 20 && c < 40 && r >= 20 && r < 40 ? 80 : c >= 45 && c < 50 && r >= 45 && r < 50 ? 12 : 0), 12)
    const farC = { centre: { x: 8000 + 60000, z: 8000 } }
    const coarse = runSync(skylineBlocks(ctxOf(g, farC)))
    const grain = runSync(skylineBlocks(ctxOf(g, { ...farC, grain: true })))
    // Every built cell stands as its own block, the dense centre as two (the square's rim may stay single)
    expect(grain.length).toBeGreaterThan(425)
    expect(grain.length).toBeLessThanOrEqual(400 * 2 + 25)
    expect(grain.length).toBeGreaterThan(coarse.length * 4)
    expect(grain.every((b) => b.w <= 300 && b.d <= 300 && b.h > 0)).toBe(true)
    expect(Math.max(...grain.map((b) => b.rot))).toBeGreaterThan(0.6)
    // Same blocks on a rebuild
    expect(runSync(skylineBlocks(ctxOf(g, { ...farC, grain: true })))).toEqual(grain)
    // Off: as before
    expect(runSync(skylineBlocks(ctxOf(g, { ...farC, grain: false })))).toEqual(coarse)
  })

  it('LV8 merge: far cells stand as one block filling the cell, barely turned; near cells keep the LV7 grain', () => {
    const g = grid(60, 60, (c, r) => (c >= 20 && c < 40 && r >= 20 && r < 40 ? 80 : 0), 12)
    const farC = { centre: { x: 8000 + 60000, z: 8000 } }
    const grain = runSync(skylineBlocks(ctxOf(g, { ...farC, grain: true })))
    const merged = runSync(skylineBlocks(ctxOf(g, { ...farC, grain: true, merge: true })))
    expect(merged.length).toBe(400)
    expect(merged.length).toBeLessThan(grain.length)
    expect(merged.every((b) => Math.hypot(b.x - farC.centre.x, b.z - farC.centre.z) > GRAIN_MERGE_FULL)).toBe(true)
    expect(merged.every((b) => b.w > 280 && b.d > 280 && b.w <= 300 && Math.abs(b.rot) <= 0.16)).toBe(true)
    expect(runSync(skylineBlocks(ctxOf(g, { ...farC, grain: true, merge: true })))).toEqual(merged)
    // Near the build centre the merge leaves the grain as it was
    const nearC = { centre: { x: 9000, z: 9000 } }
    expect(runSync(skylineBlocks(ctxOf(g, { ...nearC, grain: true, merge: true })))).toEqual(runSync(skylineBlocks(ctxOf(g, { ...nearC, grain: true }))))
  })
})
