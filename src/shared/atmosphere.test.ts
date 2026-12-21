import { describe, expect, it } from 'vitest'
import { airStretch, heatShimmer, inversionDeck, mistDeck, roadWetness, snowFalling, valleyFogAmount } from './atmosphere'

describe('the air', () => {
  it('fills humid valleys on autumn mornings, lifts with the sun, never in summer or deserts', () => {
    expect(valleyFogAmount('autumn', 'dawn', 6, 0.1, 'oceanic')).toBeGreaterThan(0.8)
    expect(valleyFogAmount('autumn', 'morning', 32, 0.1, 'oceanic')).toBeLessThan(0.4)
    expect(valleyFogAmount('autumn', 'midday', 42, 0.1, 'oceanic')).toBe(0)
    expect(valleyFogAmount('summer', 'dawn', 6, 0.1, 'oceanic')).toBe(0)
    expect(valleyFogAmount('autumn', 'dawn', 6, 0.9, 'hot-desert')).toBe(0)
    expect(valleyFogAmount('winter', 'dawn', 6, 0.1, null)).toBeLessThan(valleyFogAmount('autumn', 'dawn', 6, 0.1, null))
  })
  it('puts the oceanic hill tops in cloud on grey days, never in fair weather or the desert', () => {
    expect(mistDeck('oceanic', 'overcast', 600).amt).toBeGreaterThan(0.5)
    expect(mistDeck('oceanic', 'overcast', 600).baseAboveM).toBeGreaterThanOrEqual(250)
    expect(mistDeck('oceanic', null, 600).amt).toBe(0)
    expect(mistDeck('hot-desert', 'overcast', 600).amt).toBe(0)
    expect(mistDeck('oceanic', 'rain', 100).amt).toBe(0)
  })
  it('wets the road from the weather state (a picked Rain or Storm), High and up only', () => {
    expect(roadWetness({ sky: 'rain', wet: true }, true)).toBeGreaterThan(0.5)
    expect(roadWetness({ sky: 'storm', wet: true }, true)).toBe(1)
    expect(roadWetness({ sky: 'overcast', wet: true }, true)).toBeGreaterThan(0)
    expect(roadWetness({ sky: 'rain' }, true)).toBeGreaterThan(0)
    expect(roadWetness({ sky: 'clear', wet: false }, true)).toBe(0)
    expect(roadWetness({ sky: 'rain', wet: true }, false)).toBe(0)
    expect(roadWetness(null, true)).toBe(0)
  })
  it('lets a picked Snow fall out of season and keeps the winter snowfall without a weather', () => {
    expect(snowFalling({ sky: 'snow', precip: 'snow' }, 'summer')).toBe(true)
    expect(snowFalling({ sky: 'clear' }, 'winter')).toBe(false)
    expect(snowFalling(null, 'winter')).toBe(true)
    expect(snowFalling(null, 'summer')).toBe(false)
  })
  it('puts a picked Fog or Overcast on the oceanic hills', () => {
    expect(mistDeck('oceanic', 'fog', 600).amt).toBe(1)
    expect(mistDeck('oceanic', 'overcast', 600).amt).toBeGreaterThan(0)
  })
  it('holds the trade-wind sea of cloud over the western Canaries only', () => {
    expect(inversionDeck(-16.6, 28.27)?.topAbsM).toBe(1500)
    expect(inversionDeck(5.28, 44.17)).toBeNull()
  })
  it('stretches the haze up high only', () => {
    expect(airStretch(400)).toBe(1)
    expect(airStretch(2000)).toBeGreaterThan(1.2)
    expect(airStretch(4000)).toBe(1.6)
  })
  it('shimmers over hot deserts by day', () => {
    expect(heatShimmer('hot-desert', 50, 'summer')).toBe(1)
    expect(heatShimmer('hot-desert', 6, 'summer')).toBe(0)
    expect(heatShimmer('oceanic', 50, 'summer')).toBe(0)
  })
})
