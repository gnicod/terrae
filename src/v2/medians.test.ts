import { describe, expect, it } from 'vitest'
import { findMedians, findMediansSteps, islandTop, MEDIAN_WALL_MAX_M, medianStats, type MedianLine } from './medians'

function carriageway(wayId: number, z: number, ow: 1 | -1, y: number, x0 = 0, x1 = 120, cls: MedianLine['cls'] = 'primary'): MedianLine {
  const sx: number[] = []
  const sz: number[] = []
  const ys: number[] = []
  for (let x = x0; x <= x1; x += 6) {
    sx.push(x)
    sz.push(z)
    ys.push(y)
  }
  return { wayId, cls, ow, sx, sz, y: ys, name: 'Avenue' }
}

describe('findMedians', () => {
  it('pauses inside a long carriageway without breaking the ribbon', () => {
    const roads = [carriageway(1, 0, 1, 80, 0, 1200), carriageway(2, 14, -1, 80, 0, 1200)]
    const work = findMediansSteps(roads)
    let step = work.next(), pauses = 0
    while (!step.done) {
      pauses++
      step = work.next()
    }
    expect(pauses).toBeGreaterThan(5)
    expect(step.value).toHaveLength(1)
    expect(step.value[0].points.length).toBeGreaterThan(185)
  })

  it('a divided road: two one-way carriageways side by side give one ribbon from edge to edge', () => {
    // eastbound at z=0, westbound (stored in the same vertex order, so ow -1) at z=14: centre lines 14 m apart, edges 14 - 8.4 = 5.6 m
    const m = findMedians([carriageway(1, 0, 1, 100), carriageway(2, 14, -1, 100)])
    expect(m).toHaveLength(1)
    const p = m[0].points[5]
    expect(p.ax).toBeCloseTo(p.bx, 5)
    expect(Math.hypot(p.bx - p.ax, p.bz - p.az)).toBeCloseTo(5.6, 1)
    expect(m[0].widest).toBeCloseTo(5.6, 1)
    expect(medianStats(m)).toEqual({ medians: 1, steep: 0 })
  })

  it('two one-way streets with different names are two streets, not a median', () => {
    const b = { ...carriageway(2, 14, -1, 100), name: 'Rue B' }
    expect(findMedians([carriageway(1, 0, 1, 100), b])).toHaveLength(0)
    expect(findMedians([carriageway(1, 0, 1, 100), { ...b, name: undefined, ref: 'D 9' }, ])).toHaveLength(0)
    expect(findMedians([{ ...carriageway(1, 0, 1, 100), name: undefined, ref: 'D 9' }, { ...b, name: undefined, ref: 'D 9' }])).toHaveLength(1)
  })

  it('two carriageways running the same way, or two-way roads, make no ribbon', () => {
    expect(findMedians([carriageway(1, 0, 1, 100), carriageway(2, 14, 1, 100)])).toHaveLength(0)
    expect(findMedians([{ ...carriageway(1, 0, 1, 100), ow: 0 }, { ...carriageway(2, 14, -1, 100), ow: 0 }])).toHaveLength(0)
  })

  it('carriageways touching (no room for an island) or far apart (two roads) make none', () => {
    expect(findMedians([carriageway(1, 0, 1, 100), carriageway(2, 8.5, -1, 100)])).toHaveLength(0)
    expect(findMedians([carriageway(1, 0, 1, 100), carriageway(2, 60, -1, 100)])).toHaveLength(0)
  })

  it('a ribbon between carriageways 3 m apart in height is steep: its top keeps a verge slope and a wall drops to the lower one', () => {
    const m = findMedians([carriageway(1, 0, 1, 100), carriageway(2, 14, -1, 103)])
    expect(medianStats(m).steep).toBe(1)
    expect(m[0].walls).toBe(m[0].points.length)
    const top = islandTop(m[0].points[5])
    expect(top.b).toBe(103)
    expect(top.a).toBeCloseTo(103 - 0.35 * 5.6, 1)
  })

  it('carriageways on two levels (more than MEDIAN_WALL_MAX_M apart) are two roads: no island', () => {
    expect(findMedians([carriageway(1, 0, 1, 100), carriageway(2, 14, -1, 100 + MEDIAN_WALL_MAX_M + 1)])).toHaveLength(0)
  })

  it('a slip road beside its main road: the ribbon only runs where they are side by side', () => {
    const main = carriageway(1, 0, 1, 100, 0, 240)
    const slip = carriageway(2, 12, -1, 100, 60, 180)
    const m = findMedians([main, slip])
    expect(m).toHaveLength(1)
    expect(m[0].points.length).toBeGreaterThanOrEqual(15)
    expect(m[0].points.length).toBeLessThan(25)
  })
})
