import { afterEach, describe, expect, it } from 'vitest'
import { MOTION, waterTimeScale } from './motion'

describe('water motion', () => {
  afterEach(() => { MOTION.frozen = false })
  it('runs at full speed normally and drifts slowly under reduced motion (no freeze)', () => {
    expect(waterTimeScale(false)).toBe(1)
    expect(waterTimeScale(true)).toBeGreaterThan(0)
    expect(waterTimeScale(true)).toBeLessThan(0.3)
  })
  it('holds still only for the review tool', () => {
    MOTION.frozen = true
    expect(waterTimeScale(true)).toBe(0)
    expect(waterTimeScale(false)).toBe(0)
  })
})
