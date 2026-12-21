import { describe, expect, it } from 'vitest'
import { TICK_WINDOW, WindowSummary } from './cell-stream'

/** The old summary(), the oracle */
function oldSummary(v: number[]): { p50: number; p95: number; max: number } {
  const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0)
  const s = [...v].sort((a, b) => a - b)
  return { p50: +pct(s, 0.5).toFixed(2), p95: +pct(s, 0.95).toFixed(2), max: +(s[s.length - 1] ?? 0).toFixed(2) }
}

describe('cell stream window summary', () => {
  it('matches the old summary on a sliding window, in one reused object', () => {
    const ws = new WindowSummary()
    const win: number[] = []
    let seed = 7
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    const first = ws.of(win, 0)
    expect(first).toEqual(oldSummary(win))
    for (let i = 1; i < 400; i++) {
      win.push(i % 17 === 0 ? 3 : +(rnd() * 12).toFixed(i % 3))
      if (win.length > TICK_WINDOW) win.shift()
      const got = ws.of(win, i)
      expect(got).toBe(first)
      expect({ ...got }).toEqual(oldSummary(win))
    }
  })

  it('works the window out again only when it took a sample', () => {
    const ws = new WindowSummary()
    const win = [1, 2, 3]
    expect(ws.of(win, 1).max).toBe(3)
    win.push(9)
    expect(ws.of(win, 1).max).toBe(3)
    expect(ws.of(win, 2).max).toBe(9)
  })
})
