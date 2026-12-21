import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { tileToLngLat } from '../shared/tiles'
import { RASTER_PX } from '../shared-scene/mvt-decode'
import { rasterCodeAt } from './cell-water'

describe('rasterCodeAt across the tile edge (J13)', () => {
  const cell = { z: 14 as const, x: 8470, y: 5835 }
  const [lng0, lat0] = tileToLngLat(cell, 0.5, 0.5, 1)
  const proj = localProjection(lng0, lat0)
  const own = new Uint8Array(RASTER_PX * RASTER_PX).fill(3)
  const east = new Uint8Array(RASTER_PX * RASTER_PX).fill(7)
  const south = new Uint8Array(RASTER_PX * RASTER_PX).fill(9)
  const at = (u: number, v: number) => proj.toLocal(...tileToLngLat(cell, u, v, 1))
  const near = [
    { dx: 1, dy: 0, raster: east },
    { dx: 0, dy: 1, raster: south },
  ]
  it('reads the own tile inside it', () => {
    const [x, z] = at(0.5, 0.5)
    expect(rasterCodeAt(own, cell, proj, x, z, near)).toBe(3)
  })
  it('reads the neighbour beyond the edge, and nothing when none is held', () => {
    const [x, z] = at(1.01, 0.5)
    expect(rasterCodeAt(own, cell, proj, x, z, near)).toBe(7)
    expect(rasterCodeAt(own, cell, proj, x, z)).toBe(0)
    const [sx, sz] = at(0.5, 1.01)
    expect(rasterCodeAt(own, cell, proj, sx, sz, near)).toBe(9)
    const [wx, wz] = at(-0.01, 0.5)
    expect(rasterCodeAt(own, cell, proj, wx, wz, near)).toBe(0)
  })
})
