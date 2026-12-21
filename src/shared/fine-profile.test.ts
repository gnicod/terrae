import { describe, expect, it } from 'vitest'
import { climbFigures, fineProfile, keepProfileBefore, profileFlags, reprofileTrack, FINE_BLEND_M } from './fine-profile'
import type { Track } from './route-track'

const S = (n: number) => Array.from({ length: n }, (_, k) => k * 4)
const track = (y: number[]): Track => {
  const n = y.length
  const s = Float64Array.from(S(n))
  return { n, s, x: Float64Array.from(s), z: new Float64Array(n), y: Float64Array.from(y), baseAlt: 500, total: s[n - 1], truncated: false, routeTotal: s[n - 1] }
}

describe('fineProfile', () => {
  const n = 400
  const s = S(n)
  const climb = s.map((v) => v * 0.05)

  it('moves the planner profile onto the fine ground (a 10 m offset at Tibidabo km 4.36)', () => {
    const base = climb.map((v) => v - 10)
    // The fine ground with a few metres of jitter every other sample (a steep hillside's pixels)
    const fine = climb.map((v, k) => v + (k % 2 ? 1.5 : -1.5))
    const out = fineProfile(s, fine, base)!
    for (let k = 60; k < n - 60; k++) expect(Math.abs(out[k] - climb[k])).toBeLessThan(0.3)
    // The jitter does not reach the grade: 25 m grades within half a point of the real 5 %
    const g = climbFigures(s.slice(60, n - 60), out.slice(60, n - 60)).maxGrade
    expect(g).toBeLessThan(0.056)
  })

  it('keeps a real dip the planner smoothed away (waves of a few hundred metres are real data)', () => {
    // An 8 m dip over 400 m (up to 6 % down and up) in a flat road
    const dip = s.map((v) => (Math.abs(v - 800) < 200 ? -4 * (1 + Math.cos((Math.PI * (v - 800)) / 200)) : 0))
    const out = fineProfile(s, dip, s.map(() => 0))!
    expect(out[200]).toBeLessThan(-6.5)
    expect(climbFigures(s, out).ascent).toBeGreaterThan(6.5)
  })

  it('grades a bridge the terrain model left out straight (no dive into the valley)', () => {
    // A 15 m deep, 40 m wide gap with 75 % walls in a 5 % climb
    const fine = climb.map((v, k) => {
      const d = Math.abs(s[k] - 800)
      return d < 20 ? v - 15 : d < 40 ? v - 15 * (40 - d) / 20 : v
    })
    const out = fineProfile(s, fine, climb)!
    for (let k = 180; k < 220; k++) expect(Math.abs(out[k] - climb[k])).toBeLessThan(1)
    // Alone (no planner), the same
    const solo = fineProfile(s, fine)!
    expect(Math.abs(solo[200] - climb[200])).toBeLessThan(1)
  })

  it('fills short holes, gives up on long ones', () => {
    const e: Array<number | null> = climb.map((v) => v)
    for (let k = 100; k < 110; k++) e[k] = null
    expect(fineProfile(s, e, climb)).not.toBeNull()
    for (let k = 100; k < 140; k++) e[k] = null
    expect(fineProfile(s, e, climb)).toBeNull()
  })
})

describe('reprofileTrack', () => {
  it('sets each sample once, easing in from one already set, and keeps graded stretches', () => {
    const t = track(S(600).map((v) => v * 0.04))
    const fine = (i: number) => t.s[i] * 0.04 + 6
    // First chunk: samples 0-299
    reprofileTrack(t, (i) => i < 300, fine)
    expect(t.y[150]).toBeCloseTo(t.s[150] * 0.04 + 6, 1)
    const set = Float64Array.from(t.y)
    // A later chunk overlapping it changes none of its samples
    reprofileTrack(t, (i) => i >= 250, (i) => fine(i) + 4, (i) => i >= 500 && i < 520)
    for (let i = 0; i < 300; i++) expect(t.y[i]).toBe(set[i])
    // ...and eases from its last one: no step, the new level reached past the blend
    expect(Math.abs(t.y[300] - t.y[299])).toBeLessThan(0.3)
    const past = 300 + Math.ceil(FINE_BLEND_M / 4) + 5
    expect(t.y[past]).toBeCloseTo(t.s[past] * 0.04 + 10, 1)
    // The graded stretch kept its height
    expect(t.y[510]).toBeCloseTo(t.s[510] * 0.04, 6)
    expect(profileFlags(t)[599]).toBe(1)
  })

  it('keeps the planner profile where there is no fine ground, and the live road before a splice', () => {
    const t = track(S(100).map(() => 3))
    reprofileTrack(t, () => true, () => null)
    expect(Array.from(t.y).every((v) => v === 3)).toBe(true)
    const u = track(S(100).map(() => 3))
    keepProfileBefore(u, 200)
    reprofileTrack(u, () => true, () => 9)
    expect(u.y[10]).toBe(3)
    expect(u.y[99]).toBeCloseTo(9, 1)
  })
})
