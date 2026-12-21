import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { trackAt, type Track } from '../shared/route-track'
import { cellBounds, cellKey, cellOf, type CellId } from '../v2/cells'
import { RouteStreamPolicy } from './route-stream-policy'
import { HOLD_AHEAD_M, HOLD_GIVEUP_MS, HoldTracker, LOAD_BUDGET_MS, STREAM_BUDGET_MS, StreamHold, holdText, rampBudgetMs, type CellNeed, type HoldFrame } from './stream-hold'
import type { AheadWalk } from './stream-policy'
import type { Pose } from './vehicle'

const proj = localProjection(6.13, 45.9)
const b = cellBounds(cellOf(0, 0, proj), proj)
const startX = b.minX + 200
const midZ = (b.minZ + b.maxZ) / 2

function line(total: number): Track {
  const n = Math.floor(total / 4) + 1
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    s[i] = i * 4
    x[i] = startX + i * 4
    z[i] = midZ
  }
  return { n, s, x, z, y: new Float64Array(n), baseAlt: 0, total: s[n - 1], truncated: false, routeTotal: s[n - 1] }
}
const track = line(9000)
const poseAt = (s: number, speed = 10): Pose => {
  const p = trackAt(track, s)
  return { pos: { x: p.x, y: 0, z: p.z }, heading: Math.PI / 2, speed, fwd: { x: 1, z: 0 }, pitch: 0, grade: 0, s }
}
const ownAt = (s: number) => {
  const p = trackAt(track, s)
  return cellOf(p.x, p.z, proj)
}

// ---------- The oracle: create-world-v2's SL1 frame block before E2, ported as it was ----------
type Reason = Exclude<CellNeed, 'live'>
function oldHoldReason(needs: ReadonlyArray<{ need: CellNeed; atM: number }>, holdAheadM = 40): Reason | null {
  let best: Reason | null = null
  const rank = { building: 1, roads: 2, downloading: 3 } as const
  for (const n of needs) {
    if (n.need === 'live' || n.atM > holdAheadM) continue
    if (best === null || rank[n.need] > rank[best]) best = n.need
  }
  return best
}
function oldRamp(edgeM: number, floorMs: number, ceilMs: number): number {
  if (!(edgeM < 2500)) return floorMs
  if (edgeM <= 300) return ceilMs
  const t = (2500 - edgeM) / (2500 - 300)
  return floorMs + (ceilMs - floorMs) * t
}
class OldTracker {
  holds = 0
  holdMs = 0
  reason: Reason | null = null
  private since = 0
  update(nowMs: number, reason: Reason | null): boolean {
    let started = false
    if (reason && !this.reason) {
      this.holds++
      this.since = nowMs
      started = true
    } else if (reason) {
      this.holdMs += nowMs - this.since
      this.since = nowMs
    } else if (this.reason) {
      this.holdMs += nowMs - this.since
    }
    this.reason = reason
    return started
  }
}
class OldLoop {
  holdTrk = new OldTracker()
  holdSince = 0
  holdReasonNow: Reason | null = null
  holdGaveUp = new Set<string>()
  holdGiveUps = 0
  edgeOf = new Map<string, number>()
  holdLoad = false
  nearestCold = Infinity
  readonly lookaheadOn: boolean
  readonly needOf: (c: CellId, t: number) => CellNeed
  constructor(lookaheadOn: boolean, needOf: (c: CellId, t: number) => CellNeed) {
    this.lookaheadOn = lookaheadOn
    this.needOf = needOf
  }
  /** The block inside `if (routeM > 0 && track.n >= 2)`; returns streamWant */
  frame(t: number, ownCell: CellId, poseS: number, aheadList: ReadonlyArray<{ cell: CellId; atM: number }>, aheadS: number, aheadLookM: number, readyEtc: boolean, loaded: boolean, frameEma: number): number {
    const { holdGaveUp, edgeOf, needOf, lookaheadOn } = this
    const ds = poseS - aheadS
    const needs: Array<{ need: CellNeed; atM: number }> = []
    const blocking: string[] = []
    let nearestCold = Infinity
    const ownN = needOf(ownCell, t)
    if (ownN !== 'live') {
      nearestCold = 0
      if (!holdGaveUp.has(cellKey(ownCell))) {
        needs.push({ need: ownN, atM: 0 })
        blocking.push(cellKey(ownCell))
      }
    }
    for (const e of aheadList) {
      if (e.atM > aheadLookM) break
      const edge = e.atM - ds
      const k = cellKey(e.cell)
      edgeOf.set(k, edge)
      if (edge < 0 || k === cellKey(ownCell)) continue
      const need = needOf(e.cell, t)
      if (need === 'live') continue
      nearestCold = Math.min(nearestCold, edge)
      if (edge <= 40 && !holdGaveUp.has(k)) {
        needs.push({ need, atM: edge })
        blocking.push(k)
      }
    }
    const canHold = lookaheadOn && readyEtc
    let reason = canHold ? oldHoldReason(needs) : null
    if (reason && this.holdSince > 0 && t - this.holdSince > 90_000) {
      for (const k of blocking) holdGaveUp.add(k)
      this.holdGiveUps++
      reason = null
    }
    if (holdGaveUp.size > 60) holdGaveUp.clear()
    if (this.holdTrk.update(t, reason)) {
      this.holdSince = t
    }
    if (!reason) this.holdSince = 0
    this.holdReasonNow = reason
    this.holdLoad = reason !== null
    this.nearestCold = nearestCold
    let streamWant = lookaheadOn && loaded ? oldRamp(nearestCold, 6, 24) : 6
    if (this.holdLoad) streamWant = 24
    else if (lookaheadOn && streamWant > 12 && frameEma > 22) streamWant = 12
    return streamWant
  }
  /** The else branch (no route to ride) */
  idle(t: number): number {
    if (this.holdLoad) {
      this.holdLoad = false
      this.holdReasonNow = null
      this.holdTrk.update(t, null)
    }
    return 6
  }
}

