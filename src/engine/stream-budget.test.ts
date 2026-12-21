import { describe, expect, it } from 'vitest'
import {
  BODY_EMA_FRAMES, BODY_START_MS, BOOST_BUDGET_MS, BUDGET_FLOOR_MS, BodyMeter, FRAME_TARGET_MS, budgetFor, fixedBodyOf, grantMs,
  streamBudgetInput, type StreamBudgetInput,
} from './stream-budget'
import { HOLD_AHEAD_M, LOAD_BUDGET_MS, STREAM_BUDGET_MS } from './stream-hold'

const input = (o: Partial<StreamBudgetInput> = {}): StreamBudgetInput => Object.assign(streamBudgetInput(), { loaded: true, rampMs: STREAM_BUDGET_MS, bodyMs: 4 }, o)

/** The pre-E5 budget (engine-stream's inline choice and division) */
const oldBudget = (b: StreamBudgetInput) => {
  const budget = b.boost ? BOOST_BUDGET_MS : b.loaded ? b.rampMs : LOAD_BUDGET_MS
  return b.boost ? budget : budget / b.cpuScale
}

describe('stream budget rule', () => {
  it('has the documented defaults', () => {
    const b = streamBudgetInput()
    expect(b.targetMs).toBe(14.5)
    expect(b.floorMs).toBe(2)
    expect(FRAME_TARGET_MS).toBe(14.5)
    expect(BUDGET_FLOOR_MS).toBe(2)
  })

  it('the boost gets 40 ms whatever else holds, and is never divided', () => {
    for (const loaded of [false, true]) for (const holding of [false, true]) {
      const b = input({ boost: true, loaded, holding, bodyMs: 14, cpuScale: 4 })
      expect(grantMs(b)).toBe(BOOST_BUDGET_MS)
      expect(budgetFor(b)).toBe(BOOST_BUDGET_MS)
    }
  })

  it('before the 3x3 stands: the load budget, body or not', () => {
    expect(grantMs(input({ loaded: false, bodyMs: 14 }))).toBe(LOAD_BUDGET_MS)
  })

  it('a hold keeps the ramp (the load budget) even on a heavy frame', () => {
    expect(grantMs(input({ holding: true, rampMs: LOAD_BUDGET_MS, bodyMs: 12 }))).toBe(LOAD_BUDGET_MS)
  })

  it('a cold cell within the hold distance keeps the ramp; one metre further the frame decides', () => {
    expect(grantMs(input({ rampMs: 24, nearestColdM: HOLD_AHEAD_M, bodyMs: 12 }))).toBe(24)
    expect(grantMs(input({ rampMs: 24, nearestColdM: 0, bodyMs: 12 }))).toBe(24)
    expect(grantMs(input({ rampMs: 24, nearestColdM: HOLD_AHEAD_M + 1, bodyMs: 12 }))).toBe(2.5)
  })

  it('a 12 ms body gives 2.5 ms, a 2 ms body gives the ramp', () => {
    expect(grantMs(input({ bodyMs: 12 }))).toBe(2.5)
    expect(grantMs(input({ bodyMs: 2 }))).toBe(STREAM_BUDGET_MS)
    expect(grantMs(input({ bodyMs: 2, rampMs: 10 }))).toBe(10)
    expect(grantMs(input({ bodyMs: 2, rampMs: 18 }))).toBe(12.5)
  })

  it('never under the 2 ms floor', () => {
    expect(grantMs(input({ bodyMs: 14 }))).toBe(2)
    expect(grantMs(input({ bodyMs: 40 }))).toBe(2)
    expect(grantMs(input({ bodyMs: 14, floorMs: 3 }))).toBe(3)
  })

  it('?w3dcpu divides the grant where the old loop divided it; the floor applies after the divide', () => {
    expect(budgetFor(input({ bodyMs: 12, cpuScale: 4 }))).toBe(BUDGET_FLOOR_MS)
    expect(budgetFor(input({ bodyMs: 14, cpuScale: 4 }))).toBe(BUDGET_FLOOR_MS)
    expect(budgetFor(input({ bodyMs: 2, rampMs: 12, cpuScale: 4 }))).toBe(3)
    expect(budgetFor(input({ bodyMs: 6, rampMs: 12, cpuScale: 4 }))).toBe(8.5 / 4)
    expect(budgetFor(input({ bodyMs: 8, rampMs: 12, cpuScale: 4 }))).toBe(BUDGET_FLOOR_MS)
    expect(budgetFor(input({ loaded: false, cpuScale: 4 }))).toBe(LOAD_BUDGET_MS / 4)
    expect(budgetFor(input({ holding: true, rampMs: LOAD_BUDGET_MS, cpuScale: 4 }))).toBe(LOAD_BUDGET_MS / 4)
    expect(budgetFor(input({ rampMs: 20, nearestColdM: 0, cpuScale: 4 }))).toBe(5)
  })

  it('at cpu 1 the budget is the grant for every input (identity of the gate cases)', () => {
    for (const boost of [false, true]) for (const loaded of [false, true]) for (const holding of [false, true])
      for (const rampMs of [STREAM_BUDGET_MS, 9.25, 12, LOAD_BUDGET_MS]) for (const bodyMs of [0, 2, 8, 12, 14, 30]) for (const nearestColdM of [0, 40, 41, Infinity]) {
        const b = input({ boost, loaded, holding, rampMs, bodyMs, nearestColdM, cpuScale: 1 })
        expect(budgetFor(b)).toBe(grantMs(b))
      }
  })

  it('fixed returns the pre-E5 budget for every input', () => {
    const ramps = [STREAM_BUDGET_MS, 9.25, 12, LOAD_BUDGET_MS]
    for (const boost of [false, true]) for (const loaded of [false, true]) for (const holding of [false, true])
      for (const rampMs of ramps) for (const bodyMs of [0, 2, 8, 12, 30]) for (const nearestColdM of [0, 40, 41, 900, Infinity]) for (const cpuScale of [1, 3, 4]) {
        const b = input({ fixed: true, boost, loaded, holding, rampMs, bodyMs, nearestColdM, cpuScale })
        expect(budgetFor(b)).toBe(oldBudget(b))
      }
  })

  it('E7a-2: a loading-screen budget (the plane) wins over the load budget, a heavy body and the cpu divide; boost still first', () => {
    for (const holding of [false, true]) {
      const b = input({ loaded: false, loadMs: 100, holding, bodyMs: 14, cpuScale: 4 })
      expect(grantMs(b)).toBe(100)
      expect(budgetFor(b)).toBe(100)
    }
    expect(budgetFor(input({ boost: true, loaded: false, loadMs: 100 }))).toBe(BOOST_BUDGET_MS)
    expect(streamBudgetInput().loadMs).toBe(0)
  })

  it('with nothing cold and a light body the new path is the old one', () => {
    for (const rampMs of [STREAM_BUDGET_MS, 8.5]) expect(budgetFor(input({ rampMs, bodyMs: 6 }))).toBe(oldBudget(input({ rampMs })))
  })
})

