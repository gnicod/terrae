import { describe, expect, it } from 'vitest'
import { easeSlivers, flipSlivers, isSliver, legalizeDelaunay, refineTriangles, type RefinePoint } from './terrain-refine'

function runSync<T>(g: Generator<unknown, T>): T {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

// A 10 m square in two triangles at 1 m; the road there wants the ground at 0
const xz = Float64Array.from([0, 0, 10, 0, 10, 10, 0, 10])
const tris = Uint32Array.from([0, 2, 1, 0, 3, 2])
const position = Float32Array.from([0, 1, 0, 10, 1, 0, 10, 1, 10, 0, 1, 10])
const point = (x: number, z: number, tri: number): RefinePoint => ({ x, z, tri, lo: -0.5, hi: 0.05, yHi: -0.08, yLo: -0.3 })

describe('refineTriangles (J13b)', () => {
  it('puts a vertex where the ground misses the road', () => {
    const r = runSync(refineTriangles(xz, tris, position, [point(7, 2, 0)]))
    expect(r.added).toBe(1)
    expect(r.position[3 * 4 + 1]).toBeCloseTo(-0.08, 5)
  })
  it('never puts one a few cm inside the rim of the mesh (it would read as a border vertex at another height)', () => {
    // A 2 m square: the edge rule moves the point in by a bary of 0.04, 8 cm
    const small = Float64Array.from(xz, (v) => v / 5)
    const r = runSync(refineTriangles(small, tris, position, [point(1, 0.02, 0)]))
    expect(r.added).toBe(0)
    expect(r.skipped).toBe(1)
  })
  it('lowers a refinement corner a point beside it cannot split', () => {
    const one = runSync(refineTriangles(xz, tris, position, [point(7, 2, 0)]))
    // The second round: a point 0.2 m from the first round's vertex (in triangle 2 of the refined mesh), which is free (freeFrom = the planned count)
    const again = runSync(refineTriangles(one.xz, one.tris, Float32Array.from(one.position).map((v, i) => (i === 3 * 4 + 1 ? 0.3 : v)), [point(7.2, 2, 2)], 4))
    expect(again.added).toBe(0)
    expect(again.position[3 * 4 + 1]).toBeLessThan(0.3)
  })
})

/** The undirected edges of a triangle list, as 'a-b' with a < b */
const edgesOf = (t: ArrayLike<number>) => {
  const out = new Set<string>()
  for (let i = 0; i < t.length; i += 3) for (let c = 0; c < 3; c++) {
    const a = t[i + c]
    const b = t[i + ((c + 1) % 3)]
    out.add(a < b ? `${a}-${b}` : `${b}-${a}`)
  }
  return out
}

describe('sliver repair (J13b)', () => {
  // A kite split along its long diagonal 0-2: a 10 cm blade (0 1 2) and a fat triangle (0 2 3)
  const dxz = Float64Array.from([0, 0, 2, -0.1, 4, 0, 2, 2])
  const dtris = Uint32Array.from([0, 1, 2, 0, 2, 3])
  it('legalizeDelaunay flips the long diagonal of a thin quad to the short one', () => {
    const r = legalizeDelaunay(dxz, dtris)
    expect(r.flipped).toBe(1)
    expect(edgesOf(r.tris).has('1-3')).toBe(true)
    expect(edgesOf(r.tris).has('0-2')).toBe(false)
  })
  it('flipSlivers turns a steep blade pair onto the other diagonal and leaves its input alone', () => {
    // The blade's tip 0.4 m under the rest: it folds 0.4 m over 10 cm
    const pos = Float32Array.from([0, 0, 0, 2, -0.4, -0.1, 4, 0, 0, 2, 0, 2])
    expect(isSliver(dxz, pos, 0, 1, 2)).toBe(true)
    // After conforming a road, the same flip would lift its shoulder.
    expect(flipSlivers(dxz, dtris, pos, .05).stats.flipped).toBe(0)
    const r = flipSlivers(dxz, dtris, pos)
    expect(r.stats.flipped).toBe(1)
    expect(edgesOf(r.tris).has('1-3')).toBe(true)
    expect(Array.from(dtris)).toEqual([0, 1, 2, 0, 2, 3])
  })
  it('easeSlivers steps a bank vertex toward its neighbours until the spike is gone, never a fixed one', () => {
    // Tibidabo km 0.5: a vertex 1.3 m under the road edge 1 m away (vertex 1 is the road edge, fixed)
    const xz2 = Float64Array.from([-334.62, -55.89, -334.85, -54.83, -334.51, -55.49])
    const pos = Float32Array.from([-334.62, 112.92, -55.89, -334.85, 114.2, -54.83, -334.51, 113.02, -55.49])
    const t2 = Uint32Array.from([0, 1, 2])
    expect(isSliver(xz2, pos, 0, 1, 2)).toBe(true)
    const r = easeSlivers(xz2, t2, pos, (i) => i !== 1)
    expect(r.eased).toBe(1)
    expect(r.left).toBe(0)
    expect(pos[4]).toBeCloseTo(114.2, 4)
    expect(Math.abs(pos[1] - 112.92) + Math.abs(pos[7] - 113.02)).toBeLessThanOrEqual(1.5)
  })
  it('easeSlivers leaves a sliver whose vertices are all fixed', () => {
    const pos = Float32Array.from([0, 0, 0, 2, -0.4, -0.1, 4, 0, 0])
    expect(isSliver(dxz, pos, 0, 1, 2)).toBe(true)
    const r = easeSlivers(dxz, Uint32Array.from([0, 1, 2]), pos, () => false)
    expect(r).toEqual({ eased: 0, left: 1 })
  })
})
