import { describe, expect, it } from 'vitest'
import { WaterShape, percentileLevel, type Pt } from './water-geom'
import { WaterRegistry } from './water-registry'

const rect = (x0: number, z0: number, x1: number, z1: number): Pt[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]

describe('WaterShape', () => {
  it('tests inside and the real shore distance, cut edges are not shore', () => {
    // Edge k=1 (east side) is a tile cut
    const s = new WaterShape([{ rings: [rect(0, 0, 100, 100)], cut: [[false, true, false, false]] }])
    expect(s.inside(50, 50)).toBe(true)
    expect(s.inside(150, 50)).toBe(false)
    expect(s.shoreDist(50, 10)).toBeCloseTo(10, 5)
    // The east edge is a cut: 50 m from the west shore, the cut does not count
    expect(s.shoreDist(95, 50, 30)).toBe(Infinity)
    expect(s.signedDist(50, 10)).toBeCloseTo(10, 5)
    expect(s.signedDist(-5, 50)).toBeCloseTo(-5, 5)
  })
  it('percentile level ignores a few high dam samples', () => {
    expect(percentileLevel([100, 100, 100, 100, 130, 100, 100, 100, 100, 100])).toBe(100)
    expect(percentileLevel([])).toBeNull()
  })
})

describe('WaterRegistry lakes', () => {
  // One lake clipped into two cell pieces that overlap by a tile buffer
  const west = { rings: [rect(0, 0, 520, 400)], id: 'a#0' }
  const east = { rings: [rect(480, 0, 1000, 400)], id: 'b#0' }
  it('gives one level in both build orders', () => {
    for (const order of [[west, east], [east, west]]) {
      const r = new WaterRegistry()
      const levels = order.map((p, i) => r.lake([p], 'lake', () => (i === 0 ? 450 : 430))?.level)
      expect(levels[0]).toBe(450)
      expect(levels[1]).toBe(450)
      expect(r.stats().lakes).toBe(1)
      expect(r.lakeLevelAt(900, 200)).toBe(450)
      expect(r.lakeLevelAt(100, 200)).toBe(450)
    }
  })
  it('keeps two lakes apart', () => {
    const r = new WaterRegistry()
    r.lake([west], 'lake', () => 450)
    const other = r.lake([{ rings: [rect(5000, 5000, 5100, 5100)], id: 'c#0' }], 'lake', () => 700)
    expect(other?.level).toBe(700)
    expect(r.stats().lakes).toBe(2)
  })
  it('takes a body close to a known one at about its height for the same water', () => {
    const r = new WaterRegistry()
    r.lake([{ rings: [rect(0, 0, 400, 400)], id: 'a#0' }], 'lake', () => 443.2)
    // Tile corner neighbour, 60 m away, solved at 443.5: one lake
    expect(r.lake([{ rings: [rect(460, 460, 800, 800)], id: 'b#0' }], 'lake', () => 443.5)?.level).toBe(443.2)
    // Same distance but 20 m higher: a different water
    expect(r.lake([{ rings: [rect(-500, -500, -440, -440)], id: 'c#0' }], 'lake', () => 463)?.level).toBe(463)
    expect(r.stats().lakes).toBe(2)
  })
  it('links two far pieces through a neighbour tile piece one of them already met', () => {
    const a = { rings: [rect(0, 0, 400, 400)], id: 'a#0' }
    const b = { rings: [rect(2000, 0, 2400, 400)], id: 'b#0' }
    const c = { rings: [rect(380, 0, 2020, 400)], id: 'c#0' }
    const r = new WaterRegistry()
    expect(r.lake([a], 'lake', () => 443.2, [c])?.level).toBe(443.2)
    expect(r.lake([b], 'lake', () => 443.9, [c])?.level).toBe(443.2)
    expect(r.stats().lakes).toBe(1)
  })
  it('does not register a lake whose solver has no DEM yet', () => {
    const r = new WaterRegistry()
    expect(r.lake([west], 'lake', () => null)).toBeNull()
    expect(r.stats().lakes).toBe(0)
  })
  it('puts the sea at 0 m', () => {
    const r = new WaterRegistry()
    expect(r.lake([{ rings: [rect(0, 0, 10, 10)], sea: true }], 'sea', () => 12)?.level).toBe(0)
  })
})

