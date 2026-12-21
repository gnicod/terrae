import { describe, expect, it } from 'vitest'
import { OPENFREEMAP_TILEJSON, hiresTemplate } from './endpoints'

describe('data endpoints', () => {
  it('builds the hires terrain template from the API base', () => {
    expect(hiresTemplate('https://example.test/api/v1')).toBe('https://example.test/api/v1/terrain/{z}/{x}/{y}.png')
  })

  it('keeps the OpenFreeMap planet TileJSON', () => {
    expect(OPENFREEMAP_TILEJSON).toBe('https://tiles.openfreemap.org/planet')
  })
})
