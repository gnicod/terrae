import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { cellBounds, cellKey, cellOf } from './cells'
import { keptCells, leadScore, requiredCells, type RingedCell } from './cell-plan'

const proj = localProjection(6.13, 45.9)
const at = (x: number, z: number, h = 0) => requiredCells({ x, z }, h, { proj })
const keys = (cs: Array<{ x: number; y: number; z: 14 }>) => cs.map(cellKey)

describe('requiredCells', () => {
  it('R0 is 9 cells around the rider, R1 the other 40 of the 7x7 square', () => {
    const r = at(10, 10)
    expect(r.r0).toHaveLength(9)
    expect(r.r1).toHaveLength(40)
    expect(new Set([...keys(r.r0), ...keys(r.r1)]).size).toBe(49)
    expect(cellKey(r.r0[0])).toBe(cellKey(cellOf(10, 10, proj)))
  })

  it('builds nearer cells first and, at equal ring distance, the ones ahead', () => {
    const north = at(10, 10, 0).r0
    const south = at(10, 10, Math.PI).r0
    // second cell built is the one ahead
    const c = cellOf(10, 10, proj)
    expect(north[1].y).toBeLessThan(c.y + 1)
    expect(north.slice(1, 4).every((q) => q.y <= c.y)).toBe(true)
    expect(south.slice(1, 4).every((q) => q.y >= c.y)).toBe(true)
    // in R1 the far-ahead column goes before the far-behind one
    const idxAhead = at(0, 0, Math.PI / 2).r1.findIndex((q) => q.x === c.x + 3 && q.y === c.y)
    const idxBehind = at(0, 0, Math.PI / 2).r1.findIndex((q) => q.x === c.x - 3 && q.y === c.y)
    expect(idxAhead).toBeLessThan(idxBehind)
  })

  it('moving one cell east changes one column of R0', () => {
    const a = at(0, 0)
    const b = cellBounds(a.center, proj)
    const east = at(b.maxX + 50, (b.minZ + b.maxZ) / 2)
    expect(east.center.x).toBe(a.center.x + 1)
    const was = new Set(keys(a.r0))
    const added = keys(east.r0).filter((k) => !was.has(k))
    const gone = [...was].filter((k) => !keys(east.r0).includes(k))
    expect(added).toHaveLength(3)
    expect(gone).toHaveLength(3)
    expect(new Set(east.r0.filter((c) => !was.has(cellKey(c))).map((c) => c.x)).size).toBe(1)
  })
})

