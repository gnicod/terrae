import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { hedgeStrip, matchCrossing, riderRuns, TriAcc, zebraQuads, ZEBRA_TRIS } from './cell-extras'
import { ownedLength, railDemand } from './cell-rails'
import type { RoadLine } from '../v2/cell-placement'


const mk = (cls: string, pts: Array<[number, number]>, kinds: string[]): RoadLine =>
  ({ cls, sx: Float64Array.from(pts.map((p) => p[0])), sz: Float64Array.from(pts.map((p) => p[1])), profile: { y: Float64Array.from(pts.map(() => 100)), kind: kinds } }) as unknown as RoadLine
const drain = <T>(g: Generator<unknown, T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}
const B = { minX: 0, minZ: 0, maxX: 1000, maxZ: 1000 }

describe('cell extras (J12)', () => {
  it('rider runs keep only the ground samples the route passes', () => {
    const pts: Array<[number, number]> = Array.from({ length: 41 }, (_x, i) => [i * 10, 500])
    const line = mk('secondary', pts, pts.map(() => 'ground'))
    const side = mk('residential', pts.map(([x]) => [x, 700] as [number, number]), pts.map(() => 'ground'))
    const route = (_x: number, z: number) => (Math.abs(z - 500) < 3 ? 0 : Infinity)
    const runs = drain(riderRuns([line, side], route, B))
    expect(runs).toHaveLength(1)
    expect(runs[0].cls).toBe('secondary')
    expect(runs[0].track.total).toBeGreaterThan(350)
  })

  it('a bridge or tunnel sample breaks the rider run', () => {
    const pts: Array<[number, number]> = Array.from({ length: 41 }, (_x, i) => [i * 10, 500])
    const kinds = pts.map((_p, i) => (i >= 18 && i <= 22 ? 'bridge' : 'ground'))
    const runs = drain(riderRuns([mk('primary', pts, kinds)], () => 0, B))
    expect(runs).toHaveLength(2)
  })

  it('a crossing matches the nearest ground road and not a path or a motorway', () => {
    const pts: Array<[number, number]> = [[0, 0], [100, 0]]
    const road = mk('residential', pts, ['ground', 'ground'])
    const m = matchCrossing([road], { x: 50, z: 1.5 })
    expect(m).not.toBeNull()
    expect(m!.ux).toBeCloseTo(1)
    expect(matchCrossing([road], { x: 50, z: 20 })).toBeNull()
    expect(matchCrossing([mk('path', pts, ['ground', 'ground'])], { x: 50, z: 0 })).toBeNull()
    expect(matchCrossing([mk('motorway', pts, ['ground', 'ground'])], { x: 50, z: 0 })).toBeNull()
    expect(matchCrossing([mk('residential', pts, ['bridge', 'bridge'])], { x: 50, z: 0 })).toBeNull()
  })

  it('a zebra is a few stripes over the crown, within its triangle cost', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const t = zebraQuads(acc, { x: 10, y: 50, z: 10, ux: 1, uz: 0, half: 2.6 })
    expect(t).toBeGreaterThan(0)
    expect(t).toBeLessThanOrEqual(ZEBRA_TRIS)
    expect(acc.p.length).toBe(t * 9)
    for (let i = 1; i < acc.p.length; i += 3) expect(acc.p[i]).toBeCloseTo(50.09)
  })

  it('a hedge leaves out what the filter refuses and what the cell does not own', () => {
    const line: Array<[number, number]> = [[10, 10], [70, 10]]
    const all = { p: [] as number[], c: [] as number[] }
    const full = hedgeStrip(all, line, () => 0, () => true, () => true, 7)
    expect(full).toBeGreaterThan(100)
    const cut = { p: [] as number[], c: [] as number[] }
    const part = hedgeStrip(cut, line, () => 0, (x) => x < 30 || x > 50, () => true, 7)
    expect(part).toBeLessThan(full)
    expect(part).toBeGreaterThan(0)
    const half = { p: [] as number[], c: [] as number[] }
    expect(hedgeStrip(half, line, () => 0, () => true, (x) => x < 40, 7)).toBeLessThan(full)
    expect(all.p.length / 9).toBe(full)
  })

  it('TriAcc concatenates builders and keeps one geometry with normals', () => {
    const acc = new TriAcc()
    acc.add([0, 0, 0, 1, 0, 0, 0, 0, 1], [1, 1, 1, 1, 1, 1, 1, 1, 1])
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 1, 0, 1, 1, 0, 0, 1, 1], 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0, 1, 0, 0], 3))
    acc.addGeo(g)
    expect(acc.tris).toBe(2)
    const out = acc.geometry()!
    expect(out.getAttribute('position').count).toBe(6)
    expect(out.getAttribute('normal').count).toBe(6)
    expect(new TriAcc().geometry()).toBeNull()
  })

  it('a tile line that runs far past the cell costs only the metres the cell owns', () => {
    const pts: Array<[number, number]> = Array.from({ length: 101 }, (_x, i) => [i * 50 - 2000, 500])
    expect(Math.round(ownedLength(pts, B))).toBe(1000)
    expect(Math.round(ownedLength(pts))).toBe(5000)
    const lines = [{ points: pts.map(([x, z]) => [x, z, 100] as [number, number, number]), tunnel: false, bridge: false, narrow: false }]
    expect(railDemand(lines as never, B)).toBe(3000)
  })
})
