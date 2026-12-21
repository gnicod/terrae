import { describe, expect, it } from 'vitest'
import { buildParcelGrid, EDGE_CAP_M, parcelSeed, type PatchPoly } from './field-patchwork'

type Pt = [number, number]
const rect = (x0: number, z0: number, x1: number, z1: number): Pt[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]]
const A = { minX: 0, minZ: 0, maxX: 1700, maxZ: 1700 }
const B = { minX: 1700, minZ: 0, maxX: 3400, maxZ: 1700 }
const BUF = 27

/** Sutherland-Hodgman against x in [lo, hi] (the tile's buffered square, as the MVT cut does) */
function clipX(ring: Pt[], lo: number, hi: number): Pt[] {
  const cut = (pts: Pt[], keep: (p: Pt) => boolean, at: (a: Pt, b: Pt) => Pt): Pt[] => {
    const out: Pt[] = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]
      const b = pts[(i + 1) % pts.length]
      if (keep(a)) out.push(a)
      if (keep(a) !== keep(b)) out.push(at(a, b))
    }
    return out
  }
  const open = ring.slice(0, -1)
  const atX = (x: number) => (a: Pt, b: Pt): Pt => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])]
  const r = cut(cut(open, (p) => p[0] >= lo, atX(lo)), (p) => p[0] <= hi, atX(hi))
  return [...r, r[0]]
}
const poly = (ring: Pt[], clip: typeof A, holes: Pt[][] = []): PatchPoly => ({ ring, holes, clip })

describe('parcel index', () => {
  it('answers a point with the parcel number, holes punch through, outside is 0', () => {
    const g = buildParcelGrid([poly(rect(100, 100, 300, 300), A, [rect(180, 180, 220, 220)]), poly(rect(400, 100, 500, 300), A)], A)!
    expect(g.count).toBe(2)
    expect(g.idAt(150, 150)).toBe(1)
    expect(g.idAt(200, 200)).toBe(0)
    expect(g.idAt(450, 200)).toBe(2)
    expect(g.idAt(350, 200)).toBe(0)
    expect(g.idAt(50, 50)).toBe(0)
    expect(g.idAt(-5000, 0)).toBe(0)
  })
  it('is null when no polygon reaches the grid', () => {
    expect(buildParcelGrid([poly(rect(9000, 9000, 9100, 9100), A)], A)).toBeNull()
    expect(buildParcelGrid([], A)).toBeNull()
  })
  it('measures the distance to the edge, capped at 40 m, and 0-ish on the edge', () => {
    const g = buildParcelGrid([poly(rect(100, 100, 500, 500), A)], A)!
    expect(g.edgeAt(300, 300)).toBe(EDGE_CAP_M)
    expect(g.edgeAt(104, 300)).toBeLessThan(10)
    const at20 = g.edgeAt(120, 300)
    expect(at20).toBeGreaterThan(12)
    expect(at20).toBeLessThan(28)
    expect(g.edgeAt(104, 300)).toBeLessThan(g.edgeAt(135, 300))
  })
  it('does not wash at the data\'s cut: a field clipped by the tile buffer keeps its interior distance at the border', () => {
    const full = rect(1500, 300, 2300, 700)
    const inA = clipX(full, -1e9, A.maxX + BUF)
    const g = buildParcelGrid([poly(inA, A)], A)!
    // The cell's east border at x = 1700, 27 m before the cut edge at 1727: the real edge is far, the cut is not an edge
    expect(g.idAt(1699, 500)).toBe(1)
    expect(g.edgeAt(1699, 500)).toBe(EDGE_CAP_M)
    // The same point in a world with the real west edge 10 m away does wash
    const near = buildParcelGrid([poly(rect(1690, 300, 2300, 700), A)], A)!
    expect(near.edgeAt(1699, 500)).toBeLessThan(20)
  })
  it('builds a farm cell fast (12 parcels, a 1.7 km cell)', () => {
    const ps: PatchPoly[] = []
    for (let i = 0; i < 12; i++) ps.push(poly(rect(100 + (i % 4) * 400, 100 + Math.floor(i / 4) * 500, 450 + (i % 4) * 400, 550 + Math.floor(i / 4) * 500), A))
    const g = buildParcelGrid(ps, A)!
    expect(g.count).toBe(12)
    expect(g.ms).toBeLessThan(40)
  })
})

describe('parcel seed', () => {
  const sloped: Pt[] = [[1450, 300], [1900, 380], [2250, 520], [2100, 800], [1600, 700], [1450, 300]]
  it('is the same for the pieces two neighbouring cells see of one field', () => {
    const a = parcelSeed(poly(clipX(sloped, -1e9, A.maxX + BUF), A))
    const b = parcelSeed(poly(clipX(sloped, B.minX - BUF, 1e9), B))
    expect(a).toBe(b)
  })
  it('differs between fields and is stable under rotation and winding of the ring', () => {
    const s = parcelSeed(poly(sloped, A))
    const other = parcelSeed(poly(sloped.map(([x, z]) => [x, z + 311] as Pt), A))
    expect(other).not.toBe(s)
    const open = sloped.slice(0, -1)
    const rotated: Pt[] = [...open.slice(2), ...open.slice(0, 2)]
    expect(parcelSeed(poly([...rotated.reverse(), rotated[0]], A))).toBe(s)
  })
  it('a whole field inside one cell is seeded by its canonical start, not by the cell', () => {
    const r = rect(300, 300, 520, 640)
    expect(parcelSeed(poly(r, A))).toBe(parcelSeed(poly(r, { minX: -50, minZ: -50, maxX: 1650, maxZ: 1650 })))
  })
})
