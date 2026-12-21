import { describe, expect, it } from 'vitest'
import { bestOfThree, maxOf, p95Of } from './best-of-three'

describe('best of three', () => {
  it('takes the quietest of three consecutive runs, so one loaded stretch does not fail a gate', () => {
    // run 1 and 3 hold an outlier, run 2 is quiet
    const v = [3, 3, 40, 2, 2, 2, 3, 50, 3]
    expect(bestOfThree(v, maxOf)).toBe(2)
    expect(maxOf(v)).toBe(50)
  })
  it('degrades: empty is 0, fewer than three samples is one run each', () => {
    expect(bestOfThree([], maxOf)).toBe(0)
    expect(bestOfThree([7, 5], maxOf)).toBe(5)
    expect(bestOfThree([9], p95Of)).toBe(9)
  })
  it('a steadily slow measurement stays slow: every run is over the gate', () => {
    expect(bestOfThree([30, 31, 32, 33, 34, 35], maxOf)).toBe(31)
  })
  it('p95 of a run is the nearest rank', () => {
    const run = Array.from({ length: 20 }, (_, i) => i + 1)
    expect(p95Of(run)).toBe(20)
    expect(p95Of([])).toBe(0)
  })
})
