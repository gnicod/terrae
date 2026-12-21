import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { cellBounds, cellOf } from './cells'
import { sampleWay } from './road-profile'
import {
  BORDER_STEP_M,
  benchHeight,
  cellBorder,
  flattenHeight,
  groundHeight,
  heightWithRoads,
  planTerrain,
  straightRun,
  terrainHeights,
  terrainSlopes,
  VERTEX_BORDER,
  VERTEX_LATTICE,
  VERTEX_ROW,
  type HeightSource,
  type TerrainLine,
  type TerrainPlan,
} from './cell-terrain'

const proj = localProjection(6.13, 45.9)
const cell = cellOf(0, 0, proj)
const bounds = cellBounds(cell, proj)
const midZ = (bounds.minZ + bounds.maxZ) / 2

function lineOf(xs: number[], zs: number[], cls: TerrainLine['cls'] = 'secondary'): TerrainLine {
  const s = sampleWay(xs, zs)
  return { cls, x: xs, z: zs, sx: s.x, sz: s.z, bench: new Uint8Array(s.x.length) }
}

function edges(plan: TerrainPlan): Set<string> {
  const e = new Set<string>()
  const t = plan.tris
  for (let k = 0; k < t.length; k += 3) {
    for (let j = 0; j < 3; j++) {
      const a = t[k + j]
      const b = t[k + ((j + 1) % 3)]
      e.add(a < b ? `${a}-${b}` : `${b}-${a}`)
    }
  }
  return e
}

describe('planTerrain', () => {
  it('holds the border vertices of both neighbours bit for bit on the shared edge', () => {
    const east = { ...cell, x: cell.x + 1 }
    const a = cellBorder(cell, proj)
    const b = cellBorder(east, proj)
    const onEdge = (arr: Float64Array, x: number) => {
      const out: string[] = []
      for (let i = 0; i < arr.length; i += 2) if (arr[i] === x) out.push(`${arr[i]},${arr[i + 1]}`)
      return out.sort()
    }
    const ea = onEdge(a, bounds.maxX)
    expect(ea.length).toBeGreaterThan(100)
    expect(ea).toEqual(onEdge(b, bounds.maxX))
  })

  it('triangulates a plain cell: every border segment is an edge, triangles face up, lattice on the world grid', () => {
    const plan = planTerrain({ bounds, border: cellBorder(cell, proj), grid: 40, rowsNearBorderOnly: false, lines: [] })
    expect(plan.nBorder).toBeGreaterThan(600)
    const e = edges(plan)
    for (let i = 0; i < plan.nBorder; i++) {
      const j = (i + 1) % plan.nBorder
      expect(e.has(i < j ? `${i}-${j}` : `${j}-${i}`)).toBe(true)
    }
    for (let k = 0; k < plan.tris.length; k += 3) {
      const [a, b, c] = [plan.tris[k], plan.tris[k + 1], plan.tris[k + 2]]
      const cr = (plan.xz[2 * b] - plan.xz[2 * a]) * (plan.xz[2 * c + 1] - plan.xz[2 * a + 1]) - (plan.xz[2 * b + 1] - plan.xz[2 * a + 1]) * (plan.xz[2 * c] - plan.xz[2 * a])
      expect(cr).toBeLessThan(0)
    }
    let lattice = 0
    for (let i = 0; i < plan.kind.length; i++) {
      if (plan.kind[i] !== VERTEX_LATTICE) continue
      lattice++
      expect(plan.xz[2 * i] % 40).toBeCloseTo(0, 6)
      expect(plan.xz[2 * i + 1] % 40).toBeCloseTo(0, 6)
    }
    expect(lattice).toBeGreaterThan(1000)
  })

  it('puts rows along a road inside the cell, none within the border keep-out, and the lattice keeps clear of it', () => {
    const x0 = bounds.minX + 300
    const xs = [x0, x0 + 400, x0 + 800]
    const zs = [midZ, midZ + 10, midZ]
    const plan = planTerrain({ bounds, border: cellBorder(cell, proj), grid: 40, rowsNearBorderOnly: false, lines: [lineOf(xs, zs)] })
    let rows = 0
    for (let i = 0; i < plan.kind.length; i++) {
      const x = plan.xz[2 * i]
      const z = plan.xz[2 * i + 1]
      if (plan.kind[i] === VERTEX_ROW) {
        rows++
        expect(x).toBeGreaterThan(bounds.minX + 3)
        expect(Math.abs(plan.off[i])).toBeGreaterThanOrEqual(4.19)
        expect(plan.line[i]).toBe(0)
      }
      if (plan.kind[i] === VERTEX_LATTICE && x > x0 && x < x0 + 800) expect(Math.abs(z - midZ)).toBeGreaterThan(30)
    }
    expect(rows).toBeGreaterThan(80 * 7)
  })

  it('drops row points on the inside of a hairpin that another leg is closer to', () => {
    const cx = bounds.minX + 600
    // a tight U: legs 12 m apart
    const xs = [cx, cx + 200, cx + 200, cx]
    const zs = [midZ, midZ, midZ + 12, midZ + 12]
    const plan = planTerrain({ bounds, border: cellBorder(cell, proj), grid: 40, rowsNearBorderOnly: false, lines: [lineOf(xs, zs, 'tertiary')] })
    for (let i = 0; i < plan.kind.length; i++) {
      if (plan.kind[i] !== VERTEX_ROW) continue
      const z = plan.xz[2 * i + 1]
      const x = plan.xz[2 * i]
      if (x > cx + 5 && x < cx + 195) {
        // between the legs: closer to the other leg than its offset would be
        const dOwn = Math.abs(plan.off[i])
        const dOther = Math.min(Math.abs(z - midZ), Math.abs(z - (midZ + 12)))
        expect(dOther).toBeGreaterThanOrEqual(dOwn - (0.25 + dOwn * 0.04) - 1e-6)
      }
    }
  })

  it('an R1 plan only grows rows near the border', () => {
    const x0 = bounds.minX + 300
    const plan = planTerrain({ bounds, border: cellBorder(cell, proj), grid: 80, rowsNearBorderOnly: true, lines: [lineOf([x0, x0 + 800], [midZ, midZ])] })
    for (let i = 0; i < plan.kind.length; i++) {
      if (plan.kind[i] !== VERTEX_ROW) continue
      const x = plan.xz[2 * i]
      const z = plan.xz[2 * i + 1]
      expect(Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z)).toBeLessThanOrEqual(60)
    }
  })
})

