import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { cellOf, type CellId } from '../v2/cells'
import type { RingedCell } from '../v2/cell-plan'
import { createEngineStream, PREFETCH_MAX, type StreamCells } from './engine-stream'
import { BOOST_BUDGET_MS, BUDGET_FLOOR_MS } from './stream-budget'
import type { EngineFrame, RideControl } from './engine'
import type { AheadWalk, StreamPolicy } from './stream-policy'
import { CORE_READY_RULE, type ReadyRule } from './ready-rule'
import { LOAD_BUDGET_MS, STREAM_BUDGET_MS } from './stream-hold'
import type { Pose } from './vehicle'

const proj = localProjection(6.13, 45.9)
const c0 = cellOf(0, 0, proj)
const cell = (dx: number, dy = 0): CellId => ({ z: 14, x: c0.x + dx, y: c0.y + dy })

function setup(o: { backgroundMs?: number; firstCellMs?: number; previewMs?: number; lookahead?: boolean; bodyMs?: number | null; fixed?: boolean; cpuScale?: number; rule?: ReadyRule; horizon?: () => boolean } = {}) {
  let core = 0
  let wanted: RingedCell[] = []
  const budgets: number[] = []
  const prefetched: RingedCell[][] = []
  let restarts = 0
  const walk: AheadWalk = { entries: [], keys: [], aheadM: 0, fromS: 0 }
  const policy = {
    walk,
    look: () => {},
    focus: () => { throw new Error('unused') },
    restart: () => { restarts++ },
    rings: () => { throw new Error('unused') },
    caps: () => { throw new Error('unused') },
    readyRule: () => o.rule ?? CORE_READY_RULE,
  } as unknown as StreamPolicy & { readonly walk: AheadWalk }
  const st = { liveCore: 0, building: 0 }
  const cells: StreamCells<typeof st> = {
    tick: (b) => {
      budgets.push(b)
      return 1
    },
    coreLive: () => core,
    buildingNow: () => null,
    queued: () => wanted,
    ringOfKey: () => null,
    rebuild: () => {},
    stats: () => {
      st.liveCore = core
      return st
    },
  }
  const control: RideControl = { paused: false, finished: false, boost: false, k: 1, countdown: false }
  const pose: Pose = { pos: { x: 0, y: 0, z: 0 }, heading: 0, speed: 0, fwd: { x: 1, z: 0 }, pitch: 0, grade: 0, s: 0 }
  const s = createEngineStream({
    firstCellMs: o.firstCellMs, previewMs: o.previewMs, backgroundMs: o.backgroundMs, proj, policy, cells, liveStore: null, lookahead: o.lookahead ?? true, cpuScale: o.cpuScale ?? 1, fixedBodyMs: o.bodyMs ?? null, streamFixed: o.fixed ?? false, control, pose, rider: { x: 0, z: 0 },
    roadsOk: () => true, prefetch: (next) => prefetched.push([...next]), horizon: o.horizon,
  })
  const f = { liveCore: 0, building: 0 } as EngineFrame
  const tick = (t: number) => s.tick(t, s.idle(t), f)
  return {
    s, f, tick, control, budgets, prefetched, restarts: () => restarts,
    setCore: (n: number) => { core = n },
    setWanted: (w: RingedCell[]) => { wanted = w },
  }
}

