import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { cellBounds, cellOf } from './cells'
import { cellBorder, planTerrain, VERTEX_BORDER, VERTEX_LATTICE } from './cell-terrain'
import { DIET_EDGE_M, DIET_FAR_M, DIET_NEAR_M, DIET_PITCH_M, dietLevelAt, keepBank, keepLattice, terrainDiet, terrainDietSteps } from './terrain-diet'

const proj = localProjection(6.13, 45.9)
const cell = cellOf(0, 0, proj)
const bounds = cellBounds(cell, proj)
const border = cellBorder(cell, proj)
/** A route along the cell's west edge, running north-south */
const westRoute = (x: number, _z: number, maxR: number) => {
  const d = Math.abs(x - bounds.minX)
  return d > maxR ? Infinity : d
}
const borderDist = (x: number, z: number) => Math.min(x - bounds.minX, bounds.maxX - x, z - bounds.minZ, bounds.maxZ - z)

describe('S2b terrain diet levels', () => {
  it('bounds route queries per slice without moving a single density boundary', () => {
    let calls = 0
    const steps = terrainDietSteps(bounds, (x, z, r) => { calls++; return westRoute(x, z, r) })
    let last = 0
    for (;;) {
      const step = steps.next()
      expect(calls - last).toBeLessThanOrEqual(32)
      last = calls
      if (step.done) {
        expect(step.value).toEqual(terrainDiet(bounds, westRoute))
        break
      }
    }
    expect(calls).toBeGreaterThan(32)
  })

  it('levels follow the route distance at each square centre, world-anchored', () => {
    const d = terrainDiet(bounds, westRoute)
    expect(d.i0).toBe(Math.floor(bounds.minX / DIET_PITCH_M))
    for (let x = bounds.minX + 1; x < bounds.maxX; x += 37) {
      const cx = (Math.floor(x / DIET_PITCH_M) + 0.5) * DIET_PITCH_M
      const dist = Math.abs(cx - bounds.minX)
      const want = dist > DIET_FAR_M ? 2 : dist > DIET_NEAR_M ? 1 : 0
      expect(dietLevelAt(d, x, (bounds.minZ + bounds.maxZ) / 2)).toBe(want)
    }
    // Outside the mask: full
    expect(dietLevelAt(d, bounds.minX - 5_000, bounds.minZ)).toBe(0)
  })

  it('no route nearby: the whole cell is level 2; the route through it: level 0', () => {
    const none = terrainDiet(bounds, () => Infinity)
    expect([...none.level].every((v) => v === 2)).toBe(true)
    const on = terrainDiet(bounds, () => 0)
    expect([...on.level].every((v) => v === 0)).toBe(true)
  })

  it('keepLattice: full near the route and in the border band; every 2nd R0 point beyond 700 m, every 3rd beyond 1500 m, R1 every 2nd beyond 1500 m', () => {
    const d = terrainDiet(bounds, () => 1_000)
    // World lattice indices inside the cell, a multiple of 6 so both steps divide them
    const g0 = Math.ceil(bounds.minX / 240 + 2) * 6
    const h0 = Math.ceil(bounds.minZ / 240 + 2) * 6
    expect(keepLattice(undefined, g0 + 1, h0 + 1, 40, 500)).toBe(true)
    expect(keepLattice(d, g0 + 1, h0 + 1, 40, DIET_EDGE_M - 1)).toBe(true)
    expect(keepLattice(d, g0 + 1, h0 + 1, 40, 500)).toBe(false)
    expect(keepLattice(d, g0 + 2, h0 + 4, 40, 500)).toBe(true)
    expect(keepLattice(d, g0 - 1, h0, 40, 500)).toBe(false)
    // R1 lattice at level 1 is untouched
    expect(keepLattice(d, g0 / 2 + 1, h0 / 2 + 1, 80, 500)).toBe(true)
    const far = terrainDiet(bounds, () => Infinity)
    expect(keepLattice(far, g0 + 3, h0 + 6, 40, 500)).toBe(true)
    expect(keepLattice(far, g0 + 2, h0 + 6, 40, 500)).toBe(false)
    expect(keepLattice(far, g0 / 2 + 2, h0 / 2 + 4, 80, 500)).toBe(true)
    expect(keepLattice(far, g0 / 2 + 1, h0 / 2 + 4, 80, 500)).toBe(false)
  })

  it('keepBank keeps one pitch square in four beyond 700 m and all of them near the route', () => {
    const far = terrainDiet(bounds, () => Infinity)
    const near = terrainDiet(bounds, () => 0)
    const x = bounds.minX + 400
    const z = bounds.minZ + 400
    let kept = 0
    let all = 0
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        all++
        if (keepBank(far, x + i * 30, z + j * 30, 30)) kept++
        expect(keepBank(near, x + i * 30, z + j * 30, 30)).toBe(true)
      }
    }
    expect(kept).toBe(all / 4)
    expect(keepBank(undefined, x, z, 30)).toBe(true)
  })
})

