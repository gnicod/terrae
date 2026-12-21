import { describe, expect, it } from 'vitest'
import { yellowCentreLine } from './road-markings'

describe('centre line colour by region', () => {
  it('yellow in the Americas, white elsewhere', () => {
    for (const r of ['na-east', 'na-plains', 'na-west', 'mexico-central-america', 'andes', 'brazil-east', 'pampas-patagonia'] as const) expect(yellowCentreLine(r)).toBe(true)
    for (const r of ['europe-west', 'europe-nordic', 'southern-africa', 'australia', 'japan', 'maghreb'] as const) expect(yellowCentreLine(r)).toBe(false)
    expect(yellowCentreLine(null)).toBe(false)
  })
})
