// The ride's per-frame stats on the canvas (E3, out of create-world-v2's frame): what the stream, the far rings, the hold and
// the lookahead did this frame (data-cells-live, data-stream-budget, ...), and when the live set changed, the burst over the
// live cells: buildings, trees, life, fields, extras, structures, the rider cell's grant and where the built triangles go.
// The e2e specs, the harness and the review tool read these hooks; the strings are the old loop's, unchanged. Called by the
// engine right after the stream ticked and the live set was counted (GameHooks.streamed), before the LOD pass and the ledger.

import type { HudState } from '../engine/route-contracts'
import type { EngineFrame } from '../engine/engine'
import type { EngineStream } from '../engine/engine-stream'
import type { RouteStreamPolicy } from '../engine'
import type { Pose } from '../engine/vehicle'
import { cellKey, cellOf } from '../v2/cells'
import type { LocalProjection } from '../shared/projection'
import type { BudgetLedger, CellBudget } from '../v2/cell-budget'
import { bestOfThree, maxOf } from '../v2/best-of-three'
import type { Summit } from '../shared/life'
import type { CellData } from './cell-data'
import type { CellStreamStats } from './cell-stream'
import type { CellBuildingsInfo } from './cell-buildings'
import type { CellVegetationInfo } from './cell-vegetation'
import type { CellLifeInfo } from './cell-life'
import type { CellFieldsInfo } from './cell-fields'
import type { CellExtrasInfo } from './cell-extras'
import type { CellStructuresInfo } from './cell-structures'
import type { ExtrasData } from './extras-data'
import type { FarRings } from './far-rings'
import type { GroundData } from './ground-sources'
import type { LiveAccount, LiveGroup } from './engine-live'
import type { AttrSink } from '../engine/attr-sink'

export interface RideStatsDeps {
  setAttr(k: string, v: string): void
  /** The same hooks, formatted only on a change (the per-frame numbers) */
  attr: AttrSink
  acct: LiveAccount
  stream: EngineStream<CellStreamStats>
  cells: { readonly origin: string }
  policy: RouteStreamPolicy
  pose: Pose
  hud: HudState
  proj: LocalProjection
  far: FarRings
  sky: { banks(): number }
  look: { readonly season: string }
  cyclists: { isOn(): boolean; count(): number }
  traffic: { runs(): number }
  ground: GroundData
  /** Live cells whose ground colours are behind the look */
  staleCells(): number
  live: Map<string, CellData>
  liveGroups: Map<string, LiveGroup>
  extrasData: ExtrasData
  routeLife(): { summits: Summit[] }
  ledger: BudgetLedger
}