describe('S2b terrain diet in planTerrain', () => {
  const base = { bounds, border, grid: 40, rowsNearBorderOnly: false, lines: [] }

  it('no diet, or a diet with the route everywhere, gives the plan of today', () => {
    const a = planTerrain(base)
    const b = planTerrain({ ...base, diet: terrainDiet(bounds, () => 0) })
    expect(b.xz).toEqual(a.xz)
    expect(b.tris).toEqual(a.tris)
  })

  it('a far cell keeps its border bit for bit and the full lattice within 100 m of it, and fewer vertices inside', () => {
    const a = planTerrain(base)
    const b = planTerrain({ ...base, diet: terrainDiet(bounds, () => Infinity) })
    const borderOf = (p: typeof a) => {
      const out: number[] = []
      for (let i = 0; i < p.kind.length; i++) if (p.kind[i] === VERTEX_BORDER) out.push(p.xz[2 * i], p.xz[2 * i + 1])
      return out
    }
    expect(borderOf(b)).toEqual(borderOf(a))
    const band = (p: typeof a) => {
      const s = new Set<string>()
      for (let i = 0; i < p.kind.length; i++) if (p.kind[i] === VERTEX_LATTICE && borderDist(p.xz[2 * i], p.xz[2 * i + 1]) < DIET_EDGE_M) s.add(`${p.xz[2 * i]},${p.xz[2 * i + 1]}`)
      return s
    }
    expect([...band(b)].sort()).toEqual([...band(a)].sort())
    const lat = (p: typeof a) => p.kind.filter((k) => k === VERTEX_LATTICE).length
    expect(lat(b)).toBeLessThan(lat(a) * 0.3)
    // Every inner lattice point left sits on the 120 m world grid
    for (let i = 0; i < b.kind.length; i++) {
      if (b.kind[i] !== VERTEX_LATTICE || borderDist(b.xz[2 * i], b.xz[2 * i + 1]) < DIET_EDGE_M) continue
      expect(Math.abs(Math.round(b.xz[2 * i] / 40) % 3)).toBe(0)
      expect(Math.abs(Math.round(b.xz[2 * i + 1] / 40) % 3)).toBe(0)
    }
  })

  it('the same cell planned twice gives the same mesh (no pop on a rebuild)', () => {
    const d1 = terrainDiet(bounds, westRoute)
    const d2 = terrainDiet(bounds, westRoute)
    expect(planTerrain({ ...base, diet: d2 }).xz).toEqual(planTerrain({ ...base, diet: d1 }).xz)
  })
})

describe('GP3c morph lattice', () => {
  const base = { bounds, border, rowsNearBorderOnly: false, lines: [] }
  const far = terrainDiet(bounds, () => Infinity)
  const lattice = (p: ReturnType<typeof planTerrain>) => {
    const s = new Set<string>()
    for (let i = 0; i < p.kind.length; i++) if (p.kind[i] === VERTEX_LATTICE && borderDist(p.xz[2 * i], p.xz[2 * i + 1]) > DIET_EDGE_M + 30) s.add(`${p.xz[2 * i]},${p.xz[2 * i + 1]}`)
    return s
  }
  const triKeys = (p: ReturnType<typeof planTerrain>) => {
    const s = new Set<string>()
    for (let t = 0; t < p.tris.length; t += 3) {
      const v = [p.tris[t], p.tris[t + 1], p.tris[t + 2]]
      // Interior triangles only (well inside the thinned area)
      if (v.some((i) => borderDist(p.xz[2 * i], p.xz[2 * i + 1]) < DIET_EDGE_M + 200)) continue
      s.add(v.map((i) => `${p.xz[2 * i]},${p.xz[2 * i + 1]}`).sort().join('|'))
    }
    return s
  }

  it('without it each ring lays its own lattice (24 m thinned to 72, 28 m to 84): R0 misses most R1 points', () => {
    const r0 = lattice(planTerrain({ ...base, grid: 24, diet: far }))
    const r1 = lattice(planTerrain({ ...base, grid: 28, diet: far }))
    let shared = 0
    for (const k of r1) if (r0.has(k)) shared++
    expect(shared / r1.size).toBeLessThan(0.2)
  })

  it('with it R0 holds every R1 point of the thinned squares and triangulates them as R1 does', () => {
    const r0p = planTerrain({ ...base, grid: 24, diet: far, morphLattice: { grid: 28 } })
    const r1p = planTerrain({ ...base, grid: 28, diet: far, morphLattice: { grid: 28 } })
    const r0 = lattice(r0p)
    const r1 = lattice(r1p)
    expect(r1.size).toBeGreaterThan(100)
    for (const k of r1) expect(r0.has(k)).toBe(true)
    const t0 = triKeys(r0p)
    const t1 = triKeys(r1p)
    expect(t1.size).toBeGreaterThan(100)
    let same = 0
    for (const k of t1) if (t0.has(k)) same++
    expect(same).toBe(t1.size)
  })

  it('R0 keeps its own lattice where R1 is much coarser (base 40/80 at level 2: 160 vs 120 m)', () => {
    const own = planTerrain({ ...base, grid: 40, diet: far })
    const ml = planTerrain({ ...base, grid: 40, diet: far, morphLattice: { grid: 80 } })
    expect(Array.from(ml.xz)).toEqual(Array.from(own.xz))
  })
})
