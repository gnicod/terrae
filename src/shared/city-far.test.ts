import { describe, expect, it } from 'vitest'
import { builtGridOf, cellBlocks, cellHash, cityCells, cityFadeOverHouses, cityTierFor, decodeRleBytes, CITY_FADE_FREE, MIN_HEIGHT_M, OUTSIDE, type BuiltGrid } from './city-far'

/** The backend's encoding (landcover-grid encodeRle) */
function encodeRle(cells: Uint8Array): Uint8Array {
  const out: number[] = []
  let i = 0
  while (i < cells.length) {
    const v = cells[i]
    let e = i + 1
    while (e < cells.length && cells[e] === v) e++
    out.push(v)
    let n = e - i
    while (n >= 128) {
      out.push((n & 127) | 128)
      n >>>= 7
    }
    out.push(n)
    i = e
  }
  return Uint8Array.from(out)
}
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))

function grid(w: number, h: number, f: (c: number, r: number) => number, hm: (c: number, r: number) => number): BuiltGrid {
  const frac = new Uint8Array(w * h)
  const hgt = new Uint8Array(w * h)
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    frac[r * w + c] = f(c, r)
    hgt[r * w + c] = hm(c, r)
  }
  return { west: 2, north: 41.5, dLng: 0.0018, dLat: 0.00135, w, h, res: 150, frac, hgt, heightUnitM: 0.5 }
}

describe('the built-up answer', () => {
  it('decodes the run-length encoding, long runs included', () => {
    const cells = new Uint8Array(1000)
    cells.fill(255, 0, 300)
    cells.fill(40, 300, 301)
    cells.fill(0, 301, 1000)
    expect([...decodeRleBytes(encodeRle(cells), 1000)]).toEqual([...cells])
  })

  it('reads a well-formed answer and refuses anything else', () => {
    const f = Uint8Array.from([255, 10, 80, 0])
    const h = Uint8Array.from([0, 12, 40, 0])
    const g = builtGridOf({ v: 1, west: 2, north: 41, dLng: 0.002, dLat: 0.001, w: 2, h: 2, res: 150, heightUnitM: 0.5, frac: b64(encodeRle(f)), hgt: b64(encodeRle(h)) })
    expect(g).not.toBeNull()
    expect([...g!.frac]).toEqual([...f])
    expect([...g!.hgt]).toEqual([...h])
    expect(builtGridOf(null)).toBeNull()
    expect(builtGridOf({ v: 2 })).toBeNull()
    expect(builtGridOf({ v: 1, west: 2, north: 41, dLng: 0, dLat: 0.001, w: 2, h: 2, res: 150, heightUnitM: 0.5, frac: '', hgt: '' })).toBeNull()
  })
})

describe('the distant cities by tier', () => {
  it('Low merges cells two by two and keeps few blocks; denser and split from Ultra', () => {
    const low = cityTierFor(1)
    const high = cityTierFor(1.3)
    const ultra = cityTierFor(1.6)
    const epic = cityTierFor(2.4)
    expect(low.agg).toBe(2)
    expect(high.agg).toBe(1)
    expect(low.maxBlocks).toBeLessThanOrEqual(2500)
    expect(low.split || high.split).toBe(false)
    expect(ultra.split && epic.split).toBe(true)
    expect(epic.maxBlocks).toBeGreaterThan(ultra.maxBlocks)
    expect(epic.minF).toBeLessThan(low.minF)
  })

  it('takes cells over the threshold inside the box, merged on a grid fixed to the answer', () => {
    // A 10 x 10 town at 50 %, 20 m, in a 40 x 40 grid; outside the corridor on the left edge
    const g = grid(40, 40, (c, r) => (c === 0 ? OUTSIDE : c >= 16 && c < 26 && r >= 16 && r < 26 ? 50 : 2), () => 40)
    const box = { west: 2, east: 2 + 40 * g.dLng, south: 41.5 - 40 * g.dLat, north: 41.5 }
    const one = cityCells(g, { agg: 1, minF: 0.05 }, box)
    expect(one.length).toBe(100)
    expect(one.every((c) => c.f === 0.5 && c.h === 20)).toBe(true)
    const two = cityCells(g, { agg: 2, minF: 0.05 }, box)
    expect(two.length).toBe(25)
    // A box over part of the grid snaps to the same merged cells
    const part = cityCells(g, { agg: 2, minF: 0.05 }, { ...box, west: 2 + 17.3 * g.dLng })
    for (const c of part) expect(two.some((d) => d.ix === c.ix && d.iy === c.iy && d.f === c.f)).toBe(true)
  })

  it('a cell gives the same blocks every time, inside the cell, the built area kept', () => {
    const c = { lng: 2.1, lat: 41.4, f: 0.4, h: 18, ix: 17, iy: 42 }
    const a = cellBlocks(c, 150, { split: false, splitF: 1 })
    expect(a).toEqual(cellBlocks(c, 150, { split: false, splitF: 1 }))
    expect(a.length).toBe(1)
    const b = a[0]
    expect(b.w * b.d).toBeCloseTo(0.4 * 150 * 150, -2)
    expect(Math.abs(b.ox) + b.w / 2).toBeLessThanOrEqual(75 + 1e-6)
    expect(b.h).toBeGreaterThan(18 * 0.8)
    // Split: four blocks with streets between them, each inside its quarter
    const q = cellBlocks(c, 150, { split: true, splitF: 0.3 })
    expect(q.length).toBe(4)
    for (const s of q) expect(Math.max(s.w, s.d)).toBeLessThanOrEqual(150 * 0.46 + 1e-6)
    // Unknown height: a house's; never lower than the floor
    const lowC = cellBlocks({ ...c, h: 0, f: 0.06 }, 150, { split: false, splitF: 1 })[0]
    expect(lowC.h).toBeGreaterThanOrEqual(MIN_HEIGHT_M)
  })

  it('hashes cells evenly and deterministically', () => {
    let s = 0
    for (let i = 0; i < 2000; i++) s += cellHash(i, i * 7, 3)
    expect(s / 2000).toBeGreaterThan(0.45)
    expect(s / 2000).toBeLessThan(0.55)
    expect(cellHash(5, 9, 1)).toBe(cellHash(5, 9, 1))
    expect(cellHash(5, 9, 1)).not.toBe(cellHash(5, 9, 2))
  })

  it('blocks rise from 0.9 km on free ground, and only as the houses go where the corridor has them', () => {
    expect(CITY_FADE_FREE[0]).toBeGreaterThanOrEqual(800)
    const [a, b] = cityFadeOverHouses(6500)
    expect(a).toBeGreaterThan(5000)
    expect(b).toBeLessThan(6500)
    expect(b).toBeGreaterThan(a)
  })
})
