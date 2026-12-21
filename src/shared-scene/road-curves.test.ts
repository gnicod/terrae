import { expect, it } from 'vitest'
import { roundRoadRows, rowDirection } from './road-curves'
import { addRoadStrips, DASH, newBuf } from './road-mesh'
import { trackFromLocal } from '../shared/route-track'

const arc = (radius: number) => Array.from({ length: 7 }, (_, i) => {
  const s = i * 4
  const angle = s / radius
  return { s, x: radius * Math.sin(angle), y: s * 0.06, z: radius * Math.cos(angle) }
})

it('rounds a bend between fixed samples and keeps station and grade linear', () => {
  const anchors = arc(40)
  const rows = roundRoadRows(anchors, (_, p) => p)
  expect(rows.length).toBeGreaterThan(anchors.length)
  for (const a of anchors) expect(rows).toContain(a)
  for (const [i, p] of rows.entries()) {
    if (i) expect(p.s).toBeGreaterThan(rows[i - 1].s)
    expect(p.y).toBeCloseTo(p.s * 0.06, 10)
    if (p.s >= 4 && p.s <= 20) {
      // The unrounded four-metre chord misses the circle by 5 cm.
      expect(Math.abs(Math.hypot(p.x, p.z) - 40)).toBeLessThan(0.001)
    }
  }
})

it('bounds hairpin displacement, retains the bridge span and keeps the normals finite', () => {
  const anchors = arc(9)
  const rows = roundRoadRows(anchors, (_, p) => p, a => a.s !== 8)
  expect(rows.length).toBeGreaterThan(anchors.length)
  expect(rows.some(p => p.s > 8 && p.s < 12)).toBe(false)
  rows.forEach((p, i) => {
    const j = Math.min(anchors.length - 2, Math.floor(p.s / 4))
    const a = anchors[j]
    const b = anchors[j + 1]
    const t = (p.s - a.s) / 4
    const dx = p.x - a.x - t * (b.x - a.x)
    const dz = p.z - a.z - t * (b.z - a.z)
    expect(Math.hypot(dx, dz)).toBeLessThanOrEqual(0.080001)
    const { tx, tz } = rowDirection(rows, i)
    expect(Math.hypot(tx, tz)).toBeCloseTo(1)
  })
})

it('adds no geometry on straight, repeated or zero-length samples', () => {
  const line = [0, 4, 8, 8, 12, 24].map(s => ({ s, x: s, z: 0, y: 1 }))
  expect(roundRoadRows(line, (_, p) => p)).toEqual(line)
  expect(roundRoadRows(line.slice(0, 0), (_, p) => p)).toEqual([])
})

it('keeps the ends and interior of painted dashes on the curved crown', () => {
  const track = trackFromLocal(arc(40).map(p => [p.x, p.z]), () => 0, { cornerM: 0 })!
  const base = newBuf()
  const paint = newBuf()
  addRoadStrips(base, paint, track, [0, 5, 10, 15, 20, track.total],
    { half: 3, asphalt: DASH, edgeLines: false, dashes: true })
  const stations = []
  for (let i = 0; i < paint.p.length; i += 6) {
    const s = paint.r[i + 1]
    stations.push(s)
    let j = 0
    while (base.r[j + 7] < s) j += 6
    const t = (s - base.r[j + 1]) / (base.r[j + 7] - base.r[j + 1])
    for (const axis of [0, 2]) {
      const centre = (paint.p[i + axis] + paint.p[i + 3 + axis]) / 2
      expect(centre).toBeCloseTo(base.p[j + 3 + axis] * (1 - t) + base.p[j + 9 + axis] * t, 8)
    }
  }
  expect(stations).toContain(12)
  expect(stations).toContain(16)
  expect(stations.some(s => s > 12 && s < 16)).toBe(true)
})

it('breaks both kerb and edge paint when a narrow opening lies between rows', () => {
  const track = trackFromLocal([[0, 0], [100, 0]], () => 0)!
  const base = newBuf()
  const paint = newBuf()
  addRoadStrips(base, paint, track, [0, 10, 12, 24], {
    half: 3, asphalt: DASH, edgeLines: true, dashes: false,
    open: (s, side) => side === 1 && s > 10 && s < 12,
  })
  for (const buf of [base, paint]) {
    const bridgesGap = (side: number) => {
      for (let k = 0; k < buf.i.length; k += 3) {
        const ids = buf.i.slice(k, k + 3).map(i => 3 * i)
        if (!ids.every(i => buf.r[i] * side > 2.6)) continue
        if (ids.some(i => buf.r[i + 1] <= 10) && ids.some(i => buf.r[i + 1] >= 12)) return true
      }
      return false
    }
    expect(bridgesGap(1)).toBe(false)
    expect(bridgesGap(-1)).toBe(true)
  }
})

it('keeps drain slots beyond the asphalt and paints the banked cross-section', () => {
  const track = trackFromLocal([[0, 0], [100, 0]], () => 0)!
  const base = newBuf()
  const paint = newBuf()
  const half = (s: number) => 2.9 + 0.1 * Math.sin(s / 12)
  addRoadStrips(base, paint, track, Array.from(track.s), {
    half: 3, asphalt: DASH, edgeLines: true, dashes: true, drainage: () => true,
    section: s => ({ half: half(s), slope: 0.02 }),
  })
  let drains = 0
  for (let k = 0; k < paint.p.length; k += 3) {
    const offset = paint.r[k]
    const s = paint.r[k + 1]
    if (Math.abs(offset) > half(s)) {
      expect(Math.abs(offset) - half(s)).toBeGreaterThan(0.1)
      drains++
    } else {
      expect(paint.p[k + 1] - offset * 0.02).toBeCloseTo(Math.abs(offset) < 0.1 ? 0.09 : 0.08)
    }
  }
  expect(drains).toBe(64)
})

it('seats the downhill wall in the terrain and leaves bridge spans open', () => {
  const track = trackFromLocal([[0, 0], [60, 0]], () => 0)!
  const base = newBuf()
  addRoadStrips(base, newBuf(), track, [0, 10, 20, 30, 40, 50, 60], {
    half: 3, asphalt: DASH, edgeLines: false, dashes: false,
    supportY: (_, z) => z > 0 ? -8 : 0, noSkirt: s => s > 20 && s < 40,
  })
  const foot: number[] = []
  for (let i = 0; i < base.p.length; i += 3) {
    if (base.p[i + 1] > -8) continue
    expect(base.p[i + 2]).toBeGreaterThan(4)
    foot.push(Math.round(base.p[i]))
  }
  expect(foot).toEqual([0, 10, 20, 40, 50, 60])
})
