import { Color } from 'three'
import { expect, it } from 'vitest'
import { GEOMETRY } from '../shared/detail'
import { hillsideCards, hillsidePatch, mountainCards, paintHillside } from './hillside'

it('varies green slopes continuously in world space without tinting snow or dry ground', () => {
  const samples = Array.from({ length: 200 }, (_, i) => {
    const x = i * 7 - 700
    const patch = hillsidePatch(x, 30)
    expect(patch).toBeCloseTo(hillsidePatch(x + .001, 30), 3)
    const turf = new Color(.15, .35, .08)
    paintHillside(turf, x, 30)
    return turf.g
  })
  expect(Math.max(...samples) - Math.min(...samples)).toBeGreaterThan(.08)
  for (const c of [new Color('#ffffff'), new Color('#e7c982'), new Color('#43465a')]) {
    const original = c.clone()
    paintHillside(c, 11, 42)
    expect(c).toEqual(original)
  }
})

it('scales hillside silhouettes with detail and caps the cost at 1840 triangles', () => {
  expect(hillsideCards(GEOMETRY.low.treeDensity)).toBe(140)
  expect(hillsideCards(GEOMETRY.medium.treeDensity)).toBe(240)
  expect(hillsideCards(GEOMETRY.high.treeDensity)).toBe(414)
  expect(hillsideCards(GEOMETRY.epic.treeDensity) * 4).toBe(1840)
})

it('warms summer clearings and keeps dry ground and snow unchanged', () => {
  const turf = new Color(.15, .35, .08)
  let warmest = 0
  for (let x = -500; x <= 500; x += 5) {
    const c = turf.clone()
    paintHillside(c, x, 30, 1, true)
    warmest = Math.max(warmest, c.r)
    expect(c.g).toBeGreaterThan(c.r)
  }
  expect(warmest).toBeGreaterThan(.23)
  for (const c of [new Color('#fff'), new Color('#e7c982'), new Color('#43465a')]) {
    const base = c.clone()
    paintHillside(c, 11, 42, 1, true)
    expect(c).toEqual(base)
  }
})

it('reserves a bounded tree budget for mountain relief at every quality level', () => {
  const b = { minX: 0, maxX: 1500, minZ: 0, maxZ: 1500 }
  for (const { treeDensity } of Object.values(GEOMETRY)) {
    const cap = mountainCards(treeDensity, b, x => 700 + x * .2)
    expect(cap).toBeGreaterThan(0)
    expect(cap).toBeLessThanOrEqual(1600)
    expect(mountainCards(treeDensity, b, x => 1400 + x * .01)).toBe(0)
    expect(mountainCards(treeDensity, b, x => 2500 + x * .2)).toBe(0)
    expect(mountainCards(treeDensity, b, () => NaN)).toBe(0)
  }
})
