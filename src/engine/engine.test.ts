import { describe, expect, it } from 'vitest'
import { createWorldEngine, MAX_DT_S, type EngineDeps, type EngineFrame, type RideControl } from './engine'
import { STREAM_BUDGET_MS, LOAD_BUDGET_MS, type HoldDecision } from './stream-hold'
import type { Pose } from './vehicle'

type Take = { fov: number }

/** Fake deps that log every call in order; `holding` and `take` steer the frame */
function rig(o: { holding?: boolean; take?: () => Take | null | undefined; total?: number; clock?: () => number } = {}) {
  const log: string[] = []
  const control: RideControl = { paused: false, finished: false, boost: false, k: 1, countdown: false }
  const pose: Pose = { pos: { x: 0, y: 0, z: 0 }, heading: 0, speed: 5, fwd: { x: 1, z: 0 }, pitch: 0, grade: 0, s: 0 }
  const decision: HoldDecision = { reason: null, holding: false, rampMs: STREAM_BUDGET_MS, nearestCold: Infinity }
  let version = 0
  let steps = 0
  const sdts: number[] = []
  let ended = false
  let bodyLast = 8
  const deps: EngineDeps<Take> = {
    control,
    pose,
    route: () => {
      log.push('route')
      return { total: o.total ?? 1000, n: 2 }
    },
    ride: (sdt) => {
      log.push('ride')
      steps++
      sdts.push(sdt)
      return ended
    },
    overlay: () => log.push('overlay'),
    place: () => log.push('place'),
    camera: { take: (t) => log.push(`take ${t.fov}`), restore: () => log.push('restore') },
    stream: {
      loaded: false,
      ready: false,
      noteFrame: () => log.push('noteFrame'),
      noteBody: (ms) => {
        log.push(`noteBody ${ms}`)
        bodyLast = ms
      },
      spentMs: 3,
      get bodyLastMs() { return bodyLast },
      look: () => {
        log.push('look')
        decision.holding = !!o.holding
        decision.reason = o.holding ? 'building' : null
        decision.rampMs = o.holding ? LOAD_BUDGET_MS : STREAM_BUDGET_MS
        return decision
      },
      idle: () => {
        log.push('idle')
        return decision
      },
      tick: (_t, hd, f) => {
        log.push(`stream.tick ${hd.rampMs}`)
        f.liveCore = 9
        f.building = 1
      },
    },
    live: {
      consume: (v) => log.push(`consume ${v}`),
      count: (v) => {
        log.push(`count ${v}`)
        return v === 1
      },
      lod: () => log.push('lod'),
      ledger: () => {
        log.push('ledger')
        return true
      },
    },
    world: {
      clocks: () => log.push('clocks'),
      life: () => log.push('life'),
      air: () => log.push('air'),
      sky: () => log.push('sky'),
    },
    detail: (_t, busy) => {
      log.push(`detail ${busy}`)
      version = 1
    },
    look: () => log.push('lookSweep'),
    render: (f) => {
      log.push(`render ${f.drawFrame} ${f.drawFocus}`)
      return 123
    },
    liveVersion: () => version,
    bodyClock: o.clock ?? null,
    hooks: {
      placed: () => {
        log.push('placed')
        return o.take ? o.take() : undefined
      },
      framed: (f) => {
        log.push('framed')
        f.drawFocus = 7
      },
      streamed: (f) => log.push(`streamed ${f.liveChanged} ${f.liveCore}`),
      beforeRender: (f) => log.push(`beforeRender ${f.ledgerTick}`),
    },
  }
  return { deps, log, control, steps: () => steps, sdts, end: () => { ended = true } }
}

