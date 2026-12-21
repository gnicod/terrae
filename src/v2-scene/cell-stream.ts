// World v2 cell stream (job J2): keeps the cells around the rider's position built. The plan
// (lib/world-v2/cell-plan.ts) says which cells are wanted in which ring; this class builds ONE cell
// at a time through an injected generator builder under a per-frame budget (Slicer), reveals a
// finished cell's meshes a few at a time (<= REVEAL_BYTES of GPU buffers per frame), and frees the
// cells that fell out of the keep set. A cell whose ring changes is rebuilt, and the old version
// stays drawn until the new one is fully revealed, then goes in that same frame: no hole.
// The tick/reveal/free pattern is world3d/world-stream.ts's, copied (it carries route dependencies).
import * as THREE from 'three'
import { Slicer, type Steps } from '../shared/steps'
import type { LocalProjection } from '../shared/projection'
import { cellBounds, cellDistance, cellFromKey, cellIndexOf, cellKey, type CellBounds, type CellId } from '../v2/cells'
import { BEHIND_COS, HEADING_BIAS, keptCells, requiredCells, R0_RADIUS, R1_RADIUS, type Ring, type RingedCell } from '../v2/cell-plan'
import { bestOfThree, maxOf } from '../v2/best-of-three'
import { TICK_WINDOW, WindowSummary, disposeGroup, objectBytes } from './cell-stream-util'

export { TICK_WINDOW, WindowSummary, disposeGroup, objectBytes }

/** GPU bytes of geometry revealed per frame */
export const REVEAL_BYTES = 1.5 * 1024 * 1024
/** Re-plan after the rider moved this far since the last plan, even inside one cell */
export const REPLAN_M = 120
/** ST1: plan again when the lead changes by this much, metres */
export const RELEAD_M = 400
/** ST1: or, with a lead, when the heading turns this much since the last plan (radians, 20 degrees) */
export const REHEAD_RAD = 0.35
/** A cell that fails to build twice is left out (until it leaves the keep set) */
const MAX_FAILURES = 2

export interface BuildCtx {
  proj: LocalProjection
  bounds: CellBounds
}

/**
 * Builds one cell. The group's children are the cell's meshes. Geometries are disposed with the cell;
 * a material is disposed with it unless `material.userData.shared` is true (the builder owns those)
 */
export type CellBuilder = (cell: CellId, ring: Ring, ctx: BuildCtx) => Steps<THREE.Group>

export interface CellStreamHooks {
  /** A build finished: the cell's whole group, before its meshes are revealed */
  onLive?: (cell: CellId, ring: Ring, group: THREE.Group) => void
  /** GP3: the cell's last meshes joined the scene and its old version (if any, `oldRing`) goes this frame */
  onSwap?: (cell: CellId, ring: Ring, group: THREE.Group, oldRing: Ring | null) => void
  /** A cell left the stream for good (out of the keep set, or a build nobody wants any more): drop what it claimed. Fires again harmlessly */
  onFree?: (cell: CellId) => void
  /**
   * May this R1 cell start building (J13 chore a)? R1 is optional: the far ground shows where an R1 cell is not built, so a world
   * already at its triangle cap does not grow the idle ring. A refused cell is left out until the next plan; settled() ignores it
   */
  admit?: (cell: CellId) => boolean
  /** J13b: may R0 cells the rider left stay R0 one ring out (the hysteresis slack)? Off over the cap: they go down to R1 */
  slack?: () => boolean
  /**
   * SL1: what the cell's data is doing. 'loading' = a tile it needs is on its way (building it now would park the one build slot
   * on the network, so the next cell goes first); 'idle' = nothing asked yet; 'ready' = everything is held. An R1 cell that is
   * not 'ready' waits while any R0 cell is queued, so its tiles never jump ahead of the route's
   */
  dataState?: (cell: CellId, ring: Ring) => 'ready' | 'loading' | 'idle'
}