export function createRideStats(d: RideStatsDeps): (f: EngineFrame) => void {
  const { setAttr, acct, stream, cells, policy, pose, hud, proj, far, sky, look, cyclists, traffic, ground, live, liveGroups, extrasData, ledger } = d
  const { staleCells, routeLife, attr } = d
  const { num, fixed } = attr
  const hold = stream.hold
  return (f: EngineFrame) => {
    const st = stream.st
    const fs = far.statsNow()
    num('far-cells', fs.cells)
    setAttr('horizon', fs.horizon ? '1' : '0')
    num('far-calls', fs.calls)
    num('far-tris', fs.tris)
    num('far-drawn', far.drawnTris)
    num('far-draw-calls', far.drawnCalls)
    num('backdrop-banks', sky.banks())
    num('far-ms', fs.buildMs)
    num('recentres', fs.recentres)
    num('cells-live', st.liveCore)
    num('cells-all', st.live)
    num('cells-building', st.building)
    num('cell-ms', st.lastBuildMs)
    num('piece-ms', st.maxPieceMs)
    setAttr('piece-at', st.maxPieceAt)
    num('piece-ms-best', st.pieceBestMs)
    num('spare-slices', st.spareSlices)
    num('spare-max-ms', st.spareMaxMs)
    num('tick-p95', st.tickMs.p95)
    num('tick-p50', st.tickMs.p50)
    num('cells-built', st.built)
    setAttr('cell-origin', cells.origin)
    num('load-holds', hold.trk.holds)
    num('load-hold-ms', Math.round(hold.trk.holdMs))
    num('lookahead-m', Math.round(policy.walk.aheadM))
    num('ahead-cells', policy.ahead.length)
    num('stream-budget', Math.round(stream.budgetNow * 10) / 10)
    num('stream-budget-max', Math.round(stream.budgetMax * 10) / 10)
    num('stream-ms-max', Math.round(stream.streamMsMax * 10) / 10)
    num('entered-cold', stream.enteredCold)
    fixed('rider-km', pose.s / 1000, 2)
    // Ground look (J10): the season, the grids held (landcover/crops/forest/tint), the cells whose colours are behind
    setAttr('season', look.season)
    // Ambient cyclists (P5): on/off like v1 (off during a race) and how many are drawn
    setAttr('cyclists', cyclists.isOn() ? 'on' : 'off')
    num('cyclists-n', cyclists.count())
    {
      const lc = ground.landcover.heldCount
      const cr = ground.crops.heldCount
      const fo = ground.forest.heldCount
      const ti = ground.tint.heldCount
      if (attr.changed('ground-grids', lc, cr, fo, ti)) setAttr('ground-grids', `${lc}/${cr}/${fo}/${ti}`)
      num('ground-stale', staleCells())
    }
    if (f.liveChanged) {
      let share = 0
      let r0 = 0
      const ids = new Set<number>()
      for (const d of live.values()) {
        if (d.ring === 0) {
          share += d.dem.hiresShare
          r0++
        }
        for (const w of d.graph.ways) ids.add(w.id)
      }
      setAttr('dem-share', String(r0 ? +(share / r0).toFixed(2) : 0))
      setAttr('roads-ways', String(ids.size))
      let waterCells = 0
      for (const g of liveGroups.values()) if (g.group.userData.waterMesh) waterCells++
      setAttr('water-cells', String(waterCells))
      // Buildings (J9): what the R0 cells drew, and the clearance sweep over them (0 expected)
      let bCells = 0
      let checked = 0, badBuildings = 0
      const examples: string[] = []
      let houses = 0
      let churches = 0
      let landmarks = 0
      let pieces = 0
      let bTris = 0
      let clearance = 0
      let bMs = 0
      let bPiece = 0
      let bPieceAt = ''
      let bBy = ''
      const worst: string[] = []
      let bOwned = 0
      const bPieces: number[] = []
      const bDrop = { road: 0, water: 0, neighbour: 0, budget: 0 }
      const bNear = { windowed: 0, cut: 0 }
      for (const g of liveGroups.values()) {
        const b = g.group.userData.buildings as CellBuildingsInfo | undefined
        if (!b) continue
        bCells++
        bPieces.push(b.maxPieceMs)
        bOwned += b.owned
        bDrop.road += b.dropped.road
        bDrop.water += b.dropped.water
        bDrop.neighbour += b.dropped.neighbour
        bDrop.budget += b.dropped.budget
        bNear.windowed += b.nearWindowed ?? 0
        bNear.cut += b.nearCut ?? 0
        if (b.audit) {
          checked += b.audit.checked
          badBuildings += b.audit.bad
          if (examples.length < 4) examples.push(...b.audit.examples)
        }
        houses += b.houses
        churches += b.churches
        landmarks += b.landmarks
        pieces += b.pieces
        bTris += b.tris
        clearance += b.clearance.count
        for (const w of b.clearance.worst) if (worst.length < 4) worst.push(w)
        if (b.ms > bMs) bBy = JSON.stringify(b.by)
        bMs = Math.max(bMs, b.ms)
        if (b.maxPieceMs > bPiece) {
          bPiece = b.maxPieceMs
          bPieceAt = b.maxPieceAt
        }
      }
      setAttr('bld-checked', String(checked))
      setAttr('bld-bad', String(badBuildings))
      setAttr('bld-examples', examples.slice(0, 4).join(' | '))
      setAttr('bld-cells', String(bCells))
      setAttr('bld-houses', String(houses))
      setAttr('bld-churches', String(churches))
      setAttr('bld-landmarks', String(landmarks))
      setAttr('bld-pieces', String(pieces))
      setAttr('bld-tris', String(bTris))
      setAttr('bld-ms', bMs.toFixed(1))
      setAttr('bld-piece-ms', bPiece.toFixed(1))
      setAttr('bld-piece-ms-best', bestOfThree(bPieces, maxOf).toFixed(1))
      setAttr('bld-piece-at', bPieceAt)
      setAttr('bld-by', bBy)
      setAttr('clearance-worst', worst.join(' | '))
      setAttr('bld-owned', String(bOwned))
      setAttr('bld-near', `windowed=${bNear.windowed} cut=${bNear.cut}`)
      setAttr('bld-dropped', `road=${bDrop.road} water=${bDrop.water} neighbour=${bDrop.neighbour} budget=${bDrop.budget}`)
      // Trees (J11): full trees and cards over the live cells; their clearance sweep joins the buildings' count
      let treesFull = 0
      let treesCards = 0
      let treeTris = 0
      let treeCalls = 0
      let treeMs = 0
      let treeClear = 0
      let treePiece = 0
      let treePieceAt = ''
      const treePieces: number[] = []
      let treeViol = ''
      let treesRoute = 0
      const treeRej: Record<string, number> = {}
      for (const g of liveGroups.values()) {
        const tv = g.group.userData.trees as (CellVegetationInfo & { maxPieceMs: number }) | undefined
        if (!tv) continue
        treesFull += tv.full
        treesRoute += tv.route ?? 0
        for (const [k, v] of Object.entries(tv.rejected ?? {})) treeRej[k] = (treeRej[k] ?? 0) + v
        treesCards += tv.cards
        treeTris += tv.tris
        treeCalls += tv.calls
        treeMs = Math.max(treeMs, tv.ms)
        treeClear += tv.clearance.count
        treePieces.push(tv.maxPieceMs)
        if (tv.maxPieceMs >= treePiece) {
          treePiece = tv.maxPieceMs
          treePieceAt = (tv as { maxPieceAt?: string }).maxPieceAt ?? ''
        }
        if (tv.clearance.first) treeViol = tv.clearance.first
      }
      // Life (J11): animals, flock birds, smokes, perched birds and walkers over the live cells
      let lifeN = 0
      let lifeTris = 0
      let lifeMs = 0
      const lifeParts = { vergePlants: 0, regionalModels: 0, gardenWalls: 0, floweringHedges: 0, herds: 0, animals: 0, flocks: 0, smokes: 0, perched: 0, walkers: 0, spectators: 0, flags: 0, terraces: 0, laundry: 0 }
      const lifePieces: number[] = []
      for (const g of liveGroups.values()) {
        const lv = g.group.userData.life as (CellLifeInfo & { maxPieceMs: number }) | undefined
        if (!lv) continue
        lifeN += lv.total
        lifeTris += lv.tris
        lifeMs = Math.max(lifeMs, lv.ms)
        lifeParts.vergePlants += lv.vergePlants
        lifeParts.regionalModels += lv.regionalModels
        lifeParts.gardenWalls += lv.gardenWalls
        lifeParts.floweringHedges += lv.floweringHedges
        lifeParts.herds += lv.herds
        lifeParts.animals += lv.animals
        lifeParts.flocks += lv.flocks
        lifeParts.smokes += lv.smokes
        lifeParts.perched += lv.perched
        lifeParts.walkers += lv.walkers
        lifeParts.spectators += lv.spectators
        lifeParts.flags += lv.flags
        lifeParts.terraces += lv.terraces
        lifeParts.laundry += lv.laundry
        lifePieces.push(lv.maxPieceMs)
      }
      let fieldN = 0
      let fieldClear = 0
      let fieldTris = 0
      let fieldBy = { vines: 0, orchards: 0 }
      const fieldPieces: number[] = []
      for (const g of liveGroups.values()) {
        const fv = g.group.userData.fields as (CellFieldsInfo & { maxPieceMs: number }) | undefined
        if (!fv) continue
        fieldN += fv.vines + fv.orchards
        fieldClear += fv.clearance
        fieldTris += fv.tris
        fieldBy = { vines: fieldBy.vines + fv.vines, orchards: fieldBy.orchards + fv.orchards }
        fieldPieces.push(fv.maxPieceMs)
      }
      setAttr('fields', String(fieldN))
      setAttr('fields-by', `vines=${fieldBy.vines} orchards=${fieldBy.orchards}`)
      setAttr('fields-tris', String(fieldTris))
      setAttr('fields-piece-ms-best', bestOfThree(fieldPieces, maxOf).toFixed(1))
      treeClear += fieldClear
      setAttr('life', String(lifeN))
      setAttr('life-tris', String(lifeTris))
      setAttr('life-ms', lifeMs.toFixed(1))
      setAttr('life-piece-ms-best', bestOfThree(lifePieces, maxOf).toFixed(1))
      // P5: the climbs' tops the spectators line (km +rise), review and e2e
      setAttr('summits', routeLife().summits.map((x) => `${(x.s / 1000).toFixed(2)}+${Math.round(x.rise)}`).join(' '))
      setAttr('life-by', Object.entries(lifeParts).map(([k, v]) => `${k}=${v}`).join(' '))
      setAttr('traffic-runs', String(traffic.runs()))
      setAttr('trees', String(treesFull + treesCards))
      setAttr('trees-full', String(treesFull))
      setAttr('trees-lod-near', String(acct.treeLodNear))
      setAttr('cover-drawn', String(acct.coverDrawn))
      setAttr('bld-lod-extra', String(acct.bldLodExtra))
      setAttr('trees-route', String(treesRoute))
      setAttr('trees-rejected', Object.entries(treeRej).map(([k, v]) => `${k}=${v}`).join(' '))
      setAttr('trees-cards', String(treesCards))
      setAttr('trees-tris', String(treeTris))
      setAttr('trees-calls', String(treeCalls))
      setAttr('trees-ms', treeMs.toFixed(1))
      setAttr('trees-piece-ms', treePiece.toFixed(1))
      setAttr('trees-piece-at', treePieceAt)
      setAttr('trees-piece-ms-best', bestOfThree(treePieces, maxOf).toFixed(1))
      setAttr('trees-viol', treeViol)
      // Extras (J12): the rider's road furniture, rails, zebras and the OSM features over the live cells
      let xFeatures = 0
      let xRails = 0
      let xRailM = 0
      let xSleepers = 0
      let xPanels = 0
      let xCross = 0
      let xCrossFeed = 0
      let xPortals = 0
      let xBarrierM = 0
      let xPosts = 0
      let xSnowM = 0
      let xWallM = 0
      let xFillM = 0
      let xKerbM = 0
      let xNearF = 0
      let xTris = 0
      let xCalls = 0
      let xLate = 0
      let xSkipped = 0
      let xClear = 0
      const xWorst: string[] = []
      let xMs = 0
      const xPieces: number[] = []
      for (const g of liveGroups.values()) {
        const xv = g.group.userData.extras as (CellExtrasInfo & { maxPieceMs: number }) | undefined
        if (!xv) continue
        xFeatures += xv.features.drawn
        xRails += xv.rails.lines
        xRailM += xv.rails.metres
        xSleepers += xv.rails.sleepers
        xPanels += xv.rails.panels
        xCross += xv.zebras.matched
        xCrossFeed += xv.zebras.crossings
        xPortals += xv.edges.portals
        xBarrierM += xv.edges.barrierM
        xPosts += xv.edges.posts
        xSnowM += xv.edges.snowM
        xWallM += xv.edges.wallM
        xFillM += xv.edges.fillM
        xKerbM += xv.edges.kerbM
        xNearF += xv.features.near
        xTris += xv.tris
        xCalls += xv.calls
        xSkipped += xv.features.skipped
        xClear += xv.clearance
        for (const w of xv.worst) if (xWorst.length < 4) xWorst.push(w)
        xMs = Math.max(xMs, xv.ms + (xv.lateMs ?? 0))
        if (g.group.userData.lateExtras) xLate++
        xPieces.push(Math.max(xv.maxPieceMs, xv.lateMaxMs ?? 0))
      }
      const xs = extrasData.stats()
      setAttr('extras', String(xFeatures))
      setAttr('extras-late', String(xLate))
      setAttr('extras-tris', String(xTris))
      setAttr('extras-calls', String(xCalls))
      setAttr('extras-ms', xMs.toFixed(1))
      setAttr('extras-skipped', String(xSkipped))
      setAttr('extras-piece-ms-best', bestOfThree(xPieces, maxOf).toFixed(1))
      setAttr('extras-feed', JSON.stringify(xs.extras))
      setAttr('rails', String(xRails))
      setAttr('rail-m', String(Math.round(xRailM)))
      setAttr('rail-sleepers', String(xSleepers))
      setAttr('rail-panels', String(xPanels))
      setAttr('rail-signals', String(acct.railSignals))
      setAttr('crossings', String(xCross))
      setAttr('crossings-feed', String(xCrossFeed))
      setAttr('portals', String(xPortals))
      // P4: bridges and tunnel tubes of the live cells (triangles and counts), and whether the rider is in a tube
      {
        let sb = 0
        let st = 0
        let stM = 0
        let sTris = 0
        let sWant = 0
        let sSkip = 0
        let sMax = 0
        for (const g of liveGroups.values()) {
          const sv = g.group.userData.structures as CellStructuresInfo | undefined
          if (!sv) continue
          sb += sv.bridges
          st += sv.tubes
          stM += sv.tubeM
          sTris += sv.tris
          sWant += sv.want
          sSkip += sv.skipped
          sMax = Math.max(sMax, sv.tris)
        }
        setAttr('struct', `bridges=${sb} tubes=${st} tube-m=${Math.round(stM)} tris=${sTris} want=${sWant} skipped=${sSkip} max-cell=${sMax} in-tube=${hud.tunnel ? 1 : 0}`)
      }
      setAttr('road-furniture', `barrier-m=${xBarrierM} posts=${xPosts} snow-m=${xSnowM} wall-m=${xWallM} fill-m=${xFillM} kerb-m=${xKerbM} near-features=${xNearF}`)
      setAttr('clearance', String(clearance + treeClear + xClear))
      setAttr('extras-clearance-worst', xWorst.join(' | '))
      // The rider's cell: what the rule gave it and what it asked for
      const mine = liveGroups.get(cellKey(cellOf(hud.x, hud.z, proj)))?.group.userData.budget as CellBudget | undefined
      setAttr('cell-budget', mine ? `total=${mine.total} bld=${mine.mix.bld} trees=${mine.mix.trees} life=${mine.mix.life} fields=${mine.mix.fields} extras=${mine.mix.extras} cover=${mine.mix.cover ?? 0} want=${mine.want} pool=${mine.pool} dense=${mine.dense ? 1 : 0} cellfixed=${mine.fixed} planfixed=${mine.fixedEst} plantarget=${mine.targetEst} fixed=${Math.round(ledger.fixedTotal())} world=${Math.round(ledger.worldFixed())} target=${Math.round(ledger.target)} ceiling=${Math.round(ledger.ceiling)} cells=${ledger.size}` : 'off')
      setAttr('cell-plans', ledger.history.join(' | '))
      setAttr('tris-by', Object.entries(acct.parts).map(([k, v]) => `${k}=${Math.round(v)}`).join(' '))
      setAttr('tris-built', String(Math.round(acct.builtTotal)))
    }
  }
}
