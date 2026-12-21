import { describe, expect, it } from 'vitest'
import { bendStats } from './bend-probe'
import { smoothWay } from './way-smooth'
import type { NetWay } from './road-network'

const arc = (n: number, step: number, turn: number) => {
  const sx: number[] = [0]
  const sz: number[] = [0]
  let h = 0
  for (let i = 0; i < n; i++) {
    sx.push(sx[i] + Math.cos(h) * step)
    sz.push(sz[i] + Math.sin(h) * step)
    h += turn
  }
  return { wayId: 1, sx, sz }
}

describe('bend probe', () => {
  it('reads a fine arc as smooth, a coarse polygon as kinks and a square corner as a corner', () => {
    expect(bendStats([arc(30, 5, 0.05)])).toMatchObject({ kinks: 0, corners: 0 })
    const poly = bendStats([arc(6, 60, 0.6)])
    expect(poly.kinks).toBeGreaterThan(3)
    expect(poly.maxTurn).toBeCloseTo(0.6, 2)
    const corner = bendStats([{ wayId: 2, sx: [0, 50, 50], sz: [0, 0, 50] }])
    expect(corner).toMatchObject({ corners: 1, kinks: 0 })
  })

  it('finds no kink in a hairpin once the way is smoothed', () => {
    const raw = arc(8, 40, 0.4)
    const way = { id: 1, cls: 'secondary', x: Float64Array.from(raw.sx), z: Float64Array.from(raw.sz), osm: Float64Array.from(raw.sx.map((_v, i) => i + 1)) } as unknown as NetWay
    expect(bendStats([raw]).kinks).toBeGreaterThan(5)
    const s = smoothWay(way)
    const after = bendStats([{ wayId: 1, sx: s.x, sz: s.z }])
    expect(after.kinks).toBe(0)
    expect(after.maxTurn).toBeLessThan(0.25)
  })
})
