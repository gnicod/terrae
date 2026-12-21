import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import {
  cellBounds, cellEdgePoints, cellFromKey, cellKey, cellIndex, cellIndexOf, cellIndexX, cellIndexY, cellKeyOfIndex, cellOf, nearestCellKey, neighbours, type CellId,
} from './cells'

const proj = localProjection(6.13, 45.9)

describe('cells', () => {
  it('cellOf is the z14 tile under the point and its bounds hold it', () => {
    for (const [x, z] of [[0, 0], [1234, -5678], [-3000, 4000], [9000, 9000]]) {
      const c = cellOf(x, z, proj)
      expect(c.z).toBe(14)
      const b = cellBounds(c, proj)
      expect(x).toBeGreaterThanOrEqual(b.minX - 1)
      expect(x).toBeLessThanOrEqual(b.maxX + 1)
      expect(z).toBeGreaterThanOrEqual(b.minZ - 1)
      expect(z).toBeLessThanOrEqual(b.maxZ + 1)
    }
  })

  it('a cell is about 1.7 km at 46 N', () => {
    const b = cellBounds(cellOf(0, 0, proj), proj)
    expect(b.maxX - b.minX).toBeGreaterThan(1500)
    expect(b.maxX - b.minX).toBeLessThan(1900)
    expect(b.maxZ - b.minZ).toBeGreaterThan(1500)
    expect(b.maxZ - b.minZ).toBeLessThan(1900)
  })

  it('bounds of neighbours touch (east of A starts where A ends, to a metre)', () => {
    const a = cellOf(0, 0, proj)
    const e = { ...a, x: a.x + 1 }
    expect(Math.abs(cellBounds(e, proj).minX - cellBounds(a, proj).maxX)).toBeLessThan(1)
  })

  it('keys round trip', () => {
    const c = cellOf(100, 200, proj)
    expect(cellFromKey(cellKey(c))).toEqual(c)
  })

  it('neighbours(c, r) is the (2r+1)^2 square, c included', () => {
    const c = cellOf(0, 0, proj)
    expect(neighbours(c, 1)).toHaveLength(9)
    expect(neighbours(c, 3)).toHaveLength(49)
    expect(new Set(neighbours(c, 3).map(cellKey)).size).toBe(49)
    expect(neighbours(c, 0)).toEqual([c])
  })

  it('edge points: A east equals A+1 west, A south equals A+1 row north, exactly', () => {
    const a = cellOf(0, 0, proj)
    for (const step of [40, 77.3, 500]) {
      expect(cellEdgePoints(a, 'east', step, proj)).toEqual(cellEdgePoints({ ...a, x: a.x + 1 }, 'west', step, proj))
      expect(cellEdgePoints(a, 'south', step, proj)).toEqual(cellEdgePoints({ ...a, y: a.y + 1 }, 'north', step, proj))
    }
  })

  it('edge points run corner to corner at about the step', () => {
    const a = cellOf(0, 0, proj)
    const pts = cellEdgePoints(a, 'north', 40, proj)
    expect(pts.length).toBeGreaterThan(35)
    for (let i = 1; i < pts.length; i++) expect(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])).toBeLessThan(45)
    const b = cellBounds(a, proj)
    expect(pts[0][0]).toBeCloseTo(b.minX, 6)
  })

  it('cellIndexOf is cellOf as one integer, to the bit, also on tile edges', () => {
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
    for (let i = 0; i < 20000; i++) {
      const x = rnd() * 15000
      const z = rnd() * 15000
      expect(cellIndexOf(x, z, proj)).toBe(cellIndex(cellOf(x, z, proj)))
    }
    const b = cellBounds(cellOf(0, 0, proj), proj)
    for (const [x, z] of [[b.minX, b.minZ], [b.maxX, b.maxZ], [b.minX, b.maxZ], [b.maxX, b.minZ]]) {
      expect(cellIndexOf(x, z, proj)).toBe(cellIndex(cellOf(x, z, proj)))
    }
  })

  it('cellIndexX / Y and cellKeyOfIndex undo cellIndex', () => {
    for (const [x, z] of [[0, 0], [1234, -5678], [-3000, 4000]]) {
      const c = cellOf(x, z, proj)
      const i = cellIndexOf(x, z, proj)
      expect([cellIndexX(i), cellIndexY(i)]).toEqual([c.x, c.y])
      expect(cellKeyOfIndex(i)).toBe(cellKey(c))
    }
  })

  it('nearestCellKey: the wanted cell nearest the point, the ring weight, first of equals, null for none', () => {
    const own = cellOf(0, 0, proj)
    const g = (dx: number, dy: number, ring: number, want = true) => ({ cell: { z: 14, x: own.x + dx, y: own.y + dy } as CellId, ring, want })
    const m = new Map([['far', g(3, 0, 0)], ['a', g(1, 0, 1)], ['b', g(0, 1, 1)], ['near', g(0, 0, 2, false)]])
    const want = (c: { want: boolean }) => c.want
    expect(nearestCellKey(m, 0, 0, proj, want, 0)).toBe('a')
    expect(nearestCellKey(m, 0, 0, proj, want, 3)).toBe('far')
    expect(nearestCellKey(m, 0, 0, proj, () => true, 0)).toBe('near')
    expect(nearestCellKey(m, 0, 0, proj, () => false, 0)).toBe(null)
    // the pre-E5 inline loop (two cellOf per group), as the oracle
    const old = (ringW: number) => {
      let best: { key: string; d: number } | null = null
      for (const [key, c] of m) {
        if (!c.want) continue
        const d = Math.hypot(c.cell.x - cellOf(0, 0, proj).x, c.cell.y - cellOf(0, 0, proj).y) + c.ring * ringW
        if (!best || d < best.d) best = { key, d }
      }
      return best?.key ?? null
    }
    for (const w of [0, 0.5, 1.5, 3]) expect(nearestCellKey(m, 0, 0, proj, want, w)).toBe(old(w))
  })
})
