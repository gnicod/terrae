import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { trackAt, type Track } from '../shared/route-track'
import { cellBounds, cellKey, cellOf, type CellId } from '../v2/cells'
import { BEHIND_COS, HEADING_BIAS, R0_RADIUS, R1_RADIUS, requiredCells } from '../v2/cell-plan'
import { capsFor } from '../v2/cell-budget'
import { AHEAD_REFRESH_M, ROUTE_R1_M, RouteStreamPolicy, aheadEntries, lookaheadM } from './route-stream-policy'
import type { Pose } from './vehicle'

const proj = localProjection(6.13, 45.9)
const b = cellBounds(cellOf(0, 0, proj), proj)
const startX = b.minX + 200
const midZ = (b.minZ + b.maxZ) / 2

/** A polyline track through the points, 4 m steps */
function poly(pts: Array<[number, number]>): Track {
  const xs: number[] = []
  const zs: number[] = []
  const ss: number[] = []
  let s = 0
  for (let k = 0; k + 1 < pts.length; k++) {
    const [x0, z0] = pts[k]
    const [x1, z1] = pts[k + 1]
    const len = Math.hypot(x1 - x0, z1 - z0)
    const n = Math.max(1, Math.round(len / 4))
    for (let i = k === 0 ? 0 : 1; i <= n; i++) {
      const f = i / n
      if (xs.length) s += Math.hypot(x0 + (x1 - x0) * f - xs[xs.length - 1], z0 + (z1 - z0) * f - zs[zs.length - 1])
      xs.push(x0 + (x1 - x0) * f)
      zs.push(z0 + (z1 - z0) * f)
      ss.push(s)
    }
  }
  const n = xs.length
  return { n, s: Float64Array.from(ss), x: Float64Array.from(xs), z: Float64Array.from(zs), y: new Float64Array(n), baseAlt: 0, total: ss[n - 1], truncated: false, routeTotal: ss[n - 1] }
}

const straight = poly([[startX, midZ], [startX + 9000, midZ]])
const bend = poly([[startX, midZ], [startX + 1500, midZ], [startX + 1500, midZ - 6000]])

function poseAt(track: Track, s: number, speed: number): Pose {
  const p = trackAt(track, s)
  const q = trackAt(track, Math.min(track.total, s + 5))
  const r = trackAt(track, Math.max(0, s - 5))
  const heading = Math.atan2(q.x - r.x, -(q.z - r.z))
  return { pos: { x: p.x, y: 0, z: p.z }, heading, speed, fwd: { x: Math.sin(heading), z: -Math.cos(heading) }, pitch: 0, grade: 0, s }
}

/** The oracle: create-world-v2's refreshAhead before E2, as it was (lookahead.ts aheadEntries, filter / map / join) */
class OldLoop {
  aheadList: Array<{ cell: CellId; atM: number }> = []
  aheadS = -1e9
  aheadSent = false
  aheadTotal = -1
  aheadLookM = 0
  aheadKey = ''
  aheadCount = 0
  sent: Array<{ near: CellId[]; far: CellId[] }> = []
  walks = 0
  readonly lookaheadOn: boolean
  constructor(lookaheadOn = true) {
    this.lookaheadOn = lookaheadOn
  }
  refreshAhead(track: Track, s: number, lookM: number, ready: boolean): void {
    if (track.n < 2) return
    if (Math.abs(s - this.aheadS) < 25 && track.total === this.aheadTotal && Math.abs(lookM - this.aheadLookM) < 200) return
    this.walks++
    this.aheadS = s
    this.aheadTotal = track.total
    this.aheadLookM = lookM
    this.aheadList = aheadEntries(track, s, lookM + ROUTE_R1_M, proj)
    const near = this.aheadList.filter((e) => e.atM <= lookM)
    this.aheadCount = near.length
    const far = this.aheadList.filter((e) => e.atM > lookM)
    const key = near.map((e) => cellKey(e.cell)).join() + '|' + far.map((e) => cellKey(e.cell)).join()
    if ((key !== this.aheadKey || !this.aheadSent) && ready) {
      this.aheadKey = key
      this.aheadSent = true
      if (this.lookaheadOn) this.sent.push({ near: near.map((e) => e.cell), far: far.map((e) => e.cell) })
    }
  }
}

const policyOn = (track: () => Track, on = true) => new RouteStreamPolicy({ proj, track, on, diet: true, pop: true })
const keys = (cs: readonly CellId[]) => cs.map(cellKey)

