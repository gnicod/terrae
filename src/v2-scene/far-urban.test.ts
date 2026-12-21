import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { localProjection } from '../shared/projection'
import { OUTSIDE, type BuiltGrid } from '../shared/city-far'
import { URBAN_BOX_DEG, URBAN_PEAK_K, UrbanGrids, builtPeak, builtSat, urbanAmount, urbanBoxes, urbanTint } from './far-urban'

const grid = (w: number, h: number, f: (c: number, r: number) => number): BuiltGrid => {
  const frac = new Uint8Array(w * h)
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) frac[r * w + c] = f(c, r)
  return { west: 7, north: 44, dLng: 0.01, dLat: 0.01, w, h, res: 300, frac, hgt: new Uint8Array(w * h), heightUnitM: 0.5 }
}

describe('far urban share', () => {
  it('sums the built share, outside counting as none', () => {
    const g = grid(3, 2, (c) => (c === 2 ? OUTSIDE : 50))
    const sat = builtSat(g)
    // (w + 1) x (h + 1), the last corner = the whole sum: 4 cells of 0.5
    expect(sat.length).toBe(12)
    expect(sat[11]).toBeCloseTo(2)
  })

  it('keeps the largest share of each 3 x 3 (a village stays a dot of town under a wide filter)', () => {
    const g = grid(5, 5, (c, r) => (c === 2 && r === 2 ? 30 : c === 4 ? OUTSIDE : 0))
    const p = builtPeak(g)
    expect(p[1 * 5 + 1]).toBe(30)
    expect(p[2 * 5 + 3]).toBe(30)
    expect(p[0]).toBe(0)
    expect(p[4]).toBe(0)
    expect(URBAN_PEAK_K * 0.3).toBeGreaterThan(0.1)
  })

  it('lists the lattice boxes nearest first', () => {
    const b = urbanBoxes(7.25, 43.6, 0.7, 0.5)
    expect(b[0].west).toBeCloseTo(Math.floor(7.25 / URBAN_BOX_DEG) * URBAN_BOX_DEG, 4)
    expect(b[0].south).toBeCloseTo(Math.floor(43.6 / URBAN_BOX_DEG) * URBAN_BOX_DEG, 4)
    expect(new Set(b.map((x) => x.key)).size).toBe(b.length)
  })

  it('reads the share of a fetched box and averages it over a wide filter', async () => {
    const proj = localProjection(7.2, 43.6)
    // A 0.8 degree box: the west half at 60 %, the east half empty
    const n = 80
    const g = { v: 1, credit: 'x', res: 300, corridorM: 0, west: 6.4, north: 44.0, dLng: 0.01, dLat: 0.01, w: n, h: n, heightUnitM: 0.5 }
    const rle = (v: number, len: number) => [v, ...(len >= 0x80 ? [(len & 0x7f) | 0x80, len >> 7] : [len])]
    const row: number[] = [...rle(60, n / 2), ...rle(0, n / 2)]
    const all: number[] = []
    for (let r = 0; r < n; r++) all.push(...row)
    const b64 = btoa(String.fromCharCode(...all))
    const zero = btoa(String.fromCharCode(...rle(0, n * n)))
    const fetchImpl = ((u: string) => Promise.resolve(new Response(JSON.stringify(u.includes('bbox=6.4000,43.2000,7.1999') ? { ...g, frac: b64, hgt: zero } : null), { status: 200 }))) as unknown as typeof fetch
    const u = new UrbanGrids('http://x/v1', proj, fetchImpl)
    await u.ensure(0, 0, new AbortController().signal)
    expect(u.stats().held).toBe(1)
    expect(u.version).toBe(1)
    const [xw, zw] = proj.toLocal(6.6, 43.6)
    expect(u.density(xw, zw, 100)).toBeCloseTo(0.6, 2)
    const [xe, ze] = proj.toLocal(7.0, 43.6)
    expect(u.density(xe, ze, 100)).toBeCloseTo(0, 2)
    // On the line between the halves a wide filter sees half of each
    const [xm, zm] = proj.toLocal(6.8, 43.6)
    expect(u.density(xm, zm, 3000)).toBeGreaterThan(0.2)
    expect(u.density(xm, zm, 3000)).toBeLessThan(0.4)
    // Away from the line the wide filter sees the 60 % half's peak, kept at URBAN_PEAK_K of it
    const [xq, zq] = proj.toLocal(6.75, 43.6)
    expect(u.density(xq, zq, 3000)).toBeGreaterThanOrEqual(URBAN_PEAK_K * 0.6 - 1e-6)
  })

  it('turns full town ground pale and leaves the countryside alone', () => {
    expect(urbanAmount(0)).toBe(0)
    expect(urbanAmount(0.6)).toBe(1)
    const green = new THREE.Color(0.1, 0.2, 0.06)
    expect(urbanTint(green.clone(), 0.01, 0, 0).equals(green)).toBe(true)
    const town = urbanTint(green.clone(), 0.6, 0, 0)
    expect(town.r).toBeGreaterThan(0.4)
    expect(town.r).toBeGreaterThan(town.g * 0.95)
  })
})
