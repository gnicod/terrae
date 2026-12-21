import { describe, expect, it } from 'vitest'
import { COMBINE_FRAG } from '../shared-scene/post'
import { CLEAR_FROM_M, CLEAR_K, clearAirCombine, clearAirDepth, longViewCombine, rayDensity } from './far-haze'
import { withRainFrag } from './weather-v2'

describe('clear air (LV6)', () => {
  it('leaves the near cells alone and thins the far haze with the ray density', () => {
    expect(clearAirDepth(2500, 0, 0)).toBe(2500)
    expect(clearAirDepth(2500, 1500, 0, 0.8)).toBeCloseTo(2000, 0)
    // continuous at the switch
    expect(clearAirDepth(CLEAR_FROM_M + 1, 1500, 0, 0.8)).toBeCloseTo(clearAirDepth(CLEAR_FROM_M - 1, 1500, 0, 0.8), -1)
    expect(clearAirDepth(CLEAR_FROM_M + 10000, 0, 0)).toBeCloseTo(CLEAR_FROM_M + 10000 / CLEAR_K, 0)
    // past CLEAR_TO_M the horizon thickens again: 75 km of plain length is reached by ~100 km
    expect(clearAirDepth(100000, 0, 0)).toBeGreaterThan(70000)
    // a plane at 1500 m looking at the coast sees thinner air than a level ray at the floor
    expect(rayDensity(1500, 0)).toBeLessThan(0.7)
    expect(rayDensity(0, 0)).toBe(1)
    // continuous at the switch between the level and the sloped formula
    expect(rayDensity(0, 19.9)).toBeCloseTo(rayDensity(0, 20.1), 2)
    // high ground sits in thin air
    expect(rayDensity(0, 2500)).toBeLessThan(0.5)
  })

  it('patches the post combine on top of the long view, and throws when it changed', () => {
    for (const frag of [COMBINE_FRAG, withRainFrag(COMBINE_FRAG)]) {
      const out = clearAirCombine(longViewCombine(frag))
      expect(out).toContain('float caE')
      expect(out).toContain('(1.0 - exp(-max(caE - 900.0, 0.0) / haze.x))')
      expect(out).toContain('(1.0 - max(sky, lvSky))')
    }
    expect(() => clearAirCombine('void main() {}')).toThrow()
  })
})
