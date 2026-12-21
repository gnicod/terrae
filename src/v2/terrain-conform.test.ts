import { describe, expect, it } from 'vitest'
import { conformRoads } from './terrain-conform'
import { terrainFloor } from './terrain-fit'
import { VERTEX_ROW, VERTEX_SHORE } from './cell-terrain'
import { TerrainSampler } from './terrain-sampler'
import { probeRoads } from './road-probe'
import { refineTriangles } from './terrain-refine'
import { runSync } from '../shared/steps'

const bounds = { minX: -60, maxX: 60, minZ: -60, maxZ: 60 }

// A 120 m square of two triangles per cell, ground 3 m over the road everywhere except the (frozen) border
function grid() {
  const xz: number[] = []
  const n = 7
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) xz.push(-60 + (120 * i) / (n - 1), -60 + (120 * j) / (n - 1))
  const tris: number[] = []
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = j * n + i
    tris.push(a, a + 1, a + n, a + 1, a + n + 1, a + n)
  }
  const position = new Float32Array(n * n * 3)
  for (let v = 0; v < n * n; v++) {
    position[3 * v] = xz[2 * v]
    position[3 * v + 1] = 13
    position[3 * v + 2] = xz[2 * v + 1]
  }
  return { xz, tris, position, n }
}

describe('conformRoads', () => {
  it('cuts the bank below a bridge lane without raising the valley or covering the lower road', () => {
    const bridge = { wayId: 7, cls: 'secondary' as const, sx: [-50, 50], sz: [0, 0], y: [10, 10], kind: ['bridge', 'bridge'] as const }
    const g = grid()
    expect(probeRoads([bridge], bounds, () => 11.69).above).toBeGreaterThan(0)
    const result = runSync(conformRoads(g.xz, g.tris, g.position, [bridge], bounds, () => -Infinity))
    expect(result.fixed).toBeGreaterThan(0)
    expect(result.propped).toBe(0)
    const mesh = new TerrainSampler(g.xz, i => g.position[3 * i + 1], g.tris, bounds, () => Number.NaN)
    runSync(mesh.index())
    for (const z of [-3.6, -1.3, 0, 1.3, 3.6]) expect(mesh.heightAt(0, z)).toBeLessThan(10)
    for (let i = 1; i < g.position.length; i += 3) g.position[i] = 2
    const saved = g.position.slice()
    for (const collectOnly of [false, true]) {
      const clear = runSync(conformRoads(g.xz, g.tris, g.position, [bridge], bounds, () => -Infinity, collectOnly))
      expect(clear.propped).toBe(0)
      expect(clear.refine).toHaveLength(0)
      expect(g.position).toEqual(saved)
    }
    const probe = probeRoads([bridge], bounds, () => 2)
    expect(probe.floating + probe.embankment + probe.above).toBe(0)
    expect(probe.points).toBeGreaterThan(0)
  })

  it('brings ground that stands over a road under it', () => {
    const g = grid()
    const line = { cls: 'residential' as const, sx: [-50, 50], sz: [0, 0], y: [10, 10], kind: ['ground', 'ground'] as ('ground')[] }
    const before = probeRoads([{ wayId: 1, ...line }], bounds, () => 13)
    expect(before.above).toBeGreaterThan(50)
    const stats = runSync(conformRoads(g.xz, g.tris, g.position, [line], bounds, (i) => (g.xz[2 * i] === -60 || g.xz[2 * i] === 60 || g.xz[2 * i + 1] === -60 || g.xz[2 * i + 1] === 60 ? Infinity : -Infinity)))
    expect(stats.fixed).toBeGreaterThan(0)
    const s = new TerrainSampler(g.xz, (i) => g.position[3 * i + 1], g.tris, bounds, () => Number.NaN)
    runSync(s.index())
    const after = probeRoads([{ wayId: 1, ...line }], bounds, (x, z) => s.heightAt(x, z))
    expect(after.above).toBeLessThan(before.above / 5)
  })

  it('gives the points no vertex can follow a vertex of their own (the ground over and under the road)', () => {
    const g = grid()
    // A road that climbs 6 m over ground that is flat at 13 and a second that runs 4 m over a 3 m hollow, every vertex frozen
    const hill = { cls: 'residential' as const, sx: [-50, 50], sz: [0, 0], y: [10, 16], kind: ['ground', 'ground'] as ('ground')[] }
    const air = { cls: 'residential' as const, sx: [-50, 50], sz: [30, 30], y: [17, 17], kind: ['ground', 'ground'] as ('ground')[] }
    const frozen = () => Infinity
    const stats = runSync(conformRoads(g.xz, g.tris, g.position, [hill, air], bounds, frozen))
    expect(stats.refine.length).toBeGreaterThan(40)
    const snapshot = g.position.slice()
    const collected = runSync(conformRoads(g.xz, g.tris, g.position, [hill, air], bounds, frozen, true))
    expect(collected.refine).toEqual(stats.refine)
    expect(g.position).toEqual(snapshot)
    const r = runSync(refineTriangles(Float64Array.from(g.xz), Uint32Array.from(g.tris), g.position, stats.refine))
    expect(r.added).toBeGreaterThan(10)
    expect(r.tris.length).toBe(g.tris.length + 6 * r.added)
    const s = new TerrainSampler(r.xz, (i) => r.position[3 * i + 1], r.tris, bounds, () => Number.NaN)
    runSync(s.index())
    const lines = [{ wayId: 1, ...hill }, { wayId: 2, ...air }]
    const before = new TerrainSampler(g.xz, (i) => g.position[3 * i + 1], g.tris, bounds, () => Number.NaN)
    runSync(before.index())
    const was = probeRoads(lines, bounds, (x, z) => before.heightAt(x, z))
    const now = probeRoads(lines, bounds, (x, z) => s.heightAt(x, z))
    expect(was.above + was.floating).toBeGreaterThan(100)
    // The refined mesh is a mesh: counter-clockwise triangles, every edge shared by at most two, none degenerate
    const count = new Map<number, number>()
    for (let t = 0; t < r.tris.length; t += 3) {
      const [a, b, c] = [r.tris[t], r.tris[t + 1], r.tris[t + 2]]
      const area = (r.xz[2 * b] - r.xz[2 * a]) * (r.xz[2 * c + 1] - r.xz[2 * a + 1]) - (r.xz[2 * c] - r.xz[2 * a]) * (r.xz[2 * b + 1] - r.xz[2 * a + 1])
      expect(area).toBeGreaterThan(1e-6)
      for (const [u, v] of [[a, b], [b, c], [c, a]]) {
        const k = Math.min(u, v) * 100000 + Math.max(u, v)
        count.set(k, (count.get(k) ?? 0) + 1)
      }
    }
    expect(Math.max(...count.values())).toBeLessThanOrEqual(2)
    expect([...count.values()].filter((v) => v === 1).length).toBe(24)
    expect(now.above + now.floating).toBeLessThan((was.above + was.floating) / 10)
  })
})

it('allows a high trail bank to be cut by a lower road without moving the trail or a shoreline', () => {
  const plan = {
    xz: new Float64Array(6), tris: new Uint32Array(0), nBorder: 0,
    line: new Int32Array(3), sample: new Int32Array(3),
    kind: Uint8Array.of(VERTEX_ROW, VERTEX_ROW, VERTEX_SHORE), off: Float32Array.of(0, -3, 10),
  }
  const floor = (i: number) => terrainFloor(plan, [{ cls: 'path', sx: [0], sz: [0], y: [340], kind: ['ground'] }], i)
  expect(floor(0)).toBe(338.5)
  expect(floor(1)).toBe(-Infinity)
  expect(floor(2)).toBe(Infinity)
})
