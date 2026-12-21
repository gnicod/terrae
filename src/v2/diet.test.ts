import { describe, expect, it } from 'vitest'
import { dietOffIn, popOffIn } from './diet'

describe('S2 diet switch', () => {
  it('?w3ddiet=off counts only in a dev build or with w3ddev', () => {
    expect(dietOffIn('?w3ddiet=off', false)).toBe(false)
    expect(dietOffIn('?w3ddiet=off', true)).toBe(true)
    expect(dietOffIn('?w3ddiet=off&w3ddev=1', false)).toBe(true)
    expect(dietOffIn('', true)).toBe(false)
  })
})

describe('S2b pop switch', () => {
  it('?w3dpop=off counts only in a dev build or with w3ddev', () => {
    expect(popOffIn('?w3dpop=off', false)).toBe(false)
    expect(popOffIn('?w3dpop=off', true)).toBe(true)
    expect(popOffIn('?w3dpop=off&w3ddev=1', false)).toBe(true)
    expect(popOffIn('?w3ddiet=off', true)).toBe(false)
    expect(popOffIn('', true)).toBe(false)
  })
})