/** E2: the ring plan's shape, from the stream policy (lib/world-engine StreamRings). E6: r0 0 (or nearDetail false) = no R0 cell */
export interface PlanRings {
  r0: number
  r1: number
  headingBias: number
  behindCos: number
  nearDetail?: boolean
  /** GS1: cell-plan PlanOpts.r0NearM (the plane's low band) */
  r0NearM?: number
}

const PLAN_RINGS: PlanRings = { r0: R0_RADIUS, r1: R1_RADIUS, headingBias: HEADING_BIAS, behindCos: BEHIND_COS }

export interface CellStreamStats {
  /** Cells drawn (revealed) in any ring */
  live: number
  liveR0: number
  /** Cells of the rider's own 3x3 that are drawn at R0 (9 at rest; R0 cells kept by the hysteresis slack are in liveR0 only) */
  liveCore: number
  liveR1: number
  /** Cells not finished: building + revealing + queued */
  building: number
  /** Main-thread ms of the last finished build */
  lastBuildMs: number
  /** Earlier build work on refreshes with no draw. The tick window only measures draw-frame work. */
  spareSlices: number
  spareMaxMs: number
  /** Whole CellStream.tick durations over the last 120 ticks */
  tickMs: { p50: number; p95: number; max: number }
  /** The same over ticks that did build or reveal work */
  busyMs: { p50: number; p95: number; max: number }
  built: number
  freed: number
  failed: number
  /** GPU bytes of the geometry in live cells */
  gpuBytes: number
  /** Longest piece (ms between two yields) any build ran, and what it was doing (stepLabel) */
  maxPieceMs: number
  maxPieceAt: string
  /** Best of three runs of the longest piece of each cell built (the gate reads this: one loaded stretch does not fail it) */
  pieceBestMs: number
}

interface Entry {
  cell: CellId
  ring: Ring
  group: THREE.Group
  bytes: number
}

interface Reveal {
  key: string
  cell: CellId
  ring: Ring
  group: THREE.Group
  items: THREE.Object3D[]
  bytes: number
}

const now = () => performance.now()

export class CellStream {
  private readonly entries = new Map<string, Entry>()
  private building: { key: string; cell: CellId; ring: Ring; slicer: Slicer<THREE.Group> } | null = null
  private advancedMs: number | null = null
  private prepared: THREE.Group | null = null
  private readonly buildingOut: { key: string; ring: Ring } = { key: '', ring: 0 }
  private reveals: Reveal[] = []
  private queue: RingedCell[] = []
  private want = new Map<string, Ring>()
  private rider = { x: 0, z: 0, heading: 0 }
  private planned: { x: number; z: number; key: string; ci: number } | null = null
  private dirty = true
  private disposed = false
  private readonly failures = new Map<string, number>()
  /** R1 cells the admit hook refused since the last plan */
  private readonly refused = new Set<string>()
  /** J13b: live cells to build again at their ring (re-planned by the ledger) */
  private readonly stale = new Set<string>()
  private readonly ticks: number[] = []
  private readonly busy: number[] = []
  private lastBuildMs = 0
  private maxPiece = { ms: 0, at: '' }
  /** The longest piece of each of the last cells built */
  private readonly cellPieces: number[] = []
  // O5: stats() fills one object (the frame reads it several times); the versions say when a window took a sample
  private ticksV = 0
  private busyV = 0
  private piecesV = 0
  private readonly tickSum = new WindowSummary()
  private readonly busySum = new WindowSummary()
  private readonly rounded = { lastBuild: NaN, maxPiece: NaN, piecesV: -1 }
  private readonly st: CellStreamStats = {
    spareSlices: 0, spareMaxMs: 0,
    live: 0, liveR0: 0, liveCore: 0, liveR1: 0, building: 0, lastBuildMs: 0, tickMs: this.tickSum.out, busyMs: this.busySum.out,
    built: 0, freed: 0, failed: 0, gpuBytes: 0, maxPieceMs: 0, maxPieceAt: '', pieceBestMs: 0,
  }
  private built = 0
  private freed = 0
  private failed = 0
  /** Key of the rider's cell at the last plan */
  origin = ''
  private center: CellId | null = null
  /** SL1: the cells the route enters next (R0, route order) and the route's cells beyond (R1); null = a free ride */
  private ahead: CellId[] | null = null
  private routeR1: CellId[] = []
  private aheadKey = ''
  /** ST1: the predicted path ahead, metres (0 = none), and the lead and heading of the last plan */
  private lead = 0
  private plannedLead = 0
  private plannedHeading = 0