describe('requiredCells with a route ahead (SL1)', () => {
  const c0 = at(0, 0).center
  const cell = (dx: number, dy: number) => ({ z: 14 as const, x: c0.x + dx, y: c0.y + dy })
  const withAhead = (ahead: ReturnType<typeof cell>[], routeR1: ReturnType<typeof cell>[] = [], heading = Math.PI / 2) => requiredCells({ x: 0, z: 0 }, heading, { proj, ahead, routeR1 })

  it('E7a-2: no R0 ring with cells ahead: own, the ahead cells inside R1 in their order (repeats, own and far ones out), the rest, all R1', () => {
    const c = cellOf(10, 10, proj)
    const e = (dx: number, dy = 0) => ({ x: c.x + dx, y: c.y + dy, z: 14 as const })
    const r = requiredCells({ x: 10, z: 10 }, 0, { proj, r0Radius: 0, r1Radius: 4, ahead: [e(2), c, e(1), e(2), e(9), e(0, -3)] })
    expect(r.r0).toEqual([])
    expect(r.order).toHaveLength(81)
    expect(r.order.every((o) => o.ring === 1)).toBe(true)
    expect(r.order.slice(0, 4).map((o) => cellKey(o.cell))).toEqual([c, e(2), e(1), e(0, -3)].map(cellKey))
    expect(new Set(r.order.map((o) => cellKey(o.cell))).size).toBe(81)
    expect(r.r1.map(cellKey)).toEqual(r.order.map((o) => cellKey(o.cell)))
  })

  it('a free ride is exactly as before: order is r0 then r1', () => {
    const r = at(0, 0, 1)
    expect(r.order.map((o) => cellKey(o.cell))).toEqual([...keys(r.r0), ...keys(r.r1)])
    expect(r.order.slice(0, 9).every((o) => o.ring === 0)).toBe(true)
    expect(r.order.slice(9).every((o) => o.ring === 1)).toBe(true)
  })

  it('the rider own cell first, then the ahead cells in route order, before the rest of the 3x3', () => {
    const r = withAhead([cell(1, 0), cell(2, 0), cell(2, 1)])
    const o = r.order.map((x) => cellKey(x.cell))
    expect(o.slice(0, 4)).toEqual([cellKey(c0), cellKey(cell(1, 0)), cellKey(cell(2, 0)), cellKey(cell(2, 1))])
    // the ahead cells beyond the 3x3 are R0, and the ring list counts them
    expect(r.order.slice(0, 4).every((x) => x.ring === 0)).toBe(true)
    expect(r.r0).toHaveLength(11)
    expect(new Set(o).size).toBe(o.length)
  })

  it('the 3x3 cells behind the rider come after the ahead cells and after the route R1 cells', () => {
    // heading east (pi/2): the west column is behind
    const routeR1 = [cell(3, 0), cell(3, 1)]
    const r = withAhead([cell(1, 0)], routeR1)
    const o = r.order.map((x) => cellKey(x.cell))
    const behind = [cell(-1, -1), cell(-1, 0), cell(-1, 1)].map(cellKey)
    for (const b of behind) {
      expect(o.indexOf(b)).toBeGreaterThan(o.indexOf(cellKey(cell(3, 1))))
      expect(r.order[o.indexOf(b)].ring).toBe(0)
    }
    // route R1 cells go before the other R1 cells
    const other = o.indexOf(cellKey(cell(-3, 0)))
    expect(o.indexOf(cellKey(cell(3, 0)))).toBeLessThan(other)
    // a 3x3 cell that is not behind stays before the route R1 cells
    expect(o.indexOf(cellKey(cell(0, -1)))).toBeLessThan(o.indexOf(cellKey(cell(3, 0))))
  })

  it('ahead cells are never R1 and keptCells keeps them R0', () => {
    const r = withAhead([cell(2, 0)])
    expect(r.r1.map(cellKey)).not.toContain(cellKey(cell(2, 0)))
    const k = keptCells([], r)
    expect(k.find((x) => cellKey(x.cell) === cellKey(cell(2, 0)))?.ring).toBe(0)
    expect(k.filter((x) => x.ring === 0)).toHaveLength(10)
  })

  it('an ahead cell beyond the R1 square is still required, and ahead lists with the own cell or repeats are tolerated', () => {
    const r = withAhead([c0, cell(4, 0), cell(4, 0)])
    expect(r.order.filter((x) => cellKey(x.cell) === cellKey(cell(4, 0)))).toHaveLength(1)
    expect(cellKey(r.order[0].cell)).toBe(cellKey(c0))
    expect(r.order.filter((x) => cellKey(x.cell) === cellKey(c0))).toHaveLength(1)
  })
})

