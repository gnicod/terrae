import { describe, expect, it } from 'vitest'
import { WATER_COLOUR_IDS, WATER_TINTS } from './water-palette'

describe('water palette', () => {
  it('keeps the tuned look at index 0 and for the sea, karst and deep lakes', () => {
    expect(WATER_COLOUR_IDS[0]).toBe('sea')
    for (const id of ['sea', 'karst-blue', 'deep-blue'] as const) expect(WATER_TINTS[id].amt).toBe(0)
  })
  it('has a colour for every class, once', () => {
    expect(new Set(WATER_COLOUR_IDS).size).toBe(WATER_COLOUR_IDS.length)
    expect(Object.keys(WATER_TINTS).sort()).toEqual([...WATER_COLOUR_IDS].sort())
  })
  it('browns peat and silt, never magenta', () => {
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    for (const t of Object.values(WATER_TINTS)) for (const h of [t.shallow, t.deep]) {
      const [r, g] = rgb(h)
      expect(g).toBeGreaterThanOrEqual(r * 0.6)
    }
    const [r, , b] = rgb(WATER_TINTS['tannin-brown'].shallow)
    expect(r).toBeGreaterThan(b)
  })
})
