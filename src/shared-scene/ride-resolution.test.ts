import { describe, expect, it } from 'vitest'
import { drawTimer, RideFrameWindow, RideResolution, SceneryBudget } from './ride-resolution'
import { warmupVerdict } from '../shared/detail'

describe('ride rendering budget', () => {
  it('reads only completed GPU draws and drops disjoint samples', () => {
    let ready = false
    let invalid = false
    let reads = 0
    let closed = 0
    let removed = 0
    const context = {
      QUERY_RESULT_AVAILABLE: 1,
      QUERY_RESULT: 2,
      getExtension: () => ({ TIME_ELAPSED_EXT: 3, GPU_DISJOINT_EXT: 4 }),
      createQuery: () => ({}),
      isContextLost: () => false,
      getQuery: () => null,
      getParameter: () => invalid,
      getQueryParameter: (_query: unknown, key: number) => {
        if (key === 1) return ready
        reads++
        return 12_500_000
      },
      beginQuery: () => {},
      endQuery: () => {
        closed++
      },
      deleteQuery: () => {
        removed++
      },
    } as unknown as WebGL2RenderingContext
    const timer = drawTimer(context)!
    timer.begin()
    timer.end()
    expect(timer.begin()).toBeUndefined()
    expect(reads).toBe(0)
    ready = true
    expect(timer.begin()).toBe(12.5)
    invalid = true
    for (let i = 0; i < 13; i++) {
      expect(timer.begin()).toBeUndefined()
      timer.end()
    }
    expect(closed).toBe(2)
    expect(reads).toBe(2)
    timer.dispose()
    expect(removed).toBe(1)
  })

  it('eases distant detail on expensive draws, then waits for sustained headroom', () => {
    const b = new SceneryBudget()
    for (let i = 0; i < 120; i++) expect(b.step(1000 / 30)).toBe(0)
    expect(b.step(3000)).toBe(0)
    for (let i = 0; i < 200; i++) b.step(17, i % 12 === 0 ? 31 : undefined)
    expect(b.step(20)).toBeGreaterThan(0.9)
    for (let i = 0; i < 99; i++) b.step(18)
    expect(b.step(20)).toBeGreaterThan(0.9)
    for (let i = 0; i < 970; i++) b.step(18)
    expect(b.step(18)).toBeLessThan(0.01)
    for (let i = 0; i < 100; i++) b.step(42)
    expect(b.step(42)).toBeGreaterThan(0.9)
  })

  it('protects the slowest five percent of draws even with a good average', () => {
    const budget = new SceneryBudget()
    for (let i = 0; i < 130; i++) budget.step(i % 12 === 0 ? 39 : 20)
    expect(budget.underPressure).toBe(true)
    const isolated = new SceneryBudget()
    for (let i = 0; i < 200; i++) isolated.step(i % 70 === 0 ? 90 : 19)
    expect(isolated.underPressure).toBe(false)
  })

  it('limits integrated Intel fill rate, respects fixed quality and ignores stalls', () => {
    const r = new RideResolution('Mesa Intel(R) HD Graphics 620')
    const ratio = () => r.ratio(1920, 1080, 1.5, true)
    expect(ratio() ** 2 * 1920 * 1080).toBeCloseTo(1_440_000)
    expect(r.step(5000)).toBe(false)
    expect(new RideResolution('Intel Arc A750').ratio(1920, 1080, 1.5, true)).toBe(1.5)
    expect(r.ratio(1920, 1080, 1.5, false)).toBe(1.5)
    expect(warmupVerdict([39, 43, 40], 'medium', 30)).toBe('medium')
  })

  it('reserves one step for sustained open-world lighting pressure and keeps fixed pixels', () => {
    const ride = new RideResolution('Intel HD Graphics 620')
    for (let i = 0; i < 400; i++) ride.step(1000 / 30, true)
    expect(ride.ratio(1280, 720, 1, true)).toBeCloseTo(.88)
    expect(ride.ratio(1280, 720, 1, false)).toBe(1)
    for (let i = 0; i < 700; i++) ride.step(17, true)
    expect(ride.ratio(1280, 720, 1, true)).toBe(1)
  })

  it('reserves time for uneven open world draws without degrading live roads or reacting to one spike', () => {
    const ride = new RideResolution('Intel HD Graphics 620')
    const live = new RideResolution('Intel HD Graphics 620')
    const spike = new RideResolution('Intel HD Graphics 620')
    for (let i=0;i<330;i++) {
      const ms = i%7 ? 23 : 43
      ride.step(ms,true)
      live.step(ms)
      spike.step(i%44 ? 24 : 70,true)
    }
    expect(ride.ratio(1280,720,1,true)).toBeCloseTo(.76)
    expect(live.ratio(1280,720,1,true)).toBe(1)
    expect(spike.ratio(1280,720,1,true)).toBe(1)
  })

  it('keeps tier shadows on Intel without reducing high quality or mobile budgets', () => {
    const hd = new RideResolution('Intel HD Graphics 620')
    expect(hd.shadowSize(1024, true)).toBe(1024)
    expect(hd.shadowSize(4096, true)).toBe(4096)
    expect(hd.shadowSize(512, false)).toBe(512)
    expect(new RideResolution('Intel Arc').shadowSize(1024, true)).toBe(2048)
  })

  it('keeps 720p through isolated upload spikes but responds to sustained pressure', () => {
    const r = new RideResolution('Intel HD Graphics 620')
    for (let i = 0; i < 180; i++) r.step(i % 30 ? 29 : 235)
    expect(r.ratio(1280, 720, 1, true)).toBe(1)
    for (let i = 0; i < 140; i++) r.step(48)
    expect(r.ratio(1280, 720, 1, true)).toBeLessThan(1)
  })

  it('counts slow frames in full and excludes the hidden tab interval', () => {
    const w = new RideFrameWindow()
    for (let i = 0; i < 10; i++) expect(w.draw(i * 60)).toBeUndefined()
    expect(w.draw(680)).toEqual({ fps: 15, p95Ms: 140 })
    w.reset()
    for (let i = 0; i < 30; i++) expect(w.draw(20000 + i * 20)).toBeUndefined()
    expect(w.draw(20600)).toEqual({ fps: 50, p95Ms: 20 })
  })

  it('steps down under sustained load, recovers more slowly and never exceeds the cap', () => {
    const r = new RideResolution('')
    const sample = (ms: number, count: number) => {
      for (let i = 0; i < count; i++) r.step(ms)
      return r.ratio(1280, 720, 1, true)
    }
    expect(sample(50, 30)).toBe(1)
    expect(sample(50, 30)).toBeCloseTo(0.88)
    expect(sample(50, 300)).toBeCloseTo(0.64)
    expect(sample(20, 300)).toBeCloseTo(0.64)
    expect(sample(20, 1200)).toBe(1)
  })
})
