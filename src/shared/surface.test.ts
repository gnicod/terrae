import { describe, expect, it } from 'vitest'
import { SURFACES, SURFACE_ID, hasDashes, parseSurfaceOverride, surfaceFromTag, surfaceIdAt } from './surface'

describe('road surfaces', () => {
  it('maps OSM and BRouter surface tags', () => {
    expect(surfaceFromTag('asphalt')).toBe('asphalt')
    expect(surfaceFromTag('sett')).toBe('cobbles')
    expect(surfaceFromTag('cobblestone')).toBe('cobbles')
    expect(surfaceFromTag('paving_stones')).toBe('paving')
    expect(surfaceFromTag('compacted')).toBe('gravel')
    expect(surfaceFromTag('fine_gravel')).toBe('gravel')
    expect(surfaceFromTag('dirt')).toBe('path')
    expect(surfaceFromTag('concrete:plates')).toBe('concrete')
    expect(surfaceFromTag('wood')).toBeNull()
    expect(surfaceFromTag(undefined)).toBeNull()
  })
  it('reads the review override', () => {
    expect(parseSurfaceOverride('?ff=world3d&w3dsurface=cobbles')).toBe('cobbles')
    expect(parseSurfaceOverride('?w3dsurface=test')).toBe('test')
    expect(parseSurfaceOverride('?w3dsurface=lava')).toBeNull()
    expect(parseSurfaceOverride('')).toBeNull()
  })
  it('gives one surface per 400 m in test mode, asphalt without an override', () => {
    expect(surfaceIdAt(1234, null)).toBe(SURFACE_ID.asphalt)
    expect(surfaceIdAt(10, 'gravel')).toBe(SURFACE_ID.gravel)
    SURFACES.forEach((s, k) => expect(surfaceIdAt(k * 400 + 200, 'test')).toBe(SURFACE_ID[s]))
    expect(surfaceIdAt(SURFACES.length * 400 + 10, 'test')).toBe(SURFACE_ID.asphalt)
  })
  it('keeps centre dashes on sealed roads only', () => {
    expect(hasDashes(SURFACE_ID.asphalt)).toBe(true)
    expect(hasDashes(SURFACE_ID.concrete)).toBe(true)
    expect(hasDashes(SURFACE_ID.cobbles)).toBe(false)
    expect(hasDashes(SURFACE_ID.gravel)).toBe(false)
  })
})
