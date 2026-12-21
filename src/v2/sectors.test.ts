import { describe, expect, it } from 'vitest'
import { bucketSectors, bucketTriangles, NO_SPLIT } from './sectors'

describe('sectors', () => {
  it('buckets items by the grid square their position falls in', () => {
    const pts = [{ x: 5, z: 5 }, { x: 95, z: 99 }, { x: 105, z: 5 }, { x: -5, z: -5 }]
    const b = bucketSectors(pts, (p) => p.x, (p) => p.z, 100)
    expect(b.map((s) => s.length).sort()).toEqual([1, 1, 2])
  })

  it('buckets non-indexed triangles by centroid, and indexed ones through the index', () => {
    // two triangles, one at x ~ 10, one at x ~ 210
    const pos = [0, 0, 0, 20, 0, 0, 10, 0, 20, 200, 0, 0, 220, 0, 0, 210, 0, 20]
    expect(bucketTriangles(pos, null, 100)).toEqual([[0], [1]])
    expect(bucketTriangles(pos, [3, 4, 5, 0, 1, 2], 100)).toEqual([[0], [1]])
    expect(bucketTriangles(pos, null, 1000)).toEqual([[0, 1]])
  })
})

describe('NO_SPLIT', () => {
  it('keeps everything in one sector whatever the signs of the coordinates', () => {
    const pts = [{ x: -5, z: 5 }, { x: 95, z: -99 }]
    expect(bucketSectors(pts, (p) => p.x, (p) => p.z, NO_SPLIT)).toHaveLength(1)
  })
})