  private readonly parent: THREE.Object3D
  private readonly proj: LocalProjection
  private readonly build: CellBuilder
  private readonly hooks: CellStreamHooks
  private rings: PlanRings

  constructor(parent: THREE.Object3D, proj: LocalProjection, build: CellBuilder, hooks: CellStreamHooks = {}, rings: PlanRings = PLAN_RINGS) {
    this.parent = parent
    this.proj = proj
    this.build = build
    this.hooks = hooks
    this.rings = rings
  }

  /** E6: the policy's rings now (the plane's change with its height band); a change plans again at the next tick */
  setRings(r: PlanRings): void {
    const o = this.rings
    if (r === o) return
    this.rings = r
    if (r.r0 !== o.r0 || r.r1 !== o.r1 || r.headingBias !== o.headingBias || r.behindCos !== o.behindCos || r.nearDetail !== o.nearDetail || r.r0NearM !== o.r0NearM) this.dirty = true
  }

  /** The R0 radius the plan uses: none without the near detail */
  private r0(): number {
    return this.rings.nearDetail === false ? 0 : this.rings.r0
  }

  /** A drawn cell of the centre's core: R0 within the R0 radius; with no R0 ring, any ring within one step (the plane's 3x3) */
  private inCore(e: Entry): boolean {
    if (!this.center) return false
    const r0 = this.r0()
    return r0 > 0 ? e.ring === 0 && cellDistance(e.cell, this.center) <= r0 : cellDistance(e.cell, this.center) <= 1
  }

  setRider(x: number, z: number, heading: number): void {
    const r = this.rider
    r.x = x
    r.z = z
    r.heading = heading
  }

  /** SL1: the route's next cells. Re-plans only when the list changes; null turns the lookahead off */
  setAhead(ahead: readonly CellId[] | null, routeR1: readonly CellId[] = []): void {
    const key = ahead ? ahead.map(cellKey).join(',') + '|' + routeR1.map(cellKey).join(',') : ''
    if (key === this.aheadKey && (ahead === null) === (this.ahead === null)) return
    this.aheadKey = key
    this.ahead = ahead ? [...ahead] : null
    this.routeR1 = [...routeR1]
    this.dirty = true
  }

  /** ST1: the path the vehicle will cover, metres along its heading (0 = none: the plain order). Plans again on a real change */
  setLead(m: number): void {
    const lead = m > 0 ? m : 0
    if (lead === this.lead) return
    if ((lead === 0) !== (this.lead === 0) || Math.abs(lead - this.plannedLead) > RELEAD_M) this.dirty = true
    this.lead = lead
  }

  /** Plan again at the next tick (the slack rule changed) */
  replan(): void {
    this.dirty = true
  }

  /** J13b: build these live cells again at their ring (their budget changed); the old meshes stay until the new ones swap in */
  rebuild(keys: readonly string[]): void {
    for (const k of keys) if (this.entries.has(k)) this.stale.add(k)
    if (keys.length) this.dirty = true
  }

  /** Cells queued to build, next first (not the one being built): what to prefetch */
  wanted(): RingedCell[] {
    return this.queue.slice()
  }

  /** wanted() without the copy (the engine's prefetch reads it in its tick) */
  queued(): readonly RingedCell[] {
    return this.queue
  }

  /** The cell being built right now (SL1: the harness and the stats read when a route cell's build starts); E4: one reused object, read it before the next call */
  buildingNow(): Readonly<{ key: string; ring: Ring }> | null {
    if (!this.building) return null
    this.buildingOut.key = this.building.key
    this.buildingOut.ring = this.building.ring
    return this.buildingOut
  }

