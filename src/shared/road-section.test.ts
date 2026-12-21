import { describe, expect, it } from 'vitest'
import { runSync } from './steps'
import { trackFromLocal } from './route-track'
import { countrySection, mappedWidths } from './road-section'
import type { RoadLine } from './roads'

const straight = trackFromLocal([[0, 0], [400, 0]], x => 0.05 * x)!
const road = (cls: string, z = 0, bridge = false): RoadLine => ({
  points: [[400, z], [0, z]], cls, surface: 'paved', bridge, oneway: false,
})

describe('mapped GPX road width', () => {
  it('accepts a reversed aligned street without moving any track sample or grade', () => {
    const before = structuredClone(straight)
    const width = runSync(mappedWidths(straight, [road('minor', 1)], 0, 400, [{ s0: 115, s1: 135 }]))
    expect(width(76)).toBeCloseTo(2.375)
    expect(width(100)).toBeGreaterThan(width(76))
    expect(width(115)).toBe(3)
    expect(width(130)).toBe(3)
    expect(width(400)).toBe(3)
    for (let s = 1; s <= 400; s++) expect(Math.abs(width(s) - width(s - 1))).toBeLessThan(0.041)
    expect(straight).toEqual(before)
  })

  it('does not borrow a parallel road, crossing, overpass or isolated short match', () => {
    const crossing: RoadLine = { ...road('minor'), points: [[200, -100], [200, 100]] }
    const short: RoadLine = { ...road('minor'), points: [[192, 0], [208, 0]] }
    for (const lines of [
      [road('minor', 4)], [crossing], [short], [road('minor', 1, true)],
      [road('minor', 0.8), road('primary', -0.5)], [road('path')], [],
    ]) {
      const width = runSync(mappedWidths(straight, lines, 0, 400, []))
      expect(width(200)).toBe(3)
    }
  })

  it('matches chunk seams between samples and leaves the join level', () => {
    const left = runSync(mappedWidths(straight, [road('minor')], 0, 203, []))
    const right = runSync(mappedWidths(straight, [road('tertiary')], 203, 400, []))
    expect(left(203)).toBe(right(203))
    expect(left(202.99)).toBeCloseTo(right(203.01), 2)
  })
})

it('banks the outside of a bend and fades back to a normal crown at a village or junction', () => {
  const arc: [number, number][] = Array.from({ length: 41 }, (_, i) => [80 * Math.sin(i / 20), 80 * (1 - Math.cos(i / 20))])
  const track = trackFromLocal(arc, () => 0)!
  const bend = countrySection(track, 80, 3.2, 60, 200, true)
  expect(bend.slope).toBeLessThan(-0.01)
  expect(bend.slope).toBeGreaterThan(-0.025)
  expect(countrySection(track, 80, 3.2, 0, 200, true)).toEqual({ half: 3.2, slope: -0 })
  expect(Math.abs(countrySection(track, 80, 3.2, 60, 10).slope)).toBe(0)
  expect(bend.half).toBeGreaterThan(countrySection(straight, 80, 3.2, 60, 200, true).half)
})
