import { describe, expect, it } from 'vitest'
import { deckFor, type DeckInput } from './deck'

const alps: DeckInput = { season: 'autumn', part: 'dawn', elDeg: 6, dryness: 0.2, biome: 'continental', weatherSky: null, lng: 6.4, lat: 45.06, minY: 700 }

describe('the v2 valley fog deck', () => {
  it('fills the Alps valleys on an October dawn, 200 m over the lowest road', () => {
    const d = deckFor(alps)
    expect(d.amt).toBeGreaterThan(0.5)
    expect(d.top).toBe(900)
  })
  it('lets a partly sky keep it, and overcast or rain remove it', () => {
    expect(deckFor({ ...alps, weatherSky: 'partly' }).amt).toBeGreaterThan(0.5)
    for (const w of ['overcast', 'rain', 'fog', 'storm', 'snow']) expect(deckFor({ ...alps, weatherSky: w }).amt).toBe(0)
  })
  it('is gone at midday and in summer', () => {
    expect(deckFor({ ...alps, part: 'midday', elDeg: 45 }).amt).toBe(0)
    expect(deckFor({ ...alps, season: 'summer' }).amt).toBe(0)
  })
  it('holds the Tenerife sea of cloud at 1,500 m in fair weather, even in summer', () => {
    const t = deckFor({ ...alps, season: 'summer', part: 'midday', elDeg: 60, lng: -16.64, lat: 28.27, minY: 0, biome: null })
    expect(t.top).toBe(1500)
    expect(t.amt).toBeCloseTo(0.85, 2)
    expect(deckFor({ ...alps, season: 'summer', lng: -16.64, lat: 28.27, weatherSky: 'overcast' }).amt).toBe(0)
  })
})
