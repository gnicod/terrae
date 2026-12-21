// The engine's cell stream bookkeeping (E3, out of create-world-v2's frame): the lookahead and the hold before the
// vehicle steps (SL1/E2), then after the world moved: the stream's budget (E5: stream-budget.ts decides it from the ramp,
// the hold and the frame body) and tick, the loaded flip, which R0 cell
// started building how far before its edge, whether the rider entered a cell before it was live, and the tile prefetch.
// E7a: the loaded flip is the policy's ReadyRule (ready-rule.ts), counted over a ReadyView of the stream once a frame
// until loaded; the ride's rule reads coreLive() once, as the flip did. The game's loader reads the same count.
// E7a job 2: a cell is live in the ring the policy's rings say (R0 with an R0 ring, the ride's; any ring without, the
// plane's high band) for the entered-cold ledger, and a policy with no walk hands the hold its nearest cold cell.
// Typed against the stream's shape (CellStream, the live store) so it needs no three.js; the evaluation order is the
// old loop's (byte-identical harness).

import { cellIndex, cellIndexOf, cellKey, cellOf, type CellId } from '../v2/cells'
import type { LocalProjection } from '../shared/projection'
import type { Ring, RingedCell } from '../v2/cell-plan'
import { STREAM_BUDGET_MS, StreamHold, type CellNeed, type HoldDecision } from './stream-hold'
import { BodyMeter, budgetFor, grantMs, streamBudgetInput } from './stream-budget'
import type { StreamPolicy, AheadWalk } from './stream-policy'
import { readyCount, type ReadyCount, type ReadyRule, type ReadyView } from './ready-rule'
import type { Pose } from './vehicle'
import type { EngineFrame, EngineStreamTick, RideControl } from './engine'

/** SL1: a route cell built without roads is waited for this long, then the ride goes on without them */
export const ROADS_GIVEUP_MS = 15_000
/** SL1: failed road tiles of the route's cells are asked again this often, ms */
export const ROADS_REASK_EVERY_MS = 250
/** SL1: the most cells whose tiles are warmed at once */
export const PREFETCH_MAX = 14
/** Route cells beyond the lookahead whose R0 tiles are asked for early */
export const PREFETCH_FAR = 3
/** R1 cells whose tiles are warmed at once (the route's: its lookahead is R0) */
export const PREFETCH_R1 = 3

/** The cell stream as the engine drives it (components/world-v2/cell-stream.ts) */
export interface StreamCells<S extends { liveCore: number; building: number }> {
  tick(budgetMs: number, record?: boolean): number
  coreLive(): number
  /** The cell being built now (one reused object: read in the tick, not kept) */
  buildingNow(): Readonly<{ key: string; ring: Ring }> | null
  /** The cells queued to build, next first (the stream's own list, read in the tick, not kept) */
  queued(): readonly RingedCell[]
  ringOfKey(key: string): Ring | null
  rebuild(keys: readonly string[]): void
  stats(): S
}

/** The store that reads tiles live (null: blobs only) */
export interface LiveTiles {
  dataState(cell: CellId, ring: Ring): 'ready' | 'loading' | 'idle'
  reaskRoads(cell: CellId): 'none' | 'loading' | 'cooling' | 'reload'
}

export interface EngineStreamDeps<S extends { liveCore: number; building: number }> {
  proj: LocalProjection
  /** E6: the plane's policy has no walk (null): no hold, no roads re-ask, no route prefetch */
  policy: StreamPolicy & { readonly walk: AheadWalk | null }
  cells: StreamCells<S>
  liveStore: LiveTiles | null
  /** False = `?w3dlookahead=off` */
  lookahead: boolean
  /** ?w3dcpu=N: the stream gets 1/N of its budget */
  cpuScale: number
  /** E5 ?w3dbody=N (the harness's HARNESS_BODY_MS): the frame body pinned to N ms, null = metered by the engine */
  fixedBodyMs: number | null
  /** E5 ?w3dstream=fixed: the pre-E5 budget (the ramp or the load budget, whatever the frame took), for A/B */
  streamFixed: boolean
  /** Limit background work on thermally constrained devices once all nine cells are live. */
  backgroundMs?: number
  /** Optional frame slice for the first terrain cell, before the preview. */
  firstCellMs?: number
  /** Optional loading cap once the first full detail cell can be drawn. */
  previewMs?: number
  /** ST1: R1 cells whose tiles are warmed at once (absent = PREFETCH_R1) */
  prefetchR1?: number
  control: RideControl
  pose: Pose
  /** The rider's position the frame reads (the HUD's x/z: the last place()) */
  rider: { x: number; z: number }
  /** A live cell's roads are drawn (false: built without its road tiles) */
  roadsOk(key: string): boolean
  prefetch(cells: readonly RingedCell[]): void
  /** E7a: the far rings reached their first horizon (the plane's rule reads it; absent = false) */
  horizon?: () => boolean
}