describe('ground heights', () => {
  it('flatten and bench keep the road level and return to the DEM', () => {
    expect(flattenHeight(110, 100, 0)).toBeCloseTo(99.8, 5)
    expect(flattenHeight(110, 100, 60)).toBe(110)
    expect(benchHeight(100.5, 100, 4)).toBeCloseTo(flattenHeight(100.5, 100, 4), 5)
    expect(benchHeight(130, 100, 5)).toBeCloseTo(99.8, 1)
    expect(benchHeight(130, 100, 50)).toBe(130)
  })

  it('a bridge leaves a gap below the deck and a tunnel is covered by at most 2 m of mound', () => {
    expect(groundHeight(100, 100, 'bridge', 'secondary', 0)).toBeCloseTo(96.5, 5)
    expect(groundHeight(90, 100, 'bridge', 'secondary', 0)).toBeCloseTo(90, 5)
    expect(groundHeight(100, 100, 'tunnel', 'secondary', 0)).toBeCloseTo(102, 5)
    expect(groundHeight(150, 100, 'tunnel', 'secondary', 0)).toBe(150)
    // J13b: a dived tunnel under flat ground raises nothing
    expect(groundHeight(100, 93, 'tunnel', 'secondary', 0, true)).toBe(100)
  })
})

describe('terrainHeights', () => {
  const dem = (x: number, z: number) => 450 + 20 * Math.sin(x / 300) + 5 * Math.sin(z / 200)
  const road = lineOf([bounds.minX + 100, bounds.minX + 1200], [midZ, midZ + 80])
  const profileY = (i: number) => 500 + i * 0.01
  const src: HeightSource = {
    dem,
    nearest: (x, z) => {
      // the single straight road
      const ax = road.x[0]
      const az = road.z[0]
      const dx = road.x[1] - ax
      const dz = road.z[1] - az
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)))
      const d = Math.hypot(x - (ax + dx * u), z - (az + dz * u))
      return d < 48 ? { y: 500 + u * 10, kind: 'ground', cls: 'secondary', d } : null
    },
    road: (_li, si) => ({ y: profileY(si), kind: 'ground' }),
    cls: () => 'secondary',
  }
  const run = (cl: typeof cell) => {
    const b = cellBounds(cl, proj)
    const plan = planTerrain({ bounds: b, border: cellBorder(cl, proj), grid: 40, rowsNearBorderOnly: false, lines: [road] })
    const g = terrainHeights(plan, src)
    for (;;) {
      const r = g.next()
      if (r.done) return { plan, shape: r.value }
    }
  }

  it('road rows sit at the sink under the profile within the flat band, edges identical to the neighbour', () => {
    const a = run(cell)
    for (let i = 0; i < a.plan.kind.length; i++) {
      if (a.plan.kind[i] !== VERTEX_ROW) continue
      const d = Math.abs(a.plan.off[i])
      const y = a.shape.position[3 * i + 1]
      if (d <= 5) expect(y).toBeLessThanOrEqual(profileY(a.plan.sample[i]) - 0.2 + 1e-3 + Math.max(0, d - 4) * 3)
    }
    const east = run({ ...cell, x: cell.x + 1 })
    const pick = (r: ReturnType<typeof run>, x: number) => {
      const m = new Map<number, [number, number, number, number]>()
      for (let i = 0; i < r.plan.nBorder; i++) {
        if (r.plan.xz[2 * i] !== x) continue
        m.set(r.plan.xz[2 * i + 1], [r.shape.position[3 * i + 1], r.shape.normal[3 * i], r.shape.normal[3 * i + 1], r.shape.normal[3 * i + 2]])
      }
      return m
    }
    const ma = pick(a, bounds.maxX)
    const mb = pick(east, bounds.maxX)
    expect(ma.size).toBeGreaterThan(100)
    expect([...ma.keys()].sort()).toEqual([...mb.keys()].sort())
    for (const [z, v] of ma) expect(mb.get(z)).toEqual(v)
  })

  it('heightWithRoads is the DEM away from a road', () => {
    expect(heightWithRoads(src, bounds.maxX - 5, bounds.maxZ - 5)).toBe(dem(bounds.maxX - 5, bounds.maxZ - 5))
  })

  it('a tunnel floating over flat ground does not raise a cliff (J10b: Paris underpass slabs)', () => {
    const flat = (): HeightSource => ({
      dem: () => 100,
      nearest: (_x, z) => {
        const d = Math.abs(z - midZ)
        return d < 48 ? { y: 110, kind: 'tunnel', cls: 'primary', d } : null
      },
      road: () => ({ y: 110, kind: 'tunnel' }),
      cls: () => 'primary',
    })
    const line = lineOf([bounds.minX + 100, bounds.minX + 1200], [midZ, midZ], 'primary')
    const plan = planTerrain({ bounds, border: cellBorder(cell, proj), grid: 40, rowsNearBorderOnly: false, lines: [line] })
    const g = terrainHeights(plan, flat())
    let r = g.next()
    while (!r.done) r = g.next()
    const sl = terrainSlopes(plan, r.value)
    expect(sl.maxDy).toBeLessThan(2.5)
    // the J10 review limit: no ground triangle steeper than the 72 degree fill bench (tan = 3.08)
    expect(sl.max).toBeLessThan(3.08)
    expect(sl.steep).toBe(0)
  })

  it('has border step constant of 10 m', () => {
    expect(BORDER_STEP_M).toBe(10)
    expect(VERTEX_BORDER).toBe(0)
  })
})

