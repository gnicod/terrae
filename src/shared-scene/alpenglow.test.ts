import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { ALPENGLOW, alpenglowStrength, setAlpenglow } from './alpenglow'

describe('alpenglow', () => {
  it('glows at dusk and dawn, not at golden hour, midday or night', () => {
    expect(alpenglowStrength(4)).toBeCloseTo(1)
    expect(alpenglowStrength(6)).toBeGreaterThan(0.7)
    expect(alpenglowStrength(-2)).toBeGreaterThan(0.8)
    expect(alpenglowStrength(17)).toBe(0)
    expect(alpenglowStrength(42)).toBe(0)
    expect(alpenglowStrength(-8)).toBe(0)
  })
  it('goes out under overcast', () => {
    expect(alpenglowStrength(4, 0)).toBe(0)
  })
  it('starts at 1,000 m, never below 250 m over the lowest road', () => {
    setAlpenglow(4, new THREE.Color('#ff9450'), new THREE.Vector3(1, 0.07, 0), 300, 0)
    expect(ALPENGLOW.agY.value.x).toBe(700)
    setAlpenglow(4, new THREE.Color('#ff9450'), new THREE.Vector3(1, 0.07, 0), 1500, 0)
    expect(ALPENGLOW.agY.value.x).toBe(250)
    expect(ALPENGLOW.agK.value).toBeGreaterThan(0)
  })
  it('stays coral, never magenta (green above blue)', () => {
    setAlpenglow(4, new THREE.Color('#ff9450'), new THREE.Vector3(1, 0.07, 0), 300, 0)
    const c = ALPENGLOW.agCol.value
    expect(c.g).toBeGreaterThan(c.b)
  })
})
