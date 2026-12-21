import { Color } from 'three'
import { expect, it } from 'vitest'
import { GEOMETRY } from '../shared/detail'
import { hillsideCards, hillsidePatch, paintHillside } from './hillside'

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

it('reserves silhouettes only at high detail or above and caps the cost at 1840 triangles', () => {
  expect(hillsideCards(GEOMETRY.low.treeDensity)).toBe(0)
  expect(hillsideCards(GEOMETRY.medium.treeDensity)).toBe(0)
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