describe('keptCells', () => {
  const ring = (r: ReturnType<typeof at>): RingedCell[] => [...r.r0.map((cell) => ({ cell, ring: 0 as const })), ...r.r1.map((cell) => ({ cell, ring: 1 as const }))]
  const byKey = (k: RingedCell[]) => new Map(k.map((c) => [cellKey(c.cell), c.ring]))

  it('with nothing live it is exactly the required rings', () => {
    const r = at(0, 0)
    const k = keptCells([], r)
    expect(k).toHaveLength(49)
    expect(k.filter((c) => c.ring === 0)).toHaveLength(9)
  })

  it('one cell east: the column left behind stays (R0 slack), the far column of R1 stays too', () => {
    const a = at(0, 0)
    const live = ring(a)
    const b = cellBounds(a.center, proj)
    const e = at(b.maxX + 50, (b.minZ + b.maxZ) / 2)
    const k = byKey(keptCells(live, e))
    const behind = a.center.x - 1
    // the old R0 west column is now 2 cells from the rider: still R0 (not rebuilt, not freed)
    expect(k.get(cellKey({ z: 14, x: behind, y: a.center.y }))).toBe(0)
    // the old R1 west column (x-3) is now 4 away: kept at R1
    expect(k.get(cellKey({ z: 14, x: a.center.x - 3, y: a.center.y }))).toBe(1)
    // the new R1 column east is required
    expect(k.get(cellKey({ z: 14, x: e.center.x + 3, y: a.center.y }))).toBe(1)
  })

  it('J13b: without the slack (the world over its cap) the column left behind goes down to R1', () => {
    const a = at(0, 0)
    const b = cellBounds(a.center, proj)
    const e = at(b.maxX + 50, (b.minZ + b.maxZ) / 2)
    const k = byKey(keptCells(ring(a), e, false))
    expect(k.get(cellKey({ z: 14, x: a.center.x - 1, y: a.center.y }))).toBe(1)
    expect([...k.values()].filter((r) => r === 0)).toHaveLength(9)
  })

  it('a cell leaves only when more than one ring outside its bound', () => {
    const a = at(0, 0)
    let live = ring(a)
    let r = a
    // ride east three cells, one at a time
    for (let i = 0; i < 3; i++) {
      const b = cellBounds(r.center, proj)
      r = at(b.maxX + 50, (b.minZ + b.maxZ) / 2)
      live = keptCells(live, r)
    }
    const k = byKey(live)
    const row = a.center.y
    // 3 cells east of the start: the start cell is 3 away -> R1 now (left R0 beyond slack), still kept
    expect(k.get(cellKey({ z: 14, x: a.center.x, y: row }))).toBe(1)
    // 4 away is the keep limit; x-3 of the start is 6 away: freed
    expect(k.has(cellKey({ z: 14, x: a.center.x - 3, y: row }))).toBe(false)
    // 4 away from the new centre is kept
    expect(k.has(cellKey({ z: 14, x: r.center.x - 4, y: row }))).toBe(true)
    expect(k.has(cellKey({ z: 14, x: r.center.x - 5, y: row }))).toBe(false)
  })

  it('riding back and forth over an edge builds nothing new', () => {
    const a = at(0, 0)
    const live0 = ring(a)
    const b = cellBounds(a.center, proj)
    const z = (b.minZ + b.maxZ) / 2
    const e = at(b.maxX + 5, z)
    const live1 = keptCells(live0, e)
    const back = at(b.maxX - 5, z)
    const live2 = keptCells(live1, back)
    const had = new Set(live1.map((c) => cellKey(c.cell)))
    // coming back wants no cell that was freed on the way (the far east column of live1 stays kept)
    expect(live2.filter((c) => !had.has(cellKey(c.cell))).length).toBe(0)
    // the original 9 are all still R0 (the east column built on the way over stays R0 by the slack, never rebuilt)
    const r0 = new Set(live2.filter((c) => c.ring === 0).map((c) => cellKey(c.cell)))
    for (const k of keys(a.r0)) expect(r0.has(k)).toBe(true)
    expect(r0.size).toBe(12)
  })
})