  /** The ring a cell is drawn in, or null */
  ringOf(cell: CellId): Ring | null {
    return this.ringOfKey(cellKey(cell))
  }

  /** ringOf by the cell's key (the hold asks every frame and has the key already) */
  ringOfKey(key: string): Ring | null {
    return this.entries.get(key)?.ring ?? null
  }

  liveKeys(): string[] {
    return [...this.entries.keys()]
  }

  /** Every cell the rider's R0 wants is drawn at R0 (the world around the rider is complete) */
  settled(): boolean {
    if (this.planned === null || this.building || this.reveals.length || this.queue.length) return false
    for (const [k, ring] of this.want) if (!this.refused.has(k) && this.entries.get(k)?.ring !== ring && !(ring === 1 && this.entries.get(k)?.ring === 0)) return false
    return true
  }

  /** R0 cells within one step of the centre that are drawn (the rider's 3x3 when all nine; E6: any ring with no R0) */
  coreLive(): number {
    let core = 0
    for (const e of this.entries.values()) if (this.inCore(e)) core++
    return core
  }

  /** Borrow at most one slice from the next draw. Keep the group private
   * until the planner confirms it is still wanted on that draw. */
  advanceBuild(budgetMs: number): void {
    const job = this.building
    if (!job || this.dirty || this.advancedMs !== null || this.prepared || job.slicer.parked || !(budgetMs > 0)) return
    this.advancedMs = job.slicer.tick(budgetMs)
    this.st.spareSlices++
    this.st.spareMaxMs = Math.max(this.st.spareMaxMs, Math.round(this.advancedMs * 10) / 10)
  }

  /** Plan, build one cell under the budget, reveal; returns the ms spent */
  tick(budgetMs: number, record = true): number {
    if (this.disposed) return 0
    const t0 = now()
    this.planIfNeeded()
    const revealed = this.reveal()
    if (!this.building && this.reveals.length < 2) this.startNext()
    let worked = revealed
    const job = this.building
    const borrowed = this.advancedMs ?? 0
    this.advancedMs = null
    if (job) {
      const left = budgetMs - borrowed - (now() - t0)
      if (!this.prepared && left > 0 && (!borrowed || left >= 0.5)) {
        job.slicer.tick(left)
        worked = true
      }
      if (this.prepared) {
        const group = this.prepared
        this.prepared = null
        try {
          this.done(job.key, job.cell, job.ring, group, job.slicer.stats.totalMs)
        } catch (error: unknown) {
          this.failBuild(job.key, error)
        }
        worked = true
      }
    }
    const ms = now() - t0
    // The loading ticks (a bigger budget, before the rider's 3x3 stands) say nothing about the riding ones
    if (!record) return ms
    this.ticks.push(ms)
    this.ticksV++
    if (this.ticks.length > TICK_WINDOW) this.ticks.shift()
    if (worked) {
      this.busy.push(ms)
      this.busyV++
      if (this.busy.length > TICK_WINDOW) this.busy.shift()
    }
    return ms
  }

  /** The stream's numbers now, in one object the stream reuses (read the fields, copy to keep) */
  stats(): CellStreamStats {
    let r0 = 0
    let core = 0
    let gpu = 0
    for (const e of this.entries.values()) {
      if (e.ring === 0) r0++
      if (this.inCore(e)) core++
      gpu += e.bytes
    }
    const st = this.st
    const rd = this.rounded
    st.live = this.entries.size
    st.liveR0 = r0
    st.liveCore = core
    st.liveR1 = this.entries.size - r0
    st.building = (this.building ? 1 : 0) + this.reveals.length + this.queue.length
    if (this.lastBuildMs !== rd.lastBuild) st.lastBuildMs = +(rd.lastBuild = this.lastBuildMs).toFixed(1)
    this.tickSum.of(this.ticks, this.ticksV)
    this.busySum.of(this.busy, this.busyV)
    st.built = this.built
    st.freed = this.freed
    st.failed = this.failed
    st.gpuBytes = gpu
    if (this.maxPiece.ms !== rd.maxPiece) st.maxPieceMs = +(rd.maxPiece = this.maxPiece.ms).toFixed(2)
    st.maxPieceAt = this.maxPiece.at
    if (this.piecesV !== rd.piecesV) {
      rd.piecesV = this.piecesV
      st.pieceBestMs = +bestOfThree(this.cellPieces, maxOf).toFixed(2)
    }
    return st
  }