/** A world where each cell needs what `needs` says (live when absent) */
function world(needs: Map<string, CellNeed>) {
  return (c: CellId): CellNeed => needs.get(cellKey(c)) ?? 'live'
}

function setup(s: number, on = true, speed = 10) {
  const policy = new RouteStreamPolicy({ proj, track: () => track, on, diet: true, pop: true })
  policy.look(poseAt(s, speed), true)
  return policy
}

const frameOf = (t: number, s: number, walk: AheadWalk, over: Partial<HoldFrame> = {}): HoldFrame => ({ t, own: ownAt(s), s, walk, mayHold: true, loaded: true, frameEma: 16.7, ...over })

describe('StreamHold', () => {
  it('holds for the own cell when it is cold (nearest cold 0)', () => {
    const p = setup(100)
    const needs = new Map<string, CellNeed>([[cellKey(ownAt(100)), 'roads']])
    const h = new StreamHold({ on: true, needOf: world(needs) })
    const d = h.update(frameOf(1000, 100, p.walk))
    expect(d.reason).toBe('roads')
    expect(d.holding).toBe(true)
    expect(d.nearestCold).toBe(0)
    expect(d.rampMs).toBe(LOAD_BUDGET_MS)
    expect(h.blocking.slice(0, h.blockingN)).toEqual([cellKey(ownAt(100))])
  })

  it('holds for a cold route cell within 40 m, not for one further, and names the highest need', () => {
    const p0 = setup(0)
    const e0 = p0.walk.entries[0]
    // The rider 30 m before the first cell edge
    const s = e0.atM - 30
    const p = setup(s)
    const k0 = cellKey(e0.cell)
    const needs = new Map<string, CellNeed>([[k0, 'downloading']])
    const h = new StreamHold({ on: true, needOf: world(needs) })
    const d = h.update(frameOf(1000, s, p.walk))
    expect(d.reason).toBe('downloading')
    expect(d.nearestCold).toBeCloseTo(30, 6)
    expect(h.edges.get(k0)).toBeCloseTo(30, 6)
    // The same cell 60 m away: no hold, the ramp at its ceiling (within 300 m)
    const s2 = e0.atM - 60
    const p2 = setup(s2)
    const h2 = new StreamHold({ on: true, needOf: world(needs) })
    const d2 = h2.update(frameOf(1000, s2, p2.walk))
    expect(d2.reason).toBeNull()
    expect(d2.holding).toBe(false)
    expect(d2.nearestCold).toBeGreaterThan(HOLD_AHEAD_M)
    expect(d2.rampMs).toBe(LOAD_BUDGET_MS)
    // Own cell building + ahead downloading: downloading outranks
    needs.set(cellKey(ownAt(s)), 'building')
    const h3 = new StreamHold({ on: true, needOf: world(needs) })
    expect(h3.update(frameOf(1000, s, p.walk)).reason).toBe('downloading')
  })

  it('nothing cold: no hold, the floor budget', () => {
    const p = setup(100)
    const h = new StreamHold({ on: true, needOf: () => 'live' })
    const d = h.update(frameOf(1000, 100, p.walk))
    expect(d).toEqual({ reason: null, holding: false, rampMs: STREAM_BUDGET_MS, nearestCold: Infinity })
  })

  it('gives up after HOLD_GIVEUP_MS and does not wait for those cells again', () => {
    const p = setup(100)
    const own = cellKey(ownAt(100))
    const h = new StreamHold({ on: true, needOf: world(new Map([[own, 'building']])) })
    let t = 1000
    expect(h.update(frameOf(t, 100, p.walk)).holding).toBe(true)
    while (t - 1000 <= HOLD_GIVEUP_MS) {
      t += 500
      const d = h.update(frameOf(t, 100, p.walk))
      if (t - 1000 > HOLD_GIVEUP_MS) {
        expect(d.holding).toBe(false)
        expect(h.giveUps).toBe(1)
      } else expect(d.holding).toBe(true)
    }
    expect(h.gaveUp.has(own)).toBe(true)
    expect(h.update(frameOf(t + 16, 100, p.walk)).holding).toBe(false)
    expect(h.trk.holds).toBe(1)
    // Held until the frame that let go: the first frame past 90 s
    expect(h.trk.holdMs).toBe(t - 1000)
    expect(t - 1000).toBe(HOLD_GIVEUP_MS + 500)
  })

  it('ramps 6 -> 24 ms with the nearest cold edge: far, near, zero; backs off on slow frames', () => {
    expect(rampBudgetMs(Infinity, 6, 24)).toBe(6)
    expect(rampBudgetMs(2500, 6, 24)).toBe(6)
    expect(rampBudgetMs(1400, 6, 24)).toBeCloseTo(15, 9)
    expect(rampBudgetMs(300, 6, 24)).toBe(24)
    expect(rampBudgetMs(0, 6, 24)).toBe(24)
    for (const e of [Infinity, 3000, 2500, 2499, 1400, 301, 300, 0]) expect(Object.is(rampBudgetMs(e, 6, 24), oldRamp(e, 6, 24))).toBe(true)
    const p0 = setup(0)
    const far = p0.walk.entries.find((e) => e.atM > 1000 && e.atM <= p0.walk.aheadM)
    // The walk at 30 m/s reaches 1.8 km: a cold cell 1.4 km out
    const p = setup(0, true, 30)
    const target = p.walk.entries.find((e) => e.atM > 1300 && e.atM < 1700)
    expect(target ?? far).toBeTruthy()
    const cell = (target ?? far)!
    const h = new StreamHold({ on: true, needOf: world(new Map([[cellKey(cell.cell), 'building']])) })
    const d = h.update(frameOf(1000, 0, p.walk))
    expect(d.nearestCold).toBe(cell.atM)
    expect(d.rampMs).toBe(rampBudgetMs(cell.atM, 6, 24))
    // A slow phone (EMA over 22 ms): the ramp backs off to 12
    expect(h.update(frameOf(1016, 0, p.walk, { frameEma: 30 })).rampMs).toBe(d.rampMs > 12 ? 12 : d.rampMs)
    // Own cell cold but the ride cannot hold (paused): no hold, the ramp at zero edge
    const own = new StreamHold({ on: true, needOf: world(new Map([[cellKey(ownAt(0)), 'building']])) })
    const d0 = own.update(frameOf(1000, 0, p.walk, { mayHold: false }))
    expect(d0.holding).toBe(false)
    expect(d0.nearestCold).toBe(0)
    expect(d0.rampMs).toBe(24)
    // Not loaded yet: the floor (the loop uses the load budget then)
    expect(own.update(frameOf(1016, 0, p.walk, { mayHold: false, loaded: false })).rampMs).toBe(6)
  })

  it('lookahead off: the fixed budget and never a hold', () => {
    const p = setup(100, false)
    const needs = new Map<string, CellNeed>([[cellKey(ownAt(100)), 'downloading']])
    for (const e of p.walk.entries) needs.set(cellKey(e.cell), 'building')
    const h = new StreamHold({ on: false, needOf: world(needs) })
    for (let t = 1000; t < 200_000; t += 997) {
      const d = h.update(frameOf(t, 100, p.walk, { frameEma: t % 2 ? 30 : 10 }))
      expect(d.holding).toBe(false)
      expect(d.reason).toBeNull()
      expect(d.rampMs).toBe(STREAM_BUDGET_MS)
    }
    expect(h.trk.holds).toBe(0)
    expect(h.giveUps).toBe(0)
  })

  it('idle() ends a hold and gives the floor budget, keeping the hold start as the old loop did', () => {
    const p = setup(100)
    const own = cellKey(ownAt(100))
    const h = new StreamHold({ on: true, needOf: world(new Map([[own, 'building']])) })
    h.update(frameOf(1000, 100, p.walk))
    const d = h.idle(1500)
    expect(d.holding).toBe(false)
    expect(d.reason).toBeNull()
    expect(d.rampMs).toBe(STREAM_BUDGET_MS)
    expect(h.trk.holdMs).toBe(500)
    // Back on the route the hold starts again as a new hold (its start clock is set again)
    expect(h.update(frameOf(2000, 100, p.walk)).holding).toBe(true)
    expect(h.trk.holds).toBe(2)
  })

  it('makes the old loop block decisions frame by frame over a ride with changing needs', () => {
    for (const on of [true, false]) {
      let seed = 7
      const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648)
      const needs = new Map<string, CellNeed>()
      const kinds: CellNeed[] = ['live', 'building', 'downloading', 'roads']
      const needOf = world(needs)
      const old = new OldLoop(on, needOf)
      const h = new StreamHold({ on, needOf })
      const policy = new RouteStreamPolicy({ proj, track: () => track, on, diet: true, pop: true })
      let s = 0
      let t = 1000
      let holding = false
      const dec0 = h.decision
      for (let k = 0; k < 4000 && s < track.total; k++) {
        t += 16 + Math.floor(rnd() * 40)
        if (k % 25 === 0) {
          // The world changes: a few cells near the rider go cold or live
          for (let j = 0; j < 4; j++) {
            const c = ownAt(Math.min(track.total, s + rnd() * 2000))
            needs.set(cellKey(c), kinds[Math.floor(rnd() * 4)])
          }
          if (rnd() < 0.3) needs.clear()
        }
        const speed = 5 + rnd() * 20
        const pose = poseAt(s, speed)
        if (k % 300 === 150) {
          expect(h.idle(t).rampMs).toBe(old.idle(t))
          expect(h.decision.holding).toBe(old.holdLoad)
          holding = false
          continue
        }
        policy.look(pose, true)
        const mayHold = rnd() > 0.1
        const loaded = k > 20
        const ema = rnd() < 0.2 ? 30 : 16
        const own = ownAt(s)
        const want = old.frame(t, own, s, policy.walk.entries, policy.walk.fromS, policy.walk.aheadM, mayHold, loaded, ema)
        const d = h.update({ t, own, s, walk: policy.walk, mayHold, loaded, frameEma: ema })
        expect(d).toBe(dec0)
        expect(d.rampMs).toBe(want)
        expect(d.reason).toBe(old.holdReasonNow)
        expect(d.holding).toBe(old.holdLoad)
        expect(d.nearestCold).toBe(old.nearestCold)
        expect(h.giveUps).toBe(old.holdGiveUps)
        expect(h.trk.holds).toBe(old.holdTrk.holds)
        expect(h.trk.holdMs).toBe(old.holdTrk.holdMs)
        expect([...h.gaveUp]).toEqual([...old.holdGaveUp])
        expect([...h.edges]).toEqual([...old.edgeOf])
        holding = d.holding
        if (!holding) s += speed * 0.05
      }
      if (on) expect(h.trk.holds).toBeGreaterThan(0)
    }
  })
})

describe('HoldTracker and holdText', () => {
  it('counts holds and the time held', () => {
    const h = new HoldTracker()
    expect(h.update(0, null)).toBe(false)
    expect(h.update(100, 'building')).toBe(true)
    expect(h.update(150, 'building')).toBe(false)
    expect(h.update(200, 'downloading')).toBe(false)
    h.update(260, null)
    expect(h.holds).toBe(1)
    expect(h.holdMs).toBe(160)
    h.update(300, 'building')
    h.update(340, null)
    expect(h.holds).toBe(2)
    expect(h.holdMs).toBe(200)
  })
  it('has a text for each reason', () => {
    expect(holdText('building')).toMatch(/loading the road ahead/)
    expect(holdText('downloading')).toMatch(/downloading/)
    expect(holdText('roads')).toMatch(/road data/)
  })
})