describe('lookaheadM', () => {
  it('matches the old 60 s rule to the bit at 0 / 10 / 20 / 30 m/s', () => {
    for (const v of [0, 10, 20, 30]) expect(Object.is(lookaheadM(v), Math.max(800, Math.min(2500, v * 60)))).toBe(true)
    expect([0, 10, 20, 30].map(lookaheadM)).toEqual([800, 800, 1200, 1800])
    expect(lookaheadM(200)).toBe(2500)
    expect(lookaheadM(NaN)).toBe(800)
  })
})

describe('aheadEntries', () => {
  it('lists the cells the route enters, in order, first entry only, with the metres to the edge', () => {
    const e = aheadEntries(straight, 0, 3500, proj)
    expect(e.length).toBeGreaterThanOrEqual(2)
    const own = cellOf(startX, midZ, proj)
    expect(e.map((x) => cellKey(x.cell))).not.toContain(cellKey(own))
    expect(e[0].cell.x).toBe(own.x + 1)
    expect(e[0].atM).toBeCloseTo(b.maxX - startX, -1)
    for (let i = 1; i < e.length; i++) expect(e[i].atM).toBeGreaterThan(e[i - 1].atM)
    expect(new Set(e.map((x) => cellKey(x.cell))).size).toBe(e.length)
  })

  it('only what is within the range, nothing past the end, and refills the array it is given', () => {
    const short = poly([[startX, midZ], [startX + 600, midZ]])
    expect(aheadEntries(short, 0, 100, proj)).toHaveLength(0)
    expect(aheadEntries(short, 0, 5000, proj).length).toBeLessThanOrEqual(1)
    expect(aheadEntries(short, 600, 800, proj)).toEqual([])
    const out = aheadEntries(straight, 0, 3000, proj)
    const again = aheadEntries(straight, 0, 0, proj, 10, out)
    expect(again).toBe(out)
    expect(out).toEqual([])
  })
})

