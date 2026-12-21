import { describe, expect, it } from 'vitest'
import { skylineFor, skylineScale, skylineShown, SKYLINE_FROM_M } from './skyline'

describe('skyline landmarks', () => {
  it('picks the landmarks within 90 km of a route', () => {
    const bedoin = [{ lng: 5.18, lat: 44.124 }, { lng: 5.279, lat: 44.174 }]
    expect(skylineFor(bedoin).map((l) => l.id)).toContain('ventoux')
    expect(skylineFor(bedoin).map((l) => l.id)).not.toContain('eiffel')
  })
  it('leaves the near ones to the OSM extras and grows the far ones, at most 3 times', () => {
    expect(skylineShown(SKYLINE_FROM_M - 1)).toBe(false)
    expect(skylineShown(30000)).toBe(true)
    expect(skylineShown(120000)).toBe(false)
    expect(skylineScale(5000)).toBe(1)
    expect(skylineScale(24000)).toBe(2)
    expect(skylineScale(40000)).toBe(3)
    expect(skylineScale(90000)).toBe(3)
  })
})

it('uses regional silhouettes and honours the opening camera minimum', () => {
  for (const [lat, lng, kind] of [[45.07, 7.69, 'mole'], [41.42, 2.11, 'collserola'], [44.17, 5.28, 'ventoux']] as const) {
    expect(skylineFor([{ lat, lng }]).some(l => l.kind === kind)).toBe(true)
  }
  expect(skylineShown(2100, 1500)).toBe(true)
  expect(skylineShown(2100)).toBe(false)
  expect(skylineShown(90100, 1500)).toBe(false)
})
