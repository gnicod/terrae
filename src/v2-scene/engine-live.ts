// The live set's consumers in the engine's tick (E3, out of create-world-v2's frame): the cars' lanes, the chained rails
// and the level crossings when the live set changed; the built triangles counted by category (the ledger and the R1
// admit read the total); the 100 ms LOD pass (near trees, ground cover, Epic tufts, the windowed facades' reserve); and the
// 250 ms triangle ledger (calibration against the drawn count, the over-cap latch, the re-plan of overspent cells, the
// road-drift heals). It implements lib/world-engine's EngineLiveTick over v2's cell groups; the old loop's order inside
// each part is kept (byte-identical harness). The numbers the telemetry prints live on one LiveAccount.

import type * as THREE from 'three'
import type { CellId } from '../v2/cells'
import type { Ring } from '../v2/cell-plan'
import type { BudgetLedger } from '../v2/cell-budget'
import type { EngineLiveTick } from '../engine/engine'
import type { TrafficLane } from '../v2/traffic-runs'
import { chainRails, SAME_CROSSING_M } from '../shared/rails'
import type { CrossingSignal } from '../shared-scene/rail-scene'
import { BLD_LOD_RESERVE_TRIS } from './cell-buildings'
import type { CellBuildingsInfo } from './cell-buildings'
import type { CellStructuresInfo } from './cell-structures'
import type { CellTerrainInfo } from './cell-builder'
import { meshTris } from './tri-count'

/** Built triangles before the frustum ratio is trusted */
export const CALIBRATE_MIN_BUILT = 300_000
/** J13b: the slack comes back under this share of the drawn cap */
export const OVER_CAP_OFF = 0.85
/** J13b seams: a drawn road moved more than this under a live cell builds the cell again, at most MAX_HEALS times per stay */
export const DRIFT_TOL_M = 0.02
export const MAX_HEALS = 3
/** The LOD pass, ms; the ground cover within it */
const LOD_EVERY_MS = 100
const COVER_EVERY_MS = 200
const LEDGER_EVERY_MS = 250

export type LiveGroup = { cell: CellId; ring: Ring; group: THREE.Group }

/** What the live set's consumers counted: the telemetry and the probes read it, the stream's admit and slack too */
export interface LiveAccount {
  /** Built triangles of the live cells and the world's own (far, cars, cyclists, overlay) at the last count */
  builtTotal: number
  /** The last count by category, in print order */
  parts: Record<string, number>
  overCap: boolean
  replans: number
  settledOnce: boolean
  replansSettled: number
  latchSettled: number
  cutsNear: number
  healed: number
  healedWater: number
  /** The last ledger tick: the drawn count the ledger saw, the cells left drifting (-1: the stream is not settled) */
  ledgerDrawn: number
  driftPending: number
  railSignals: number
  treeLodNear: number
  coverDrawn: number
  bldLodExtra: number
}

export function liveAccount(): LiveAccount {
  return {
    builtTotal: 0, parts: {}, overCap: false, replans: 0, settledOnce: false, replansSettled: 0, latchSettled: 0, cutsNear: 0, healed: 0, healedWater: 0,
    ledgerDrawn: 0, driftPending: 0, railSignals: 0, treeLodNear: 0, coverDrawn: 0, bldLodExtra: 0,
  }
}

export interface EngineLiveDeps {
  acct: LiveAccount
  liveGroups: Map<string, LiveGroup>
  camera: THREE.Camera
  traffic: { setLanes(lanes: TrafficLane[]): void; mesh: THREE.Object3D }
  trains: { setLines(lines: ReturnType<typeof chainRails>): void; setCrossings(c: CrossingSignal[]): void }
  far: { stats(): { tris: number } }
  cyclists: { group: THREE.Object3D }
  overlay: { group: THREE.Object3D }
  ledger: BudgetLedger
  /** ?w3dbudget=off turns the ledger off */
  budgetOn: boolean
  /** The scene pass's drawn triangles of the last frame */
  drawnTris(): number
  cells: { replan(): void; settled(): boolean; rebuild(keys: readonly string[]): void }
  dressingSpent(key: string): number | undefined
  riderNear(key: string): boolean
  heals: Map<string, number>
}