export interface EnteredCell {
  key: string
  cold: boolean
  startedM: number | null
  s: number
}

export interface EngineStream<S extends { liveCore: number; building: number }> extends EngineStreamTick {
  readonly hold: StreamHold
  /** E5: the frame body the budget reads (an EMA over about 8 frames) */
  readonly body: BodyMeter
  /** The cell stream's stats as this frame read them */
  readonly st: S
  /** The game's loader says the ride is ready: once, the policy walks again */
  markReady(): void
  /** GL1: a game holding its start after the band stood keeps the load budget (ms a frame; 0 = off, the default and the ride's) */
  holdLoadMs: number
  /** The lookahead probe's counters */
  readonly budgetNow: number
  readonly budgetMax: number
  readonly streamMsMax: number
  readonly roadsReasked: number
  readonly enteredCold: number
  readonly entered: readonly EnteredCell[]
  /** A route cell: drawn at R0 with its roads (or waited for long enough) */
  routeCellLive(cell: CellId, nowMs: number): boolean
  /** E7a: the policy's loader rule and its count as the last tick made it (frozen once loaded) */
  readonly readyRule: ReadyRule
  readonly readyCount: Readonly<ReadyCount>
}

export function createEngineStream<S extends { liveCore: number; building: number }>(d: EngineStreamDeps<S>): EngineStream<S> {
  const { proj, policy, cells, liveStore, control: c, pose, rider } = d
  let loaded = false
  let holdLoadMs = 0
  let ready = false
  let frameEma = 16.7
  const body = new BodyMeter(d.fixedBodyMs)
  const budgetIn = streamBudgetInput(d.cpuScale, d.streamFixed)
  const prefetchR1 = d.prefetchR1 ?? PREFETCH_R1
  let spentMs = 0
  let ownCell: CellId = cellOf(0, 0, proj)
  let ownKey = ''
  let tickCell: CellId = ownCell
  let roadsReaskLast = 0
  const roadsSince = new Map<string, number>()
  let roadsReasked = 0
  const startEdge = new Map<string, number>()
  let buildingKey: string | null = null
  const entered: EnteredCell[] = []
  let enteredCold = 0
  let budgetNow = STREAM_BUDGET_MS
  let budgetMax = 0
  let streamMsMax = 0
  // The prefetch list of this frame (reused), the one last sent (z, x, y, ring per cell) and the far entries' slots
  const next: RingedCell[] = []
  const farPool: RingedCell[] = []
  const sent = new Float64Array(4 * (PREFETCH_MAX + 3))
  let sentN = 0
  const prefetchChanged = (): boolean => {
    let same = next.length === sentN
    for (let i = 0; same && i < sentN; i++) {
      const w = next[i]
      same = w.cell.z === sent[4 * i] && w.cell.x === sent[4 * i + 1] && w.cell.y === sent[4 * i + 2] && w.ring === sent[4 * i + 3]
    }
    if (same) return false
    sentN = next.length
    for (let i = 0; i < sentN; i++) {
      const w = next[i]
      sent[4 * i] = w.cell.z
      sent[4 * i + 1] = w.cell.x
      sent[4 * i + 2] = w.cell.y
      sent[4 * i + 3] = w.ring
    }
    return true
  }
  let st = undefined as unknown as S
  // O5: a cell's key is made once per cell object (the walk's entries live until the next walk, the own cell until it
  // changes), not two or three times per cell per frame as ringOf + cellKey did
  const keys = new WeakMap<CellId, string>()
  const keyOf = (cell: CellId): string => {
    let k = keys.get(cell)
    if (k === undefined) {
      k = cellKey(cell)
      keys.set(cell, k)
    }
    return k
  }
  /**
   * The cell under (x, z) as the frame holds it: the same object while its tile is the same, so its key is not made again;
   * E4: the tile is compared as one integer (cellIndexOf), a CellId is made only when the rider crosses into another cell
   */
  const sameCell = (held: CellId, x: number, z: number): CellId => (cellIndexOf(x, z, proj) === cellIndex(held) ? held : cellOf(x, z, proj))
  const liveAt = (k: string, nowMs: number): boolean => {
    const ring = cells.ringOfKey(k)
    if (ring === null || ring > (policy.rings().r0 > 0 ? 0 : 1)) return false
    if (d.roadsOk(k)) {
      roadsSince.delete(k)
      return true
    }
    const since = roadsSince.get(k) ?? nowMs
    roadsSince.set(k, since)
    return nowMs - since > ROADS_GIVEUP_MS
  }
  const routeCellLive = (cell: CellId, nowMs: number): boolean => liveAt(keyOf(cell), nowMs)
  const needOf = (cell: CellId, nowMs: number): CellNeed => {
    const k = keyOf(cell)
    if (liveAt(k, nowMs)) return 'live'
    if (cells.ringOfKey(k) === 0) return 'roads'
    return liveStore && liveStore.dataState(cell, 0) === 'loading' ? 'downloading' : 'building'
  }
  const hold = new StreamHold({ on: d.lookahead, needOf })
  /** A route cell drawn at R0 whose road tiles failed: asked again now, and rebuilt when they come */
  const reaskRoads = (cell: CellId, k: string) => {
    if (!liveStore || cells.ringOfKey(k) !== 0 || d.roadsOk(k)) return
    if (liveStore.reaskRoads(cell) === 'reload') {
      cells.rebuild([k])
      roadsReasked++
    }
  }
  const rule = policy.readyRule()
  const counted = readyCount()
  const horizon = d.horizon ?? (() => false)
  let farFirst = false
  const view: ReadyView = {
    coreLive: () => cells.coreLive(),
    ringOfKey: (k) => cells.ringOfKey(k),
    horizon,
    planned: (i, k) => {
      const b = cells.buildingNow()
      if (b && b.key === k) return true
      const q = cells.queued()
      for (let j = 0; j < q.length; j++) if (cellIndex(q[j].cell) === i) return true
      return false
    },
  }
  const holdFrame = { t: 0, own: ownCell, s: 0, walk: policy.walk, mayHold: false, loaded: false, frameEma: 0, coldM: Infinity }
  return {
    hold,
    body,
    get spentMs() { return spentMs },
    get bodyLastMs() { return body.last },
    get st() { return st },
    get loaded() { return loaded },
    get ready() { return ready },
    get budgetNow() { return budgetNow },
    get budgetMax() { return budgetMax },
    get streamMsMax() { return streamMsMax },
    get roadsReasked() { return roadsReasked },
    get enteredCold() { return enteredCold },
    entered,
    routeCellLive,
    get farFirst() { return farFirst },
    readyRule: rule,
    readyCount: counted,
    get holdLoadMs() { return holdLoadMs },
    set holdLoadMs(ms: number) { holdLoadMs = ms },
    markReady: () => {
      ready = true
      policy.restart()
    },
    noteFrame: (rawMs) => {
      frameEma += (Math.min(100, rawMs) - frameEma) * 0.05
    },
    noteBody: (ms) => body.note(ms),
    look: (t): HoldDecision => {
      // SL1 / E2: the route lookahead, whether the rider has to wait at a cell's edge, and the budget the stream gets this frame
      policy.look(pose, loaded || ready)
      ownCell = sameCell(ownCell, rider.x, rider.z)
      holdFrame.t = t
      holdFrame.own = ownCell
      holdFrame.s = pose.s
      holdFrame.mayHold = ready && !c.paused && !c.finished && !c.countdown && !c.boost
      holdFrame.loaded = loaded || ready
      holdFrame.frameEma = frameEma
      if (policy.nearestCold) holdFrame.coldM = policy.nearestCold(view)
      const hd = hold.update(holdFrame)
      // Failed road tiles of the route's own cells are asked again at once (the stream's 30 s rest is for the rest of the world)
      if (d.lookahead && ready && liveStore && t - roadsReaskLast > ROADS_REASK_EVERY_MS) {
        roadsReaskLast = t
        reaskRoads(ownCell, hold.ownKey)
        const w = policy.walk
        // entries are in route order (atM ascending): the lookahead's cells are a prefix
        if (w) for (let i = 0; i < w.entries.length && w.entries[i].atM <= w.aheadM; i++) reaskRoads(w.entries[i].cell, w.keys[i])
      }
      return hd
    },
    idle: (t) => hold.idle(t),
    tick: (t: number, hd: HoldDecision, f: EngineFrame) => {
      const b = budgetIn
      // Preserve the full ramp for the next road, a missing neighbour or
      // any explicit load. Only spread surplus work across more frames.
      const background = d.backgroundMs !== undefined && ready && loaded && !b.fixed &&
        !hd.holding && hd.nearestCold > 650 && cells.coreLive() >= 9
      b.rampMs = background ? Math.min(hd.rampMs, d.backgroundMs!) : hd.rampMs
      b.holding = hd.holding
      b.boost = c.boost
      // The loader may time out before the full 3x3 is built. Keep the
      // completion count honest but stop spending loading-screen frames
      // once control has passed to the rider. Holds and boost still win.
      b.loaded = loaded || ready
      // A restrained first slice leaves time for shader and worker startup.
      // Preserve explicit loader rules, fixed benchmarks and urgent work.
      const paced = !b.fixed && !b.loaded && !b.holding && b.cpuScale === 1 && d.previewMs !== undefined
      const slice = paced ? (cells.coreLive() > 0 ? d.previewMs : d.firstCellMs) : undefined
      b.loadMs = b.loaded ? holdLoadMs : rule.loadMs ?? slice ?? 0
      b.bodyMs = body.ms
      b.nearestColdM = hd.nearestCold
      const budget = grantMs(b)
      const spent = (spentMs = cells.tick(budgetFor(b), b.loaded))
      if (b.loaded && !c.boost) {
        budgetNow = budget
        if (budget > budgetMax) budgetMax = budget
        if (spent > streamMsMax) streamMsMax = spent
      }
      if (!loaded && rule.count(view, counted).done >= counted.total) {
        loaded = true
        policy.restart()
      }
      farFirst = !loaded && rule.horizon === true && !horizon()
      const bld = cells.buildingNow()
      if (bld?.ring === 0 && bld.key !== buildingKey) startEdge.set(bld.key, hold.edges.has(bld.key) ? Math.max(0, Math.round(hold.edges.get(bld.key)!)) : -1)
      buildingKey = bld && bld.ring === 0 ? bld.key : null
      // The cell the rider is in now: was it R0 live when the rider got there? (the ready timeout lets a ride start with fewer than 9 cells live)
      if (ready) {
        const oc = (tickCell = sameCell(tickCell, rider.x, rider.z))
        const okey = keyOf(oc)
        if (okey !== ownKey) {
          if (ownKey !== '') {
            const cold = !routeCellLive(oc, t)
            if (cold) enteredCold++
            entered.push({ key: okey, cold, startedM: startEdge.get(okey) ?? null, s: Math.round(pose.s) })
            if (entered.length > 60) entered.shift()
          }
          ownKey = okey
        }
      }
      // Tiles warm early: every queued R0 cell (the route's next ones first) and the next prefetchR1 R1 cells (3; the plane's 10)
      // O5: one reused list and a field-by-field change test against the last list sent (the old loop joined the keys)
      const queued = cells.queued()
      // Before the first 3x3 stands the tiles are asked for as before (the next three): the loader waits for those nine
      const wide = d.lookahead && (loaded || ready)
      next.length = 0
      if (!wide) for (let i = 0; i < queued.length && i < 3; i++) next.push(queued[i])
      else {
        let r1n = 0
        for (let i = 0; i < queued.length; i++) {
          const w = queued[i]
          if (w.ring === 0) next.push(w)
          else if (r1n++ < prefetchR1) next.push(w)
          if (next.length >= PREFETCH_MAX) break
        }
        // The route beyond the lookahead: its tiles are asked for as R0 now (they may take a minute), the cells are built when they come into range
        let far = 0
        const w = policy.walk
        if (w) for (const e of w.entries) {
          if (e.atM <= w.aheadM) continue
          if (next.length >= PREFETCH_MAX || far++ >= PREFETCH_FAR) break
          const r = farPool[far - 1] ?? (farPool[far - 1] = { cell: e.cell, ring: 0 })
          r.cell = e.cell
          next.push(r)
        }
      }
      if (prefetchChanged()) d.prefetch(next)
      st = cells.stats()
      f.liveCore = st.liveCore
      f.building = st.building
    },
  }
}