describe('WaterRegistry rivers', () => {
  // A river running +x, 3 km, three 1 km cells; the DEM along it is noisy and has a bump
  const line = (x0: number, x1: number): Pt[] => {
    const out: Pt[] = []
    for (let x = x0; x <= x1; x += 10) out.push([x, 0])
    return out
  }
  const dem = (x: number) => 500 - x * 0.01 + (Math.sin(x / 37) * 1.5) + (x > 1400 && x < 1500 ? 6 : 0)
  const maxRise = (lv: number[]) => lv.reduce((m, v, i) => (i ? Math.max(m, v - lv[i - 1]) : m), 0)

  it('never steps up, in any cell order, and agrees where the lines overlap', () => {
    const cells: Array<[number, number]> = [[0, 1050], [950, 2050], [1950, 3000]]
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [1, 2, 0]]) {
      const r = new WaterRegistry()
      const got: Record<number, number[]> = {}
      for (const c of order) {
        const pts = line(cells[c][0], cells[c][1])
        got[c] = r.river(pts, pts.map(([x]) => dem(x)))
        expect(maxRise(got[c])).toBeLessThanOrEqual(1e-9)
      }
      // The overlap of cells 0 and 1 (x 950..1050) reads the same level from both
      for (let x = 950; x <= 1050; x += 10) {
        const a = got[0][x / 10]
        const b = got[1][(x - 950) / 10]
        expect(Math.abs(a - b)).toBeLessThan(0.05)
      }
      expect(r.stats().maxStep).toBeLessThanOrEqual(1e-9)
    }
  })
  it('keeps samples another line fixed, counts the confluence conflict, never steps up on its own samples', () => {
    const r = new WaterRegistry()
    // A tributary registered first sits low at the confluence; the river then crosses it and higher samples
    const trib = [[0, 0], [10, 0], [20, 0]] as Pt[]
    r.river(trib, [589, 589, 589])
    const river = line(0, 400)
    const lv = r.river(river, river.map(() => 600))
    expect(lv[0]).toBeCloseTo(589, 5)
    expect(lv[lv.length - 1]).toBeLessThanOrEqual(600)
    expect(r.stats().maxStep).toBeLessThanOrEqual(1e-9)
  })
  it('walks a line drawn against the flow downhill', () => {
    const r = new WaterRegistry()
    const pts = line(0, 1000).reverse()
    const lv = r.river(pts, pts.map(([x]) => dem(x)))
    // Reversed order: the levels must RISE along the array (flow is the other way)
    for (let i = 1; i < lv.length; i++) expect(lv[i]).toBeGreaterThanOrEqual(lv[i - 1] - 1e-9)
  })
})

describe('WaterRegistry carve sources (J13b seams)', () => {
  it('stores a linked piece without an id once, however often the cell is built again', () => {
    const r = new WaterRegistry()
    const own = { rings: [rect(0, 0, 400, 400)], id: 'a#0' }
    const linked = { rings: [rect(380, 0, 800, 400)] }
    for (let k = 0; k < 4; k++) r.lake([own], 'lake', () => 300, [linked])
    const box = r.carveSourcesNear(0, 0, 1000, 400, 10)
    expect(box.pieces.length).toBe(2)
    expect(r.signatureNear(-10, -10, 1010, 410)).toBe('2/0')
  })
  it('hands every river line near a box over as runs with the levels it registered', () => {
    const r = new WaterRegistry()
    const pts: Pt[] = Array.from({ length: 30 }, (_, i) => [i * 10, 50])
    r.river(pts, pts.map(([x]) => 400 - x * 0.01), pts.map(() => 6))
    const { runs } = r.carveSourcesNear(100, 0, 150, 100, 5)
    expect(runs.length).toBe(1)
    expect(runs[0].x[0]).toBeLessThan(100)
    expect(runs[0].x[runs[0].x.length - 1]).toBeGreaterThan(150)
    expect(runs[0].half[0]).toBe(6)
    // The box only touches the bank. Include it for carving but keep the
    // original centre-sample semantics for signatures.
    expect(r.carveSourcesNear(100, 61, 150, 100, 5).runs).toHaveLength(1)
    expect(r.carveSourcesNear(100, 62, 150, 100, 5).runs).toHaveLength(0)
    expect(r.signatureNear(100, 61, 150, 100)).toBe('0/0')
    expect(r.signatureNear(100, 50, 150, 100)).toBe('0/6')
    expect(r.signatureNear(-10, -10, 300, 100)).toBe('0/30')
  })
})

describe('dry land shortcuts', () => {
  it('picks up later still water, linked pieces and sea across negative tile boundaries', () => {
    const registry = new WaterRegistry()
    expect(registry.waterAt(-130, 4)).toBeNull()
    registry.lake([{ rings: [rect(-134, -8, -110, 10)] }], 'lake', () => 455,
      [{ rings: [rect(-300, -8, -133, 10)] }])
    expect(registry.waterAt(-130, 4)).toEqual({ level: 455, still: true })
    expect(registry.waterAt(-280, 4)?.level).toBe(455)
    expect(registry.waterAt(-120, 4)?.level).toBe(455)
    expect(registry.waterAt(-305, 4)).toBeNull()
    registry.lake([{ rings: [rect(-140, 0, 150, 300)] }], 'sea', () => 0)
    expect(registry.waterAt(-130, 4)?.sea).toBe(true)
    expect(registry.waterAt(148, 260)?.sea).toBe(true)
  })

  it('retains the full reach of river samples at corners, including intermittent flow', () => {
    const registry = new WaterRegistry()
    expect(registry.waterAt(136, -134)).toBeNull()
    registry.river([[127, -127], [109, -105]], [84, 83], [14, 14], true)
    expect(registry.waterAt(136, -134)).toMatchObject({ still: false, eph: true })
    expect(registry.waterAt(142, -127)).toBeNull()
  })
})

it('separates lake and river checks and includes a sample exactly at the search boundary', () => {
  const r = new WaterRegistry()
  r.river([[0, 0], [20, 0]], [66, 65], [3, 3], true)
  expect(r.waterAt(0, 0, true)).toBeNull()
  expect(r.waterAt(0, 0)).toMatchObject({ still: false, eph: true })
  expect(r.riverNear(3, 4, 5)).toMatchObject({ d: 5, half: 3, eph: true })
  expect(r.riverNear(3, 4, 4.99)).toBeNull()
  r.lake([{ rings: [rect(50, 50, 160, 160)], id: 'shore' }], 'lake', () => 55)
  expect(r.waterAt(100, 100, true)).toEqual(r.waterAt(100, 100))
  expect(r.waterAt(100, 100, true)?.still).toBe(true)
})