  private cancelBuild(): void {
    this.building?.slicer.cancel()
    this.building = null
    if (this.prepared) disposeGroup(this.prepared)
    this.prepared = null
  }

  dispose(): void {
    this.disposed = true
    this.cancelBuild()
    for (const r of this.reveals) disposeGroup(r.group)
    this.reveals = []
    for (const e of this.entries.values()) disposeGroup(e.group)
    this.entries.clear()
    this.queue = []
  }

  private planIfNeeded(): void {
    const { x, z, heading } = this.rider
    // E2: the cheap check first (the rider's cell and the distance); the plan is made only when it will be used.
    // E5: the cell as one integer (cellIndexOf), no CellId and no [lng, lat] pair every tick
    const ci = cellIndexOf(x, z, this.proj)
    const p = this.planned
    const moved = p ? Math.hypot(x - p.x, z - p.z) : Infinity
    // ST1: with a lead the plan also follows the heading (the path turns with it)
    const turned = this.lead > 0 && Math.abs(Math.atan2(Math.sin(heading - this.plannedHeading), Math.cos(heading - this.plannedHeading))) > REHEAD_RAD
    if (!this.dirty && p && ci === p.ci && moved < REPLAN_M && !turned) return
    const rg = this.rings
    this.plannedLead = this.lead
    this.plannedHeading = heading
    const base = { proj: this.proj, r0Radius: this.r0(), r1Radius: rg.r1, headingBias: rg.headingBias, behindCos: rg.behindCos, ...(this.lead > 0 ? { leadM: this.lead } : {}), ...(rg.r0NearM !== undefined ? { r0NearM: rg.r0NearM } : {}) }
    const req = requiredCells({ x, z }, heading, this.ahead ? { ...base, ahead: this.ahead, routeR1: this.routeR1 } : base)
    const key = cellKey(req.center)
    this.dirty = false
    this.planned = { x, z, key, ci }
    this.origin = key
    this.center = req.center
    // What stands now: drawn cells, and the ring a finished-but-unrevealed build will have
    const prev: RingedCell[] = [...this.entries.values()].map((e) => ({ cell: e.cell, ring: e.ring }))
    const kept = keptCells(prev, req, this.hooks.slack ? this.hooks.slack() : true)
    this.want = new Map(kept.map((k) => [cellKey(k.cell), k.ring]))
    this.refused.clear()
    // Free what left the keep set (and its failure count: a cell coming back gets a fresh try)
    for (const [k, e] of this.entries) {
      if (this.want.has(k)) continue
      disposeGroup(e.group)
      this.entries.delete(k)
      this.stale.delete(k)
      this.freed++
      this.hooks.onFree?.(e.cell)
    }
    for (const k of [...this.failures.keys()]) {
      if (this.want.has(k)) continue
      this.failures.delete(k)
      this.hooks.onFree?.(cellFromKey(k))
    }
    this.reveals = this.reveals.filter((r) => {
      if (this.want.has(r.key)) return true
      disposeGroup(r.group)
      this.hooks.onFree?.(r.cell)
      return false
    })
    if (this.building && this.want.get(this.building.key) !== this.building.ring) {
      const { key, cell } = this.building
      this.cancelBuild()
      if (!this.want.has(key)) this.hooks.onFree?.(cell)
    }
    // Build order: required order (R0 then R1, near and ahead first), then kept cells whose ring needs lowering
    const order: RingedCell[] = []
    const seen = new Set<string>()
    for (const { cell, ring } of req.order) {
      const k = cellKey(cell)
      seen.add(k)
      order.push({ cell, ring: this.want.get(k) ?? ring })
    }
    for (const kc of kept) if (!seen.has(cellKey(kc.cell))) order.push(kc)
    this.queue = order.filter((o) => {
      const k = cellKey(o.cell)
      if ((this.failures.get(k) ?? 0) >= MAX_FAILURES) return false
      if (this.building?.key === k && this.building.ring === o.ring) return false
      if (this.reveals.some((r) => r.key === k && r.ring === o.ring)) return false
      return this.entries.get(k)?.ring !== o.ring || this.stale.has(k)
    })
  }