describe('requiredCells with a lead (ST1)', () => {
  const east = Math.PI / 2
  const high = { proj, r0Radius: 0, r1Radius: 4 }

  it('no lead is the plain plan', () => {
    expect(keys(requiredCells({ x: 0, z: 0 }, east, { ...high, leadM: 0 }).r1)).toEqual(keys(requiredCells({ x: 0, z: 0 }, east, high).r1))
  })

  it('builds the cells on the path out to the lead before the ones beside the plane', () => {
    const c = cellOf(0, 0, proj)
    const r = requiredCells({ x: 0, z: 0 }, east, { ...high, leadM: 6000 }).r1
    const at = (dx: number, dy: number) => r.findIndex((q) => q.x === c.x + dx && q.y === c.y + dy)
    expect(at(0, 0)).toBe(0)
    // three cells ahead on the line before the next cell to the side
    expect(at(3, 0)).toBeLessThan(at(0, 1))
    expect(at(3, 0)).toBeLessThan(at(0, -1))
    expect(at(1, 0)).toBeLessThan(at(2, 0))
  })

  it('asks for no cell behind the plane past its own 3x3', () => {
    const c = cellOf(0, 0, proj)
    const r = requiredCells({ x: 0, z: 0 }, east, { ...high, leadM: 3000 }).r1
    expect(r.some((q) => q.x <= c.x - 2)).toBe(false)
    expect(r.some((q) => q.x === c.x - 1 && q.y === c.y)).toBe(true)
    expect(r.length).toBeLessThan(81)
    // the old plan keeps the whole square
    expect(requiredCells({ x: 0, z: 0 }, east, high).r1).toHaveLength(81)
  })

  it('keeps the drawn cells behind (the hysteresis frees them only past r1 + 1)', () => {
    const c = cellOf(0, 0, proj)
    const back = { cell: { x: c.x - 3, y: c.y, z: 14 as const }, ring: 1 as const }
    const req = requiredCells({ x: 0, z: 0 }, east, { ...high, leadM: 3000 })
    expect(keptCells([back], req).some((k) => cellKey(k.cell) === cellKey(back.cell))).toBe(true)
  })

  it('leadScore: on the path is cheaper than beside, behind is dearer than beside', () => {
    expect(leadScore(3000, 0, 1, 0, 5000)).toBeLessThan(leadScore(0, 2000, 1, 0, 5000))
    expect(leadScore(-2000, 0, 1, 0, 5000)).toBeGreaterThan(leadScore(0, 2000, 1, 0, 5000))
  })
})

describe('requiredCells r0NearM (GS1, the plane low band)', () => {
  const c0 = cellOf(0, 0, proj)
  const b = cellBounds(c0, proj)
  const mid = { x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2 }
  const east = Math.PI / 2
  const ahead = [{ x: c0.x + 1, y: c0.y, z: 14 as const }]
  const base = { proj, leadM: 3000, ahead }

  it('absent: the whole R0 square, the same plan as before', () => {
    const a = requiredCells(mid, east, base)
    expect(a.r0).toHaveLength(9)
  })

  it('flying east through the middle: R0 is the own cell and the row it flies along, the side rows are R1', () => {
    const r = requiredCells(mid, east, { ...base, r0NearM: 500 })
    const r0 = new Set(keys(r.r0))
    expect(r0.has(cellKey(c0))).toBe(true)
    expect(r0.has(cellKey(ahead[0]))).toBe(true)
    expect(r.r0.every((c) => c.y === c0.y)).toBe(true)
    // nothing lost: the side cells are still asked for, at R1
    const all = new Set([...keys(r.r0), ...keys(r.r1)])
    for (const dy of [-1, 1]) expect(all.has(cellKey({ x: c0.x + 1, y: c0.y + dy, z: 14 }))).toBe(true)
    expect(r.order.find((o) => o.cell.y !== c0.y && Math.abs(o.cell.x - c0.x) <= 1)?.ring).toBe(1)
  })

  it('flying east along the north edge: the north row stays R0', () => {
    const r = requiredCells({ x: mid.x, z: b.minZ + 100 }, east, { ...base, r0NearM: 500 })
    const r0 = new Set(keys(r.r0))
    expect(r0.has(cellKey({ x: c0.x + 1, y: c0.y - 1, z: 14 }))).toBe(true)
    expect(r0.has(cellKey({ x: c0.x + 1, y: c0.y + 1, z: 14 }))).toBe(false)
  })
})
