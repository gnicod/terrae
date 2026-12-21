import { describe, expect, it } from 'vitest'
import { EDGE_CHORD_RAD, breakAtJoin, edgeAt, edgePieces } from './route-edge'

describe('route edge rows (P15)', () => {
  // A quarter circle of radius 8 m sampled every 4 m (29 degrees apart)
  const R = 8
  const samples = [0, 0.5, 1.0, 1.5].map((a) => ({ x: R * Math.sin(a), z: R * (1 - Math.cos(a)), dx: Math.cos(a), dz: Math.sin(a) }))
  it('adds no row on a straight run', () => {
    expect(edgePieces(1, 0, 1, 0)).toBe(1)
  })
  it('cuts a 29 degree gap into chords of at most 4 degrees', () => {
    const a = samples[0]
    const b = samples[1]
    const pieces = edgePieces(a.dx, a.dz, b.dx, b.dz)
    expect(pieces).toBe(Math.ceil(0.5 / EDGE_CHORD_RAD))
    const out = { x: 0, z: 0, tx: 0, tz: 0 }
    let px = a.x
    let pz = a.z
    let ph = Math.atan2(a.dz, a.dx)
    for (let q = 1; q <= pieces; q++) {
      edgeAt(a.x, a.z, a.dx, a.dz, b.x, b.z, b.dx, b.dz, q / pieces, out)
      // The row stays on the circle to 3 cm
      expect(Math.abs(Math.hypot(out.x, out.z - R) - R)).toBeLessThan(0.03)
      const h = Math.atan2(out.z - pz, out.x - px)
      expect(Math.abs(h - ph)).toBeLessThan(EDGE_CHORD_RAD * 1.2)
      ph = h
      px = out.x
      pz = out.z
    }
    expect(Math.hypot(out.x - b.x, out.z - b.z)).toBeLessThan(1e-9)
  })
})

it('breaks course paint at both sides of a gap and a tight reversal but stays continuous on a hairpin', () => {
  const x = [-78.7, -75.8, -73.6, -72.2, -75, -75.8, -79.7]
  const z = [616.6, 614, 611.9, 612.2, 613.1, 614, 619.6]
  expect(x.map((_, i) => breakAtJoin(x, z, [0, 1, 1, 0, 1, 1, 1], i)))
    .toEqual([false, true, false, true, true, false, false])
  expect(breakAtJoin(x, z, x.map(() => 1), 3)).toBe(true)
  expect(breakAtJoin([0, 4, 7.5], [0, 0, 2], [1, 1, 1], 1)).toBe(false)
})
