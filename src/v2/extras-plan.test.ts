import { describe, expect, it } from 'vitest'
import { buildExtras } from '../shared-scene/extras-scene'
import type { ExtraKind, WorldExtra } from '../shared-scene/extras-source'
import { batchExtras, BATCH_FEATURES, cutLine, featureCost, planExtras, splitDry } from './extras-plan'

const box = { minX: 0, minZ: 0, maxX: 1000, maxZ: 1000 }
const line = (kind: ExtraKind, pts: Array<[number, number]>, id: string = kind): WorldExtra => ({ kind, id, line: pts, tags: {} })
const point = (kind: ExtraKind, x: number, z: number, id: string = `${kind}${x}`): WorldExtra => ({ kind, id, point: [x, z], tags: {} })
const near = () => 20

describe('extras plan (J12)', () => {
  it('cuts a line to the cell and into pieces of at most 250 m', () => {
    const l: Array<[number, number]> = [[-500, 500], [0, 500], [400, 500], [900, 500], [1400, 500], [3000, 500]]
    const pieces = cutLine(l, box, 1)
    // The far ends outside the square are dropped; the rest is cut every 250 m or more
    expect(pieces.length).toBeGreaterThan(2)
    for (const p of pieces) expect(p.length).toBeGreaterThanOrEqual(2)
    expect(pieces.flat().every(([x]) => x >= -500 && x <= 1400)).toBe(true)
    expect(cutLine([[5000, 5000], [6000, 6000]], box, 1)).toEqual([])
    // A long segment crossing the cell with both ends outside is kept
    expect(cutLine([[-2000, 500], [3000, 500]], box, 1)).toHaveLength(1)
  })

  it('splits a line where it would stand in water', () => {
    const l: Array<[number, number]> = [[0, 0], [100, 0]]
    const parts = splitDry(l, (x) => x > 40 && x < 60)
    expect(parts).toHaveLength(2)
    expect(parts[0][parts[0].length - 1][0]).toBeLessThanOrEqual(40)
    expect(parts[1][0][0]).toBeGreaterThanOrEqual(60)
    expect(splitDry(l, () => true)).toEqual([])
    expect(splitDry(l, () => false)).toEqual([l])
  })

  it('keeps what the cell owns and the road is near, drops the rest, nearest first by reach', () => {
    const features = [
      point('memorial', 500, 500, 'near'),
      point('memorial', 5000, 500, 'outside'),
      point('mast', 100, 100, 'far-ok'),
      line('wall', [[100, 100], [300, 100]], 'wall'),
      line('wall', [[100, 900], [300, 900]], 'far-wall'),
    ]
    const roadDist = (_x: number, z: number) => (z > 800 ? 9999 : 50)
    const { items } = planExtras({ features, box, roadDist, lean: false })
    const ids = items.map((i) => i.e.id)
    expect(ids).toContain('near')
    expect(ids).toContain('wall')
    expect(ids).not.toContain('outside')
    expect(ids).not.toContain('far-wall')
    // Rank is distance over reach: the mast (reach 6000) is nearer than the memorial (reach 400)
    expect(ids.indexOf('far-ok')).toBeLessThan(ids.indexOf('near'))
    // Phones draw 0.6 of the reach
    const lean = planExtras({ features: [point('memorial', 10, 10)], box, roadDist: () => 300, lean: true })
    expect(lean.items).toHaveLength(0)
    expect(planExtras({ features: [point('memorial', 10, 10)], box, roadDist: () => 300, lean: false }).items).toHaveLength(1)
  })

  it('a thing that stands on land is dropped in water, a pier is not', () => {
    const wet = () => true
    const { items } = planExtras({ features: [point('memorial', 10, 10), line('fence', [[0, 0], [50, 0]]), line('pier', [[0, 0], [50, 0]])], box, roadDist: near, lean: false, wet })
    expect(items.map((i) => i.e.kind)).toEqual(['pier'])
  })

  it('spends the allowance nearest first and ends after three misses in a row', () => {
    const items = Array.from({ length: 40 }, (_, i) => ({ e: point('memorial', i, i, `m${i}`), cost: 40, rank: i / 40 }))
    const r = batchExtras(items, 400)
    expect(r.spent).toBeLessThanOrEqual(400)
    expect(r.batches.flat()).toHaveLength(10)
    expect(r.batches.every((b) => b.length <= BATCH_FEATURES)).toBe(true)
    expect(r.skipped).toBe(3)
    // A big feature that does not fit is skipped and the small ones behind it still go in
    const mixed = [{ e: line('wall', [[0, 0], [900, 0]], 'big'), cost: 3000, rank: 0 }, ...items.slice(0, 3)]
    const m = batchExtras(mixed, 200)
    expect(m.batches.flat().map((e) => e.id)).toEqual(['m0', 'm1', 'm2'])
  })

  it('hedges are batched apart from the scene features', () => {
    const items = [
      { e: line('hedge', [[0, 0], [30, 0]], 'h'), cost: 180, rank: 0 },
      { e: point('memorial', 5, 5, 'm'), cost: 40, rank: 0.1 },
    ]
    const r = batchExtras(items, 1000)
    expect(r.hedges.flat().map((e) => e.id)).toEqual(['h'])
    expect(r.batches.flat().map((e) => e.id)).toEqual(['m'])
  })

  it('keeps marina polygons even when spanning cell boundaries', () => {
    const marina = line('marina', [[-100, 200], [400, 200], [400, 500], [-100, 500], [-100, 200]], 'm1')
    const { items } = planExtras({ features: [marina], box, roadDist: near, lean: false })
    expect(items.map((i) => i.e.id)).toEqual(['m1'])
  })

  it('the estimate stays within a factor of 2.5 of what the v1 scene builds', () => {
    const features: WorldExtra[] = [
      line('wall', [[100, 100], [200, 110], [300, 100]]),
      line('fence', [[100, 200], [300, 205]]),
      line('power_line', [[0, 300], [500, 320]]),
      point('memorial', 400, 400),
      point('fountain', 420, 400),
      point('wayside_cross', 440, 400),
      point('mast', 600, 600),
      point('wind_turbine', 700, 700),
      point('lighthouse', 750, 750),
      line('pier', [[800, 800], [830, 800]]),
      line('snow_fence', [[100, 500], [160, 500]]),
    ]
    for (const f of features) {
      const out = buildExtras({ extras: [f], groundY: () => 100, owns: () => true, roadDist: () => 10, countryAt: () => 'FR', lean: false, seed: 7 })
      const tris = (out.props ? out.props.getAttribute('position').count / 3 : 0)
      const est = featureCost(f)
      expect(tris, f.kind).toBeGreaterThan(0)
      expect(est / tris, `${f.kind} est ${est} built ${tris}`).toBeGreaterThan(0.4)
      expect(est / tris, `${f.kind} est ${est} built ${tris}`).toBeLessThan(2.5)
    }
  })
})