export function createEngineLive(d: EngineLiveDeps): EngineLiveTick {
  const { acct, liveGroups, camera, traffic, trains, ledger, cells, heals } = d
  let trafficVersion = -1
  let trainsVersion = -1
  let hookVersion = -1
  let lodAt = -1e9
  let coverAt = -1e9
  const lods: LiveGroup[] = []
  const lodDist: number[] = []
  let ledgerAt = 0
  // A new river can invalidate the whole neighbourhood. Rechecking all 49
  // borders together took ~100 ms at Galibier. Carry one stable sweep across
  // frames, then submit the repairs together so the stream settles only once.
  let sweep: IterableIterator<[string, LiveGroup]> | undefined
  let drifted: string[] = []
  let water = 0
  // Distant cells can take minutes to settle. While streaming, prioritize
  // a changed road beside the rider. The previous mesh stays visible until
  // the replacement is ready, and is only ever queued once.
  const queued = new WeakSet<THREE.Group>()
  function repairNearby() {
    const { x, z } = camera.position
    for (const [key, g] of liveGroups) {
      if (g.ring !== 0 || queued.has(g.group) || (heals.get(key) ?? 0) >= MAX_HEALS) continue
      const moved = g.group.userData.movedNear as ((x: number, z: number) => boolean) | undefined
      if (!moved || !d.riderNear(key) || !moved(x, z)) continue
      queued.add(g.group)
      heals.set(key, (heals.get(key) ?? 0) + 1)
      acct.healed++
      cells.rebuild([key])
      break
    }
  }
  function checkSeams() {
    if (!cells.settled()) {
      repairNearby()
      sweep = undefined
      acct.driftPending = -1
      return
    }
    if (!sweep) {
      sweep = liveGroups.entries()
      drifted = []
      water = 0
    }
    const until = performance.now() + 1.5
    for (let i = 0; i < 8; i++) {
      const entry = sweep.next()
      if (entry.done) {
        sweep = undefined
        acct.driftPending = drifted.length
        if (drifted.length) {
          for (const k of drifted) heals.set(k, (heals.get(k) ?? 0) + 1)
          acct.healed += drifted.length
          acct.healedWater += water
          cells.rebuild(drifted)
        }
        return
      }
      const [k, g] = entry.value
      if ((heals.get(k) ?? 0) >= MAX_HEALS) continue
      const drift = g.group.userData.roadDrift as (() => number) | undefined
      if (drift && drift() > DRIFT_TOL_M) {
        drifted.push(k)
        if ((g.group.userData.waterStale as (() => boolean) | undefined)?.()) water++
      }
      if (performance.now() >= until) return
    }
  }

  return {
    consume: (liveVersion) => {
      if (trafficVersion !== liveVersion) {
        // The stream may have replaced a cell under the same key.
        sweep = undefined
        trafficVersion = liveVersion
        const lanes: TrafficLane[] = []
        for (const g of liveGroups.values()) if (g.ring === 0) lanes.push(...((g.group.userData.lanes as TrafficLane[] | undefined) ?? []))
        traffic.setLanes(lanes)
      }
      if (trainsVersion !== liveVersion) {
        trainsVersion = liveVersion
        const seen = new Map<string, Array<[number, number, number]>>()
        for (const g of liveGroups.values()) {
          const ps = g.group.userData.railPieces as Array<{ key: string; pts: Array<[number, number, number]> }> | undefined
          if (ps) for (const p of ps) seen.set(p.key, p.pts)
        }
        trains.setLines(chainRails([...seen.values()]))
        // P13a: the level-crossing signals of the live cells (one per SAME_CROSSING_M of the route: a cut line can show in two cells)
        const sigs = new Map<string, CrossingSignal>()
        for (const g of liveGroups.values()) for (const sg of (g.group.userData.railSignals as CrossingSignal[] | undefined) ?? []) sigs.set(sg.key, sg)
        const kept: CrossingSignal[] = []
        for (const sg of [...sigs.values()].sort((p, q) => p.s - q.s)) if (!kept.some((k) => Math.abs(k.s - sg.s) < SAME_CROSSING_M)) kept.push(sg)
        trains.setCrossings(kept)
        acct.railSignals = kept.length
      }
    },
    // Where the triangles go (J11b): BUILT triangles of the live cells by category (the frame's `tris` is what the
    // frustum let through, so it is lower); the far rings, the overlay and the cars are the world's own
    count: (liveVersion) => {
      if (hookVersion === liveVersion) return false
      hookVersion = liveVersion
      const by = { terrain: 0, roads: 0, water: 0, bld: 0, trees: 0, life: 0, fields: 0, extras: 0, cover: 0, epic: 0, structures: 0 }
      for (const g of liveGroups.values()) {
        const u = g.group.userData
        by.structures += (u.structures as CellStructuresInfo | undefined)?.tris ?? 0
        by.terrain += (u.terrain as CellTerrainInfo | undefined)?.tris ?? 0
        const rm = u.roads as THREE.Mesh | undefined
        if (rm) by.roads += meshTris(rm)
        by.water += (u.water as { tris?: number } | undefined)?.tris ?? 0
        by.bld += (u.buildings as CellBuildingsInfo | undefined)?.tris ?? 0
        by.trees += (u.trees as { tris?: number } | undefined)?.tris ?? 0
        by.life += (u.life as { tris?: number } | undefined)?.tris ?? 0
        by.fields += (u.fields as { tris?: number } | undefined)?.tris ?? 0
        by.extras += (u.extras as { tris?: number } | undefined)?.tris ?? 0
        by.cover += (u.cover as { tris?: number } | undefined)?.tris ?? 0
        by.epic += (u.epic as { tris?: number } | undefined)?.tris ?? 0
      }
      const parts = { ...by, far: d.far.stats().tris, traffic: meshTris(traffic.mesh), cyclists: meshTris(d.cyclists.group), overlay: meshTris(d.overlay.group) }
      acct.parts = parts
      acct.builtTotal = Object.values(parts).reduce((a, b) => a + b, 0)
      return true
    },
    // J13b pass 3: the full trees near the camera take their full geometry, the rest the far one (cell-trees LOD)
    // P16: every 100 ms (a rider at 15 m/s moves 1.5 m; the tree and facade fades are metre-driven, so they step by under a tenth)
    lod: (t) => {
      if (!(t - lodAt > LOD_EVERY_MS)) return
      lodAt = t
      const cx = camera.position.x
      const cz = camera.position.z
      let k = 0
      for (const g of liveGroups.values()) {
        const f = g.group.userData.treeLod as ((x: number, z: number) => number) | undefined
        if (f) k += f(cx, cz)
      }
      acct.treeLodNear = k
      // Ground cover (J13d phase 4): each sector draws the share its distance from the camera allows
      if (t - coverAt > COVER_EVERY_MS) {
        coverAt = t
        let cv = 0
        for (const g of liveGroups.values()) {
          const f = g.group.userData.coverLod as ((x: number, z: number) => number) | undefined
          if (f) cv += f(cx, cz)
        }
        acct.coverDrawn = cv
      }
      // P13b: the Epic tufts' sectors draw the share their distance allows
      for (const g of liveGroups.values()) (g.group.userData.epicLod as ((x: number, z: number) => number) | undefined)?.(cx, cz)
      // The windowed facades near the camera share the world's reserve, the rider's cell first
      let left = BLD_LOD_RESERVE_TRIS
      // O5: a reused list, nearest first by a stable insertion sort (the old filter + sort's order, ties as they came)
      let n = 0
      for (const g of liveGroups.values()) {
        if (!g.group.userData.bldLod) continue
        const sp = (g.group.userData.buildingsMesh as THREE.Mesh | undefined)?.geometry.boundingSphere
        const dist = sp ? Math.hypot(sp.center.x - cx, sp.center.z - cz) : 0
        let i = n++
        while (i > 0 && lodDist[i - 1] > dist) {
          lods[i] = lods[i - 1]
          lodDist[i] = lodDist[i - 1]
          i--
        }
        lods[i] = g
        lodDist[i] = dist
      }
      for (let i = 0; i < n; i++) left -= (lods[i].group.userData.bldLod as (x: number, z: number, budget: number) => number)(cx, cz, left)
      lods.length = n
      acct.bldLodExtra = BLD_LOD_RESERVE_TRIS - left
    },
    ledger: (t) => {
      if (!(t - ledgerAt > LEDGER_EVERY_MS)) {
        if (sweep) checkSeams()
        return false
      }
      ledgerAt = t
      const budgetOn = d.budgetOn
      const builtTotal = acct.builtTotal
      // A half-built world is mostly in view: its ratio says nothing about the finished one
      // F4/F6: the landscape lines and the far smudges are in the frame's drawn count but in nobody's built account: the ledger sees the world without them
      let lineTris = 0
      // S2b: the lines are a priced ledger category (plan once): only the smudges stay outside the account
      if (budgetOn) for (const g of liveGroups.values()) lineTris += (ledger.planOnce ? 0 : ((g.group.userData.lines as { tris?: number } | undefined)?.tris ?? 0)) + ((g.group.userData.smudges as { tris?: number } | undefined)?.tris ?? 0)
      const ledgerDrawn = Math.max(0, d.drawnTris() - lineTris * ledger.visible)
      acct.ledgerDrawn = ledgerDrawn
      if (budgetOn && builtTotal >= CALIBRATE_MIN_BUILT) ledger.calibrate(ledgerDrawn, builtTotal)
      if (budgetOn && builtTotal >= CALIBRATE_MIN_BUILT) {
        const drawn = ledgerDrawn
        if (!acct.overCap && drawn > ledger.cap) {
          acct.overCap = true
          if (acct.settledOnce) acct.latchSettled++
          cells.replan()
        } else if (acct.overCap && drawn < ledger.cap * OVER_CAP_OFF) acct.overCap = false
        // Re-plan after calibration: the cells planned on the default frustum ratio that overspend the pool are built again
        // S2b: never a cell the rider is within POP_R_M of (plan once; ?w3dpop=off cuts them as before, counted in cutsNear)
        if (cells.settled()) {
          const again = ledger.overspent(d.dressingSpent, undefined, d.riderNear)
          if (again.length) {
            acct.replans += again.length
            if (acct.settledOnce) acct.replansSettled += again.length
            for (const k of again) if (d.riderNear(k)) acct.cutsNear++
            cells.rebuild(again)
          }
          acct.settledOnce = true
        }
      }
      checkSeams()
      return true
    },
  }
}
