import { describe, expect, it } from 'vitest'
import { cropColours, EU_CROPS } from './crop-palette'
import { cropStage } from './crops'

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))

describe('field palette by crop and month', () => {
  it('knows every crop it slots', () => {
    for (const c of EU_CROPS) for (let m = 0; m < 12; m++) expect(cropStage(c, m, 47)).not.toBeNull()
  })
  it('rapeseed blazes yellow in April, wheat goes gold in July, maize stays green in August', () => {
    const rape = rgb(cropColours('rapeseed', cropStage('rapeseed', 3, 47)!)[0])
    expect(rape[0]).toBeGreaterThan(220)
    expect(rape[2]).toBeLessThan(80)
    const wheat = rgb(cropColours('common-wheat', cropStage('common-wheat', 6, 47)!)[0])
    expect(wheat[0]).toBeGreaterThan(wheat[1])
    const maize = rgb(cropColours('maize', cropStage('maize', 7, 47)!)[0])
    expect(maize[1]).toBeGreaterThan(maize[0])
  })
  it('ploughs brown in autumn', () => {
    const p = rgb(cropColours('common-wheat', cropStage('common-wheat', 8, 47)!)[0])
    expect(p[0]).toBeGreaterThan(p[2])
    expect(p[1]).toBeLessThan(140)
  })
})