describe('engine stream', () => {
  it('limits only surplus CPU work with a complete core and a clear road ahead', () => {
    const r = setup({ backgroundMs: 3, bodyMs: 4 })
    r.setCore(9)
    r.tick(0)
    r.s.markReady()
    const frame = (nearestCold: number) => {
      r.s.tick(16, { ...r.s.idle(16), nearestCold, rampMs: 6 }, r.f)
      return r.budgets.at(-1)
    }
    expect(frame(Infinity)).toBe(3)
    expect(frame(610)).toBe(6)
    r.setCore(8)
    expect(frame(Infinity)).toBe(6)
    r.setCore(9)
    r.control.boost = true
    expect(frame(Infinity)).toBe(BOOST_BUDGET_MS)
  })

  it('GL1: holdLoadMs keeps the load budget once loaded, and is 0 (the ride) by default', () => {
    const r = setup()
    r.setCore(9)
    r.tick(0)
    r.tick(16)
    expect(r.s.loaded).toBe(true)
    expect(r.s.holdLoadMs).toBe(0)
    expect(r.budgets.at(-1)).not.toBe(100)
    r.s.holdLoadMs = 100
    r.tick(32)
    expect(r.budgets.at(-1)).toBe(100)
    r.s.holdLoadMs = 0
    r.tick(48)
    expect(r.budgets.at(-1)).not.toBe(100)
  })

  it('the loaded flip calls policy.restart() once', () => {
    const r = setup()
    r.tick(0)
    expect(r.s.loaded).toBe(false)
    expect(r.restarts()).toBe(0)
    r.setCore(9)
    r.tick(16)
    expect(r.s.loaded).toBe(true)
    expect(r.restarts()).toBe(1)
    r.tick(32)
    r.tick(48)
    expect(r.restarts()).toBe(1)
    // the game's ready: once more, then never
    r.s.markReady()
    expect(r.s.ready).toBe(true)
    expect(r.restarts()).toBe(2)
  })

  it('E7a: the loaded flip and the count follow the policy rule; a band rule takes its own load budget and lets the far build run', () => {
    let done = 0
    let hz = false
    const band: ReadyRule = { timeoutMs: 12000, horizon: true, loadMs: 100, count: (v, out) => { out.done = done + (v.horizon() ? 1 : 0); out.total = 3; out.any = done > 0; return out } }
    const r = setup({ rule: band, horizon: () => hz })
    r.setCore(9)
    r.tick(0)
    // nine core cells are not this rule's business
    expect(r.s.loaded).toBe(false)
    expect(r.s.readyCount).toEqual({ done: 0, total: 3, any: false })
    expect(r.budgets[0]).toBe(100)
    expect(r.s.farFirst).toBe(true)
    hz = true
    done = 1
    r.tick(16)
    expect(r.s.farFirst).toBe(false)
    expect(r.s.loaded).toBe(false)
    done = 2
    r.tick(32)
    expect(r.s.loaded).toBe(true)
    expect(r.s.readyCount).toEqual({ done: 3, total: 3, any: true })
    r.tick(48)
    expect(r.budgets[3]).toBe(STREAM_BUDGET_MS)
    // the ride's rule: never far-first, never boosted, the R0 count
    const ride = setup({ horizon: () => { throw new Error('the ride rule reads no horizon') } })
    ride.setCore(4)
    ride.tick(0)
    expect(ride.s.farFirst).toBe(false)
    expect(ride.budgets[0]).toBe(LOAD_BUDGET_MS)
    expect(ride.s.readyRule).toBe(CORE_READY_RULE)
    expect(ride.s.readyCount).toEqual({ done: 4, total: 9, any: true })
  })

  it('paces neighbours only after first ground and preserves fixed, boost and dedicated loading rules', () => {
    const r = setup({ previewMs: 9 })
    r.tick(0)
    r.setCore(1)
    r.tick(16)
    r.control.boost = true
    r.tick(32)
    r.control.boost = false
    r.s.markReady()
    r.tick(48)
    expect(r.budgets).toEqual([LOAD_BUDGET_MS, 9, BOOST_BUDGET_MS, STREAM_BUDGET_MS])
    const fixed = setup({ previewMs: 9, fixed: true })
    fixed.setCore(2)
    fixed.tick(0)
    expect(fixed.budgets[0]).toBe(LOAD_BUDGET_MS)
    const plane = setup({ previewMs: 9, rule: { ...CORE_READY_RULE, loadMs: 100 } })
    plane.setCore(1)
    plane.tick(0)
    expect(plane.budgets[0]).toBe(100)
  })

  it('paces first ground separately and gives priority to the road on boost', () => {
    const caps = { firstCellMs: 12, previewMs: 6 }
    const r = setup(caps)
    r.tick(0)
    r.control.boost = true
    r.tick(16)
    r.control.boost = false
    r.setCore(1)
    r.tick(32)
    expect(r.budgets).toEqual([12, BOOST_BUDGET_MS, 6])
    for (const opts of [{ fixed: true }, { cpuScale: 2 }]) {
      const fixture = setup({ ...caps, ...opts })
      fixture.tick(0)
      expect(fixture.budgets).toEqual([LOAD_BUDGET_MS / (opts.cpuScale ?? 1)])
    }
  })

  it('uses the riding budget after a ready timeout while the core keeps loading', () => {
    const r = setup()
    r.setCore(4)
    r.tick(0)
    r.s.markReady()
    r.tick(16)
    expect(r.s.loaded).toBe(false)
    expect(r.budgets).toEqual([LOAD_BUDGET_MS, STREAM_BUDGET_MS])
    expect(r.s.budgetNow).toBe(STREAM_BUDGET_MS)
    r.setCore(9)
    r.tick(32)
    expect(r.s.loaded).toBe(true)
  })

  it('takes the load budget until loaded, the hold budget after, the boost always', () => {
    const r = setup()
    r.tick(0)
    expect(r.budgets[0]).toBe(LOAD_BUDGET_MS)
    r.setCore(9)
    r.tick(16)
    r.tick(32)
    expect(r.budgets[2]).toBe(STREAM_BUDGET_MS)
    expect(r.s.budgetNow).toBe(STREAM_BUDGET_MS)
    r.control.boost = true
    r.tick(48)
    expect(r.budgets[3]).toBe(BOOST_BUDGET_MS)
  })

  it('E5: a heavy frame body shrinks the riding budget; the boost, the load and ?w3dstream=fixed do not move', () => {
    const r = setup({ bodyMs: 12, cpuScale: 4 })
    r.tick(0)
    expect(r.budgets[0]).toBe(24 / 4)
    r.setCore(9)
    r.tick(16)
    r.tick(32)
    // 14.5 - 12 = 2.5 ms granted, 2.5 / 4 handed to the stream but never under the 2 ms floor (E6: the floor is
    // applied after the divide); the dev hook reports the grant
    expect(r.budgets[2]).toBe(Math.max(BUDGET_FLOOR_MS, 2.5 / 4))
    expect(r.s.budgetNow).toBe(2.5)
    r.control.boost = true
    r.tick(48)
    expect(r.budgets[3]).toBe(BOOST_BUDGET_MS)
    const fx = setup({ bodyMs: 12, fixed: true })
    fx.setCore(9)
    fx.tick(0)
    fx.tick(16)
    expect(fx.budgets[1]).toBe(STREAM_BUDGET_MS)
  })

  it('E5: the body meter takes the engine\'s notes unless pinned', () => {
    const r = setup()
    expect(r.s.body.fixedMs).toBe(null)
    for (let i = 0; i < 40; i++) r.s.noteBody(3)
    expect(r.s.bodyLastMs).toBe(3)
    expect(r.s.body.ms).toBeCloseTo(3, 3)
    const p = setup({ bodyMs: 8 })
    p.s.noteBody(30)
    expect(p.s.bodyLastMs).toBe(8)
    p.tick(0)
    expect(p.s.spentMs).toBe(1)
  })

  it('the frame gets the stream counts of this tick', () => {
    const r = setup()
    r.setCore(4)
    r.tick(0)
    expect(r.f.liveCore).toBe(4)
    expect(r.s.st.liveCore).toBe(4)
  })

  it('the prefetch fires exactly when the list changes', () => {
    const r = setup()
    const a: RingedCell[] = [{ cell: cell(0), ring: 0 }, { cell: cell(1), ring: 0 }]
    r.setWanted(a)
    r.tick(0)
    expect(r.prefetched).toHaveLength(1)
    expect(r.prefetched[0]).toEqual(a)
    // the same list (new array, same cells) does not fire again
    r.setWanted(a.map((w) => ({ cell: { ...w.cell }, ring: w.ring })))
    r.tick(16)
    expect(r.prefetched).toHaveLength(1)
    // one ring changes: fires
    r.setWanted([{ cell: cell(0), ring: 0 }, { cell: cell(1), ring: 1 }])
    r.tick(32)
    expect(r.prefetched).toHaveLength(2)
    // order changes: fires
    r.setWanted([{ cell: cell(1), ring: 1 }, { cell: cell(0), ring: 0 }])
    r.tick(48)
    expect(r.prefetched).toHaveLength(3)
    // empty: fires once, then not
    r.setWanted([])
    r.tick(64)
    r.tick(80)
    expect(r.prefetched).toHaveLength(4)
    expect(r.prefetched[3]).toEqual([])
  })

  it('before the first 3x3 asks for the first three only; after, every R0 and three R1 up to the cap', () => {
    const r = setup()
    const many: RingedCell[] = []
    for (let i = 0; i < 20; i++) many.push({ cell: cell(i), ring: 0 })
    for (let i = 0; i < 5; i++) many.push({ cell: cell(i, 1), ring: 1 })
    r.setWanted(many)
    r.tick(0)
    expect(r.prefetched[0]).toHaveLength(3)
    r.setCore(9)
    r.tick(16)
    // the loaded flip happens inside this tick, before the prefetch: the wide list
    expect(r.prefetched[1]).toHaveLength(PREFETCH_MAX)
    const mixed: RingedCell[] = [{ cell: cell(0), ring: 0 }, ...many.slice(20), { cell: cell(1), ring: 0 }]
    r.setWanted(mixed)
    r.tick(32)
    expect(r.prefetched[2].map((w) => w.ring)).toEqual([0, 1, 1, 1, 0])
  })
})
