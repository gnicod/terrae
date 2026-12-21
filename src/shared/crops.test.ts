import { describe, expect, it } from 'vitest'
import { cropAt, cropStage, decodeCrops, majorityCrop } from './crops'

function rle(cells: number[]): string {
  const out: number[] = []
  let i = 0
  while (i < cells.length) {
    let e = i + 1
    while (e < cells.length && cells[e] === cells[i]) e++
    out.push(cells[i], e - i)
    i = e
  }
  return btoa(String.fromCharCode(...out))
}

// 4 × 2 cells of 0.001°: wheat (1), maize (2), outside (255)
const answer = { v: 1, credit: 'EUCROPMAP', classes: ['', 'common-wheat', 'maize'], res: 20, corridorM: 1000, west: 1.49, north: 48.46, dLng: 0.001, dLat: 0.001, w: 4, h: 2, rle: rle([1, 1, 2, 255, 1, 2, 2, 2]) }

describe('crops', () => {
  it('decodes the grid and reads a crop by lng/lat', () => {
    const g = decodeCrops(answer)!
    expect(cropAt(g, 1.4905, 48.4595)).toBe('common-wheat')
    expect(cropAt(g, 1.4925, 48.4595)).toBe('maize')
    expect(cropAt(g, 1.4935, 48.4595)).toBe('')
    expect(decodeCrops({ ...answer, v: 3 })).toBeNull()
  })

  it("takes a field's majority crop", () => {
    const g = decodeCrops(answer)!
    const ring: Array<[number, number]> = [[1.4911, 48.4581], [1.4939, 48.4581], [1.4939, 48.4599], [1.4911, 48.4599]]
    expect(majorityCrop(g, ring)).toBe('maize')
  })

  it('knows the crop calendar, earlier in the south', () => {
    expect(cropStage('rapeseed', 3)).toBe('flowering')
    expect(cropStage('common-wheat', 6)).toBe('ripe')
    expect(cropStage('common-wheat', 7)).toBe('stubble')
    expect(cropStage('sunflower', 6)).toBe('flowering')
    expect(cropStage('common-wheat', 5, 37)).toBe('ripe')
    expect(cropStage('grassland', 5)).toBeNull()
  })
})