  private startNext(): void {
    // R1 cells the budget does not admit are dropped from the queue (the next plan asks again), the first R0 or admitted one builds
    let next: RingedCell | undefined
    for (;;) {
      next = this.pickNext()
      if (next && next.ring === 1 && this.hooks.admit && !this.entries.has(cellKey(next.cell)) && !this.hooks.admit(next.cell)) {
        this.refused.add(cellKey(next.cell))
        continue
      }
      break
    }
    if (!next) return
    const key = cellKey(next.cell)
    const ctx: BuildCtx = { proj: this.proj, bounds: cellBounds(next.cell, this.proj) }
    const slicer: Slicer<THREE.Group> = new Slicer(this.build(next.cell, next.ring, ctx), (g) => {
      if (slicer.stats.maxMs > this.maxPiece.ms) this.maxPiece = { ms: slicer.stats.maxMs, at: slicer.stats.maxAt }
      this.cellPieces.push(slicer.stats.maxMs)
      this.piecesV++
      if (this.cellPieces.length > 30) this.cellPieces.shift()
      this.prepared = g
    }, (error) => this.failBuild(key, error))
    this.building = { key, cell: next.cell, ring: next.ring, slicer }
  }

  private failBuild(key: string, error: unknown): void {
    console.error('world-v2 cell', key, error)
    this.failures.set(key, (this.failures.get(key) ?? 0) + 1)
    this.failed++
    this.building = null
    this.dirty = true
  }

  /** The first queued cell that can build now: one whose tiles are on their way waits (its turn comes back), an R1 cell waits for the R0 ones */
  private pickNext(): RingedCell | undefined {
    const ds = this.hooks.dataState
    if (!ds) return this.queue.shift()
    const r0Left = this.queue.some((q) => q.ring === 0)
    for (let i = 0; i < this.queue.length; i++) {
      const q = this.queue[i]
      const st = ds(q.cell, q.ring)
      if (st === 'loading') continue
      if (q.ring === 1 && st === 'idle' && r0Left) continue
      return this.queue.splice(i, 1)[0]
    }
    return undefined
  }

  private done(key: string, cell: CellId, ring: Ring, group: THREE.Group, workMs: number): void {
    this.building = null
    this.lastBuildMs = workMs
    this.built++
    this.stale.delete(key)
    if (this.want.get(key) === undefined || this.disposed) {
      disposeGroup(group)
      this.hooks.onFree?.(cell)
      return
    }
    // The hook sees the whole cell, then its meshes go up a few per frame
    this.hooks.onLive?.(cell, ring, group)
    const items = [...group.children]
    for (const o of items) group.remove(o)
    this.parent.add(group)
    this.reveals.push({ key, cell, ring, group, items, bytes: 0 })
  }

  /** A finished cell's meshes join the scene up to REVEAL_BYTES per frame; the last ones swap out the old version in the same frame */
  private reveal(): boolean {
    const r = this.reveals[0]
    if (!r) return false
    let bytes = 0
    while (r.items.length && bytes < REVEAL_BYTES) {
      const o = r.items.shift()!
      const b = objectBytes(o)
      bytes += b
      r.bytes += b
      r.group.add(o)
    }
    if (!r.items.length) {
      this.reveals.shift()
      const old = this.entries.get(r.key)
      this.hooks.onSwap?.(r.cell, r.ring, r.group, old ? old.ring : null)
      if (old) disposeGroup(old.group)
      this.entries.set(r.key, { cell: r.cell, ring: r.ring, group: r.group, bytes: r.bytes })
    }
    return true
  }
}
