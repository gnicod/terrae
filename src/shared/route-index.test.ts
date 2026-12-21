import { expect, it } from 'vitest'
import { RouteIndex } from './route-index'

it('matches brute force for dense, sparse and overlapping columns at short and long range', () => {
  const x = Float64Array.from({ length: 600 }, (_, i) => i % 4 === 0 ? -120 : Math.floor(i / 180) * 950 + 80 * Math.cos(i * .21))
  const z = Float64Array.from(x, (_, i) => (i % 180 - 90) * 18)
  const index = new RouteIndex({ x, z, s: new Float64Array(x.length), n: x.length })
  for (const radius of [8, 20, 60, 160, 161, 600, 3000]) {
    for (let k = 0; k < 100; k++) {
      const px = k % 3 === 0 ? -122 : 990 + 1140 * Math.cos(k * .33)
      const pz = 1880 * Math.sin(k * .233)
      let best = radius * radius, at = -1
      for (let i = 0; i < x.length; i++) {
        const d = (x[i] - px) ** 2 + (z[i] - pz) ** 2
        if (d < best) {
          best = d
          at = i
        }
      }
      expect(index.nearest(px, pz, radius)).toEqual({ i: at, d: at < 0 ? Infinity : Math.sqrt(best) })
    }
  }
})

it('preserves tie order, strict radius and empty routes', () => {
  const x = Float64Array.from([20, -20, -20, -20])
  const z = Float64Array.from([20, 20, -20, -20])
  const samples = { x, z, s: new Float64Array(x.length), n: x.length }
  const index = new RouteIndex(samples)
  expect(index.nearest(0, 0, 60).i).toBe(2)
  expect(index.nearest(0, 20, 20).i).toBe(-1)
  expect(new RouteIndex({ ...samples, n: 0 }).nearest(0, 0, 3000).i).toBe(-1)
})
