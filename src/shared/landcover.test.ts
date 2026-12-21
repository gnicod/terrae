import { describe, expect, it } from 'vitest'
import { decodeLandcover, groundOfWorldCover, landcoverClassAt } from './landcover'

function rle(cells: number[]): string {
  const out: number[] = []
  let i = 0
  while (i < cells.length) {
    let e = i + 1
    while (e < cells.length && cells[e] === cells[i]) e++
    out.push(cells[i])
    let n = e - i
    while (n >= 128) {
      out.push((n & 127) | 128)
      n >>>= 7
    }
    out.push(n)
    i = e
  }
  return btoa(String.fromCharCode(...out))
}

// 4 × 3 cells of 0.01°: west half tree, east half cropland, the top row outside the corridor
const cells = [255, 255, 255, 255, 10, 10, 40, 40, 10, 10, 40, 200]
const answer = { v: 1, credit: 'ESA WorldCover 2021 v200 (CC BY 4.0)', res: 40, corridorM: 2000, west: 6.0, north: 46.0, dLng: 0.01, dLat: 0.01, w: 4, h: 3, rle: rle(cells) }

describe('landcover grid', () => {
  it('decodes the backend answer and reads classes by lng/lat', () => {
    const g = decodeLandcover(answer)!
    expect(g.w * g.h).toBe(12)
    expect(landcoverClassAt(g, 6.005, 45.985)).toBe(10)
    expect(landcoverClassAt(g, 6.035, 45.985)).toBe(40)
    // Outside the corridor, an unknown value, outside the grid
    expect(landcoverClassAt(g, 6.005, 45.995)).toBe(0)
    expect(landcoverClassAt(g, 6.035, 45.975)).toBe(0)
    expect(landcoverClassAt(g, 7, 45.985)).toBe(0)
  })

  it('refuses malformed answers', () => {
    expect(decodeLandcover(null)).toBeNull()
    expect(decodeLandcover({ ...answer, v: 2 })).toBeNull()
    expect(decodeLandcover({ ...answer, w: -1 })).toBeNull()
    expect(decodeLandcover({ ...answer, rle: '%%%' })).toBeNull()
  })

  it('maps classes to ground (bare is sand in a desert)', () => {
    expect(groundOfWorldCover(10)).toBe('wood')
    expect(groundOfWorldCover(20)).toBe('scrub')
    expect(groundOfWorldCover(40)).toBe('farmland')
    expect(groundOfWorldCover(60)).toBe('bare')
    expect(groundOfWorldCover(60, true)).toBe('sand')
    expect(groundOfWorldCover(95)).toBe('wetland')
    expect(groundOfWorldCover(0)).toBeNull()
  })
})
