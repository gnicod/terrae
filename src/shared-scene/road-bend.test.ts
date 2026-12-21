import { MeshBasicMaterial } from 'three'
import { describe, expect, it } from 'vitest'
import { bendLane, bendReach } from '../shared/road-bend'
import { gradeAt, tangentAt, trackAt, visualPitchAt, type Track } from '../shared/route-track'
import { roadHeight, wheelContact } from './road-contact'
import { addRoadStrips, DASH, newBuf, roadRows, rowPositions, stripMesh } from './road-mesh'

// The two opposing turns next to the Montaigu crossing. The survey stations
// are 4 m apart, while the two shortest chords are only 1.46 and 1.35 m.
const plan = [
  [-92.63, 599.93], [-92.18, 603.73], [-91.74, 607.69], [-91.31, 611.86],
  [-90.90, 616.04], [-90.38, 619.70], [-89.53, 621.99], [-88.07, 621.84],
  [-86.12, 619.97], [-83.77, 617.13], [-81.18, 614.08], [-78.60, 611.58],
  [-76.48, 610.35], [-75.36, 611.11], [-75.74, 613.49], [-76.97, 616.78],
  [-78.51, 620.44], [-80, 624.16], [-81.26, 627.86], [-82.31, 631.56],
  [-83.21, 635.31], [-84.03, 639.13], [-84.78, 643.00],
]

function trackOf(points: number[][]): Track {
  const total = (points.length - 1) * 4
  const s = Float64Array.from(points, (_, i) => i * 4)
  return { n: s.length, s, x: Float64Array.from(points, p => p[0]), z: Float64Array.from(points, p => p[1]),
    y: s.map(m => m * .042), gradeY: s.map(m => m * .039), baseAlt: 260, total, routeTotal: total, truncated: false }
}

describe('tight GPX bends', () => {
  for (const extra of [false, true]) it('keeps both tyres over the ribbon and every strip facing up' + (extra ? ' with extra crossing rows' : ''), () => {
    const t = trackOf(plan)
    const base = newBuf()
    const rows = rowPositions(t, roadRows(t, 0, t.n - 1), extra ? Array.from({ length: 76 }, (_, i) => i * 1.1) : [])
    addRoadStrips(base, newBuf(), t, rows, { half: 3, asphalt: DASH, edgeLines: true, dashes: true, supportY: () => 0 })
    for (let i = 0; i < base.i.length; i += 3) {
      const [a, b, c] = base.i.slice(i, i + 3).map(v => 3 * v)
      const p = base.p
      const area = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])
      expect(area, 'station ' + base.r[a + 1]).toBeGreaterThan(0)
    }
    const mat = new MeshBasicMaterial()
    const mesh = stripMesh(base, mat)!
    const height = roadHeight(mesh.geometry)
    for (let s = 8; s < t.total - 8; s += .125) {
      const [tx, tz] = tangentAt(t, s, 4)
      const p = trackAt(t, s)
      for (const dir of [-1, 1]) {
        const lane = bendLane(t, s, dir * 1.3)
        expect(lane * dir).toBeGreaterThan(0)
        const hit = wheelContact(height, p.x - tz * lane, p.z + tx * lane, tx, tz, p.y, visualPitchAt(t, s))
        expect(hit, 'station ' + s).toBeDefined()
        expect(Math.abs(hit!.y - p.y - .06)).toBeLessThan(.065)
      }
      expect(gradeAt(t, s)).toBeCloseTo(.039, 10)
    }
    mesh.geometry.dispose()
    mat.dispose()
    expect(t).toEqual(trackOf(plan))
  })

  it('keeps separation where opposite arms run parallel below the hairpin', () => {
    const t = trackOf([[0, 0], [4, 0], [8, 0], [12, 0], [14, 2], [12, 4], [8, 4], [4, 4], [0, 4]])
    for (const i of [1, 7]) {
      expect(bendReach(t, t.s[i], i, 1)).toBeCloseTo(1.92)
      expect(bendReach(t, t.s[i], i, -1)).toBeGreaterThan(4.4)
    }
  })

  it('ends a retraced road with two full-width cross sections at the exact turnaround', () => {
    const t = trackOf([[0, 0], [4, 0], [8, 0], [9.5, 0], [8, 0], [4, 0], [0, 0]])
    const base = newBuf()
    addRoadStrips(base, newBuf(), t, rowPositions(t, roadRows(t)), { half: 3, asphalt: DASH, edgeLines: true, dashes: true, supportY: () => 0 })
    let rims = 0
    for (let i = 0; i < base.r.length; i += 3) {
      if (base.r[i + 1] === 12 && base.r[i + 2] === 3 && Math.abs(base.p[i + 2]) === 3) rims++
    }
    expect(rims).toBe(4)
    for (let i = 0; i < base.i.length; i += 3) {
      const [a, b, c] = base.i.slice(i, i + 3).map(v => 3 * v)
      const p = base.p
      expect((p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])).toBeGreaterThan(0)
    }
  })

  it('leaves normal lane offsets unchanged on a straight road', () => {
    const t = trackOf(plan.map((_, i) => [0, i * 4]))
    for (const lane of [-2, -1.3, 0, 1.3, 2]) expect(bendLane(t, 35, lane)).toBe(lane)
  })
})