describe('body meter', () => {
  it('starts at half a frame and follows a steady body', () => {
    const m = new BodyMeter()
    expect(m.ms).toBe(BODY_START_MS)
    for (let i = 0; i < 60; i++) m.note(5)
    expect(m.ms).toBeCloseTo(5, 3)
    expect(m.last).toBe(5)
  })

  it('a one-frame spike decays in about eight frames', () => {
    const m = new BodyMeter()
    for (let i = 0; i < 200; i++) m.note(6)
    m.note(40)
    const peak = m.ms - 6
    expect(peak).toBeGreaterThan(5)
    for (let i = 0; i < BODY_EMA_FRAMES; i++) m.note(6)
    expect(m.ms - 6).toBeLessThan(peak * 0.15)
  })

  it('a step to a heavier body is 85 % there after eight frames', () => {
    const m = new BodyMeter()
    for (let i = 0; i < 200; i++) m.note(4)
    for (let i = 0; i < BODY_EMA_FRAMES; i++) m.note(12)
    expect(m.ms).toBeGreaterThan(4 + 8 * 0.85)
  })

  it('clamps a background-tab frame and a negative one', () => {
    const m = new BodyMeter()
    m.note(5000)
    expect(m.last).toBe(100)
    m.note(-3)
    expect(m.last).toBe(0)
  })

  it('the harness constant: fixed, never moved by a note', () => {
    const m = new BodyMeter(fixedBodyOf('8'))
    expect(m.fixedMs).toBe(8)
    for (const b of [1, 30, 12]) m.note(b)
    expect(m.ms).toBe(8)
    expect(m.last).toBe(8)
    expect(grantMs(input({ bodyMs: m.ms }))).toBe(STREAM_BUDGET_MS)
    expect(grantMs(input({ bodyMs: m.ms, rampMs: 20 }))).toBe(6.5)
    expect(new BodyMeter(fixedBodyOf('12')).ms).toBe(12)
  })

  it('reads ?w3dbody: a number or nothing', () => {
    expect(fixedBodyOf(null)).toBe(null)
    expect(fixedBodyOf(undefined)).toBe(null)
    expect(fixedBodyOf('')).toBe(null)
    expect(fixedBodyOf('fast')).toBe(null)
    expect(fixedBodyOf('-1')).toBe(null)
    expect(fixedBodyOf('4')).toBe(4)
    expect(fixedBodyOf('0')).toBe(0)
  })
})