describe('RouteStreamPolicy', () => {
  it('rings() are the cell-plan constants', () => {
    const r = policyOn(() => straight).rings()
    expect(r).toEqual({ r0: R0_RADIUS, r1: R1_RADIUS, headingBias: HEADING_BIAS, behindCos: BEHIND_COS, far: true, nearDetail: true })
    expect([r.r0, r.r1, r.headingBias, r.behindCos]).toEqual([1, 3, 0.3, -0.5])
  })

  it('caps(tier) is the ledger row', () => {
    for (const diet of [true, false]) for (const pop of [true, false]) {
      const p = new RouteStreamPolicy({ proj, track: () => straight, on: true, diet, pop })
      for (const tier of ['low', 'medium', 'high', 'ultra', 'epic'] as const) expect(p.caps(tier)).toEqual(capsFor(tier, diet, pop))
    }
  })

  it('walks again on exactly the three conditions: 25 m moved, the track changed, the lookahead moved 200 m', () => {
    let track = straight
    const p = policyOn(() => track)
    const walks = () => p.walk.fromS
    p.look(poseAt(track, 1000, 10), true)
    expect(walks()).toBe(1000)
    // Nothing changed enough: no walk
    p.look(poseAt(track, 1000 + AHEAD_REFRESH_M - 0.01, 10), true)
    p.look(poseAt(track, 1000, 13), true)
    expect(walks()).toBe(1000)
    // 1. moved 25 m
    p.look(poseAt(track, 1025, 10), true)
    expect(walks()).toBe(1025)
    // 2. the track changed (a swap: another length)
    track = poly([[startX, midZ], [startX + 8000, midZ]])
    p.look(poseAt(track, 1025, 10), true)
    expect(p.walk.fromS).toBe(1025)
    const e0 = p.walk.entries.length
    expect(e0).toBeGreaterThan(0)
    // 3. the lookahead moved 200 m (800 -> 1000 m at 16.67 m/s): walked, aheadM follows
    p.look(poseAt(track, 1025, 1000 / 60), true)
    const a1 = p.walk.aheadM
    expect(a1).toBeCloseTo(1000, 6)
    p.look(poseAt(track, 1025, 1199 / 60), true)
    expect(p.walk.aheadM).toBe(a1)
    p.look(poseAt(track, 1025, 1201 / 60), true)
    expect(p.walk.aheadM).toBeCloseTo(1201, 6)
  })

  it('makes the same walks and hands the stream the same lists as the old refreshAhead', () => {
    for (const on of [true, false]) {
      for (const track of [straight, bend]) {
        const old = new OldLoop(on)
        const p = policyOn(() => track, on)
        const got: Array<{ near: string[]; far: string[] }> = []
        let ready = false
        for (let s = 0, k = 0; s <= track.total; s += 7.3, k++) {
          if (k === 40) ready = true
          if (k === 90) {
            // the loaded flip
            old.aheadSent = false
            old.aheadS = -1e9
            p.restart()
          }
          const v = 8 + 12 * Math.abs(Math.sin(k / 50))
          const pose = poseAt(track, s, v)
          old.refreshAhead(track, s, lookaheadM(v), ready)
          p.look(pose, ready)
          const f = p.focus(pose)
          if (f.fresh) got.push({ near: keys(f.ahead), far: keys(f.routeR1) })
          expect(p.walk.fromS).toBe(old.aheadS)
          expect(p.walk.aheadM).toBe(old.aheadLookM)
          expect(p.ahead.length).toBe(old.aheadCount)
          expect(p.walk.entries).toEqual(old.aheadList)
          expect(p.walk.keys).toEqual(old.aheadList.map((e) => cellKey(e.cell)))
          expect(f.x).toBe(pose.pos.x)
          expect(f.heading).toBe(pose.heading)
        }
        expect(got).toEqual(old.sent.map((x) => ({ near: keys(x.near), far: keys(x.far) })))
        if (on) expect(got.length).toBeGreaterThan(3)
        else expect(got).toEqual([])
      }
    }
  })

  it('the ring plan for a straight, a bend and the route end is the old requiredCells call', () => {
    const cases: Array<[Track, number]> = [[straight, 1200], [bend, 1450], [bend, bend.total - 30], [straight, straight.total]]
    for (const [track, s] of cases) {
      const old = new OldLoop()
      old.refreshAhead(track, s, lookaheadM(12), true)
      const p = policyOn(() => track)
      const pose = poseAt(track, s, 12)
      p.look(pose, true)
      const f = p.focus(pose)
      expect(f.fresh).toBe(true)
      const sent = old.sent[0]
      const before = requiredCells({ x: pose.pos.x, z: pose.pos.z }, pose.heading, { proj, ahead: sent.near, routeR1: sent.far })
      const rg = p.rings()
      const after = requiredCells({ x: f.x, z: f.z }, f.heading, { proj, r0Radius: rg.r0, r1Radius: rg.r1, headingBias: rg.headingBias, behindCos: rg.behindCos, ahead: [...f.ahead], routeR1: [...f.routeR1] })
      expect(after).toEqual(before)
      expect(after.order.map((o) => `${cellKey(o.cell)}:${o.ring}`)).toEqual(before.order.map((o) => `${cellKey(o.cell)}:${o.ring}`))
    }
  })

  it('focus() is fresh once per changed list, and only when the stream is ready', () => {
    const p = policyOn(() => straight)
    const pose = poseAt(straight, 500, 10)
    p.look(pose, false)
    expect(p.focus(pose).fresh).toBe(false)
    p.restart()
    p.look(pose, true)
    expect(p.focus(pose).fresh).toBe(true)
    expect(p.focus(pose).fresh).toBe(false)
    // Same lists after a 25 m walk: not handed over again
    p.look(poseAt(straight, 530, 10), true)
    expect(p.walk.fromS).toBe(530)
    const same = p.focus(pose).fresh
    const old = new OldLoop()
    old.refreshAhead(straight, 500, 800, false)
    old.aheadSent = false
    old.aheadS = -1e9
    old.refreshAhead(straight, 500, 800, true)
    old.refreshAhead(straight, 530, 800, true)
    expect(same).toBe(old.sent.length === 2)
  })

  it('reuses its objects: the focus, the walk and the lists are the same arrays frame after frame', () => {
    const p = policyOn(() => straight)
    const p0 = poseAt(straight, 0, 10)
    p.look(p0, true)
    const f0 = p.focus(p0)
    const { ahead, routeR1 } = f0
    const { entries, keys: ks } = p.walk
    for (let s = 0; s < 3000; s += 40) {
      const pose = poseAt(straight, s, 10)
      p.look(pose, true)
      const f = p.focus(pose)
      expect(f).toBe(f0)
      expect(f.ahead).toBe(ahead)
      expect(f.routeR1).toBe(routeR1)
      expect(p.walk.entries).toBe(entries)
      expect(p.walk.keys).toBe(ks)
    }
  })
})
