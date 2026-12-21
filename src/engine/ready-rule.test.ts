import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { R0_CELLS } from '../v2/cell-budget'
import { CORE_READY_RULE, RIDE_READY_TIMEOUT_MS, readyBy, readyCount, type ReadyView } from './ready-rule'
import { RouteStreamPolicy } from './route-stream-policy'

const proj = localProjection(7.26, 43.7)
const coreView = (core: number): ReadyView => ({ coreLive: () => core, ringOfKey: () => null, horizon: () => false, planned: () => false })

describe('the ride rule is the J13 rule', () => {
  it('matches core >= R0_CELLS || (core > 0 && elapsed > 30 s) over a truth table', () => {
    const c = readyCount()
    for (let core = 0; core <= 12; core++) {
      for (const e of [0, 1, 12000, 29999, 30000, 30000.5, 30001, 90000]) {
        const old = core >= R0_CELLS || (core > 0 && e > 30000)
        const by = readyBy(CORE_READY_RULE.count(coreView(core), c), CORE_READY_RULE.timeoutMs, () => e)
        expect(by !== null).toBe(old)
        if (by) expect(by).toBe(core >= R0_CELLS ? 'band' : 'timeout')
      }
    }
  })

  it('reads the clock only when the old expression did (one to eight cells)', () => {
    const c = readyCount()
    for (let core = 0; core <= 12; core++) {
      let reads = 0
      readyBy(CORE_READY_RULE.count(coreView(core), c), CORE_READY_RULE.timeoutMs, () => { reads++; return 0 })
      expect(reads).toBe(core > 0 && core < R0_CELLS ? 1 : 0)
    }
  })

  it('the route policy hands out that rule, 30 s, and the count is the R0 count of nine', () => {
    const p = new RouteStreamPolicy({ proj, track: () => { throw new Error('unused') }, on: true, diet: true, pop: true })
    expect(p.readyRule()).toBe(CORE_READY_RULE)
    expect(p.readyRule().timeoutMs).toBe(30000)
    expect(RIDE_READY_TIMEOUT_MS).toBe(30000)
    expect(Object.isFrozen(CORE_READY_RULE)).toBe(true)
    const c = CORE_READY_RULE.count(coreView(4), readyCount())
    expect(c).toEqual({ done: 4, total: R0_CELLS, any: true })
  })
})