describe('world engine tick', () => {
  it('runs the old loop order with the game hooks at their four moments', () => {
    const r = rig()
    const e = createWorldEngine(r.deps)
    const f = e.tick(1000)
    expect(r.log).toEqual([
      'route', 'noteFrame', 'look', 'ride', 'overlay', 'place', 'placed', 'framed', 'clocks', 'consume 0', 'life', 'air', 'sky',
      `stream.tick ${STREAM_BUDGET_MS}`, 'detail true', 'count 1', 'streamed true 9', 'lod', 'ledger', 'beforeRender true', 'lookSweep', 'render true 7',
    ])
    expect(f).toBe(e.frame)
    expect(f.drawAt).toBe(123)
    expect(f.liveVersion).toBe(1)
    expect(f.dt).toBe(0)
    expect(f.rawMs).toBe(16)
    // a pinned body (no clock): nothing metered, the frame reports the stream's body
    expect(f.bodyMs).toBe(8)
  })

  it('E5: meters the body from the tick start to the draw, less the stream build time', () => {
    let reads = 0
    const r = rig({ clock: () => (reads++, 100) })
    const f = createWorldEngine(r.deps).tick(1000)
    expect(reads).toBe(1)
    // render() returns the clock read before the draw (123); the stream spent 3 ms: 123 - 100 - 3
    expect(r.log.slice(-2)).toEqual(['render true 7', 'noteBody 20'])
    expect(f.bodyMs).toBe(20)
  })

  it('reuses one frame and clamps the step', () => {
    const r = rig()
    const e = createWorldEngine(r.deps)
    const a = e.tick(1000)
    const b = e.tick(1500)
    expect(a).toBe(b)
    expect(b.dt).toBe(MAX_DT_S)
    expect(b.rawMs).toBe(500)
    r.control.k = 2
    e.tick(1516)
    expect(r.sdts[2]).toBeCloseTo(0.032, 9)
  })

  it('the hold gates the vehicle step (and pause, finish, no route)', () => {
    const held = rig({ holding: true })
    createWorldEngine(held.deps).tick(0)
    expect(held.steps()).toBe(0)
    expect(held.log).toContain('place')
    const paused = rig()
    paused.control.paused = true
    createWorldEngine(paused.deps).tick(0)
    expect(paused.steps()).toBe(0)
    const none = rig({ total: 0 })
    createWorldEngine(none.deps).tick(0)
    expect(none.steps()).toBe(0)
    expect(none.log).toContain('idle')
    expect(none.log).not.toContain('look')
  })

  it('the vehicle reaching the end finishes the ride', () => {
    const r = rig()
    const e = createWorldEngine(r.deps)
    r.end()
    e.tick(0)
    expect(r.control.finished).toBe(true)
    e.tick(16)
    expect(r.steps()).toBe(1)
  })

  it('applies the camera take before the world reads the camera, and restores it once when it ends', () => {
    let take: Take | null | undefined = { fov: 30 }
    const r = rig({ take: () => take })
    const e = createWorldEngine(r.deps)
    e.tick(0)
    const i = r.log.indexOf('take 30')
    expect(i).toBe(r.log.indexOf('placed') + 1)
    expect(i).toBeLessThan(r.log.indexOf('framed'))
    expect(i).toBeLessThan(r.log.indexOf('render true 7'))
    take = null
    r.log.length = 0
    e.tick(16)
    expect(r.log.filter((x) => x === 'restore')).toHaveLength(1)
    expect(r.log.indexOf('restore')).toBeLessThan(r.log.indexOf('framed'))
    r.log.length = 0
    e.tick(32)
    expect(r.log).not.toContain('restore')
    // no race (undefined): nothing applied, nothing restored
    take = { fov: 40 }
    e.tick(48)
    take = undefined
    r.log.length = 0
    e.tick(64)
    expect(r.log.some((x) => x.startsWith('take') || x === 'restore')).toBe(false)
  })

  it('resets the draw say every frame before the opening sets it', () => {
    const r = rig()
    const e = createWorldEngine(r.deps)
    r.deps.hooks.framed = (f: EngineFrame) => {
      f.drawFrame = false
    }
    e.tick(0)
    expect(e.frame.drawFrame).toBe(false)
    r.deps.hooks.framed = () => {}
    e.tick(16)
    expect(e.frame.drawFrame).toBe(true)
    expect(e.frame.drawFocus).toBe(0)
  })

  it('does nothing once disposed', () => {
    const r = rig()
    const e = createWorldEngine(r.deps)
    e.dispose()
    e.tick(0)
    expect(r.log).toEqual([])
  })
})