describe('straightRun (J13)', () => {
  const mk = (z: (i: number) => number, y: (i: number) => number, bench: (i: number) => number = () => 0) => {
    const n = 8
    return {
      cls: 'residential' as const,
      x: new Float64Array(n),
      z: new Float64Array(n),
      sx: Float64Array.from({ length: n }, (_, i) => i * 10),
      sz: Float64Array.from({ length: n }, (_, i) => z(i)),
      bench: Float64Array.from({ length: n }, (_, i) => bench(i)),
      y: Float64Array.from({ length: n }, (_, i) => y(i)),
    }
  }
  it('accepts a straight constant-grade run within the span', () => {
    expect(straightRun(mk(() => 0, (i) => i * 0.4), 0, 3, 40)).toBe(true)
  })
  it('refuses a bend, a grade break, a bench and a long span', () => {
    expect(straightRun(mk((i) => (i === 1 ? 0.5 : 0), () => 0), 0, 3, 40)).toBe(false)
    expect(straightRun(mk(() => 0, (i) => (i > 1 ? 1 : 0)), 0, 3, 40)).toBe(false)
    expect(straightRun(mk(() => 0, () => 0, (i) => (i === 2 ? 1 : 0)), 0, 3, 40)).toBe(false)
    expect(straightRun(mk(() => 0, () => 0), 0, 5, 40)).toBe(false)
  })
})
