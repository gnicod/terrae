// The ride's slow telemetry on the canvas (E3, out of create-world-v2's frame): every ledger tick (250 ms) what the ledger
// decided, the data store, the blobs, the network, the route's match near the rider, the overlay and the soundscape; every
// frame the road probe's counts and the water; once per settled live set (dev) the road-above, junction and bend probes.
// The strings are the old loop's, unchanged (e2e specs, the harness and the review tool read them). Called by the engine
// after the LOD pass and the ledger, before the look and the render (GameHooks.beforeRender).

import type { HudState } from '../engine/route-contracts'
import type * as THREE from 'three'
import type { EngineFrame } from '../engine/engine'
import type { Pose } from '../engine/vehicle'
import { cellIndexOf, cellKeyOfIndex } from '../v2/cells'
import type { LocalProjection } from '../shared/projection'
import { gradeAt, tangentAt } from '../shared/route-track'
import type { BudgetLedger } from '../v2/cell-budget'
import { dietOff } from '../v2/diet'
import { bestOfThree, maxOf } from '../v2/best-of-three'
import type { BendStats } from '../v2/bend-probe'
import type { JunctionProbeResult } from '../v2/junction-probe'
import type { RoadProbeResult } from '../v2/road-probe'
import type { OverlayTrack } from '../v2/overlay-track'
import type { RouteScape } from '../v2/route-scape'
import type { DetailLevel } from '../shared/detail'
import type { CellData, CellDataStore } from './cell-data'
import type { CellWaterInfo } from './cell-builder'
import { FALL_REASONS, type BlobCellStore } from './blob-data'
import type { BakeTracker } from './blob-bake'
import type { FarBlobs } from './far-data'
import type { RouteOverlay } from './route-overlay'
import type { BiomeAir } from './biome-air'
import type { WaterRegistry } from '../v2/water-registry'
import type { LiveAccount, LiveGroup } from './engine-live'
import { facadeTally, type FacadeInfo } from './facade'
import type { AttrSink } from '../engine/attr-sink'

export interface RideTelemetryDeps {
  /** E8e: the dev hooks are on (EngineDebug.hooks): the review hooks (car heights, render stats, the under-road count) */
  dev?: boolean
  setAttr(k: string, v: string): void
  /** The same hooks, formatted only on a change (the per-frame numbers) */
  attr: AttrSink
  acct: LiveAccount
  ledger: BudgetLedger
  det(): DetailLevel
  store: CellDataStore
  blobStore: BlobCellStore | null
  farBlobs: FarBlobs | null
  bake: BakeTracker | null
  traffic: { active(): number; within(p: THREE.Vector3, r: number): number; ridden(): number; lamps(): number }
  camera: THREE.Camera
  /** The road probe's and the cars' height counters (the frame's road probe and measureCarHeights write them) */
  probes: { readonly roadProbes: number; readonly roadBad: number; readonly roadBadAt: string; readonly seamMax: number; readonly trafficDyMax: number; readonly trafficDyN: number; readonly trafficDyRoad: number }
  measureCarHeights(): void
  renderStats(): unknown
  ot(): OverlayTrack
  overlay: RouteOverlay
  scape(): RouteScape
  live: Map<string, CellData>
  liveGroups: Map<string, LiveGroup>
  proj: LocalProjection
  pose: Pose
  hud: HudState
  cells: { settled(): boolean }
  liveVersion(): number
  /** The road-above probe runs by itself (dev, ?w3dautoprobe=off skips it) */
  autoProbe: boolean
  roadProbe(): RoadProbeResult
  junctionProbe(): JunctionProbeResult
  bends(): BendStats
  water: { registry: WaterRegistry; lastMs: number }
  air: BiomeAir
}

export function createRideTelemetry(d: RideTelemetryDeps): (f: EngineFrame) => void {
  const { setAttr, acct, ledger, store, blobStore, farBlobs, bake, traffic, camera, probes, overlay, live, proj, pose, hud, cells, liveGroups, air } = d
  const { measureCarHeights, renderStats, roadProbe, junctionProbe, bends, autoProbe, attr } = d
  const { num, fixed } = attr
  let roadAboveVersion = -1
  const waterPieces: number[] = []
  // The water classes of this frame (id, count; first seen first: the old object's order, the ids are names) and as last
  // written, with the beds; the pieces as last written
  const clsKeys: string[] = []
  const clsCounts: number[] = []
  let clsN = 0
  const sentKeys: string[] = []
  const sentCounts: number[] = []
  let sentBeds = -1
  const addClass = (k: string, v: number) => {
    for (let i = 0; i < clsN; i++) {
      if (clsKeys[i] === k) {
        clsCounts[i] += v
        return
      }
    }
    clsKeys[clsN] = k
    clsCounts[clsN++] = v
  }
  const clsChanged = (beds: number): boolean => {
    let same = beds === sentBeds && clsN === sentKeys.length
    for (let i = 0; same && i < clsN; i++) same = clsKeys[i] === sentKeys[i] && clsCounts[i] === sentCounts[i]
    if (same) return false
    sentBeds = beds
    sentKeys.length = sentCounts.length = clsN
    for (let i = 0; i < clsN; i++) {
      sentKeys[i] = clsKeys[i]
      sentCounts[i] = clsCounts[i]
    }
    return true
  }
  const lastPieces: number[] = []
  let piecesSeen = false
  const piecesChanged = (): boolean => {
    let same = piecesSeen && waterPieces.length === lastPieces.length
    for (let i = 0; same && i < waterPieces.length; i++) same = waterPieces[i] === lastPieces[i]
    if (same) return false
    piecesSeen = true
    lastPieces.length = 0
    for (const v of waterPieces) lastPieces.push(v)
    return true
  }
  let roadAboveAt = 0
  let facadeOnce = false
  return (f: EngineFrame) => {
    const t = f.t
    const ot = d.ot()
    if (f.ledgerTick) {
      const scape = d.scape()
      const det = d.det()
      const { driftPending, ledgerDrawn, replans, overCap, replansSettled, latchSettled, cutsNear, healed, healedWater } = acct
      setAttr('drift-pending', String(driftPending))
      setAttr('visible', ledger.visible.toFixed(2))
      setAttr('replans', `${replans} over=${overCap ? 1 : 0} settled=${replansSettled} latch=${latchSettled} near=${cutsNear} plan=${ledger.planOnce ? 'once' : 'cut'}`)
      setAttr('caps', `tier=${det.tier} cap=${ledger.cap} ceiling=${ledger.capCeiling} diet=${dietOff() ? 0 : 1} drawn=${Math.round(ledgerDrawn)}`)
      setAttr('heals', `${healed} water=${healedWater}`)
      { const c = ledger.categories(); setAttr('ledger-cats', `terrain=${c.terrain} lines=${c.lines} fixed=${c.fixed} world=${c.world} dressing=${Math.round(c.dressing)}`) }
      const ds = store.stats()
      setAttr('traffic', String(traffic.active()))
      setAttr('traffic-near', `${traffic.within(camera.position, 200)} ridden=${traffic.ridden()} lamps=${traffic.lamps().toFixed(2)}`)
      // O5: the review hooks below (car heights, the render stats' JSON, the under-road count) only with the dev hook on
      const dev = !!d.dev
      if (dev) measureCarHeights()
      setAttr('traffic-dy', `${probes.trafficDyMax.toFixed(3)} n=${probes.trafficDyN} profile=${probes.trafficDyRoad.toFixed(3)}`)
      setAttr('data-bytes', (ds.bytes / (1024 * 1024)).toFixed(1))
      setAttr('data-cap', String(Math.round(ds.cap / (1024 * 1024))))
      setAttr('fetch-p50', String(ds.fetchMsP50))
      setAttr('fetch-calls', String(ds.calls))
      setAttr('data-hits', `${ds.hits}/${ds.hits + ds.misses}`)
      setAttr('data-bytes-cell', String(Math.round(ds.bytesPerCell)))
      if (blobStore) {
        const bs = blobStore.blobStats()
        setAttr('world-cells', bs.mode)
        setAttr('world-cells-n', `${bs.blob}/${bs.live}`)
        setAttr('blob-falls', FALL_REASONS.map((r) => `${r}=${bs.falls[r]}`).join(' '))
        setAttr('blob-decode-ms', `${bs.decodeP50}/${bs.decodeP95}`)
        setAttr('blob-source', bs.paused ? 'paused' : 'on')
      }
      if (farBlobs) setAttr('far-blobs', `${farBlobs.stats.served}/${farBlobs.stats.asked} dem=${farBlobs.stats.dem} built=${farBlobs.stats.built} land=${farBlobs.stats.land}`)
      if (bake) setAttr('bake', bake.line())
      const ns = store.network.stats()
      setAttr('roads-failed', String(ds.roadsFailed))
      setAttr('ways-profiled', String(ns.waysProfiled))
      setAttr('nodes-solved', String(ns.nodesSolved))
      setAttr('profile-ms', String(ns.profileMs.p95))
      setAttr('profile-ms-best', String(ns.profileMs.best))
      setAttr('field-ms', String(ns.fieldMs))
      if (dev) setAttr('render-stats', JSON.stringify(renderStats()))
      const os = ot.stats()
      setAttr('route-matched', String(os.samples ? +(os.matched / os.samples).toFixed(3) : 0))
      if (dev) setAttr('route-under', String(ot.track.n ? Array.from(ot.drawn).reduce((n, d, i) => n + (ot.onRoad[i] && !d ? 1 : 0), 0) : 0))
      {
        let lo = -1
        let hi = -1
        for (let k = 0; k < ot.track.n; k++) if (ot.onRoad[k] && !ot.drawn[k]) {
          if (lo < 0) lo = k
          hi = k
        }
        setAttr('route-under-s', lo < 0 ? '' : `${Math.round(ot.track.s[lo])}-${Math.round(ot.track.s[hi])}`)
      }
      setAttr('route-onroad', String(os.samples ? +(os.onRoad / os.samples).toFixed(3) : 0))
      // J13b: the two above count the whole route, most of it not loaded yet (J13 read Tibidabo's 34 % as poor matching). These count
      // only the samples from 150 m behind the rider to 1 km ahead whose cell is live: matched, and riding a road (snapped)
      {
        const tr = ot.track
        const a = ot.matcher.indexAt(pose.s - 150)
        const b = Math.min(tr.n - 1, ot.matcher.indexAt(pose.s + 1000))
        let held = 0
        let matched = 0
        let snapped = 0
        // E5: the samples run through a few cells in order: the cell as one integer, its key and live flag once per run of samples
        let runCell = -1
        let runLive = false
        for (let k = a; k <= b; k++) {
          const ci = cellIndexOf(tr.x[k], tr.z[k], proj)
          if (ci !== runCell) {
            runCell = ci
            runLive = live.has(cellKeyOfIndex(ci))
          }
          if (!runLive) continue
          held++
          if (ot.matcher.wayId[k]) matched++
          if (ot.onRoad[k]) snapped++
        }
        setAttr('route-matched-near', String(held ? +(matched / held).toFixed(3) : 0))
        setAttr('route-snapped-near', String(held ? +(snapped / held).toFixed(3) : 0))
        setAttr('route-near-held', String(held))
      }
      setAttr('overlay-ms', String(+overlay.lastCut.ms.toFixed(2)))
      // P11: the soundscape bits under the rider (built 1, lake 2, sea 4, river 8, open 16, wood 32), the steps known and the last bake ms
      setAttr('scape', `${hud.scape} known ${scape.stats().known}/${scape.stats().steps} bake-ms ${scape.stats().lastMs.toFixed(2)}`)
      setAttr('route-road-m', String(overlay.lastRoad.metres))
      setAttr('route-road-runs', String(overlay.lastRoad.runs))
      setAttr('route-road-draped', `${overlay.lastRoad.draped}/${overlay.lastRoad.offSamples} max-level-lift ${overlay.lastRoad.maxLevelLift.toFixed(2)}`)
    }
    setAttr('road-ok', probes.roadProbes > 0 && probes.roadBad === 0 ? '1' : '0')
    num('road-bad', probes.roadBad)
    setAttr('road-bad-at', probes.roadBadAt)
    num('road-probes', probes.roadProbes)
    fixed('seam-max', probes.seamMax, 3)
    // J13: the road-above probe, once per settled live set (dev only; a probe walks every road of the nine cells)
    if (autoProbe && roadAboveVersion !== d.liveVersion() && cells.settled() && t - roadAboveAt > 1500) {
      roadAboveVersion = d.liveVersion()
      roadAboveAt = t
      const rp = roadProbe()
      const jp = junctionProbe()
      setAttr('junction-bad', String(jp.bad))
      setAttr('junctions', `${jp.junctions} T${jp.T} X${jp.X} worst-step ${jp.worstStep.toFixed(3)} unsolved-bad ${jp.unsolved} short ${jp.short} forks ${jp.forks} wider ${jp.wider} deck ${jp.deckJoins} abut ${jp.abut}/${jp.abutBad} rings ${jp.rings.rings} open ${jp.rings.open} slanted ${jp.rings.slanted} lumpy ${jp.rings.lumpy} noisland ${jp.rings.noIsland} medians ${jp.medians.medians} steep ${jp.medians.steep} bad-by ${Object.entries(jp.badBy).map(([k, v]) => `${k}:${v}`).join(',')}`)
      {
        // The rings nearest the route (x, z, radius, island radius, km along the route, distance from it)
        const tk = ot.track
        const near = jp.ringList.map((r) => {
          let best = Infinity
          let at = 0
          for (let i = 0; i < tk.n; i += 2) {
            const d = Math.hypot(tk.x[i] - r.x, tk.z[i] - r.z)
            if (d < best) {
              best = d
              at = i
            }
          }
          return { r, d: best, km: tk.s[at] / 1000 }
        })
        near.sort((p, q) => p.d - q.d)
        setAttr('rings-near-route', near.slice(0, 4).map((n) => `${Math.round(n.r.x)},${Math.round(n.r.z)} r${n.r.r.toFixed(0)} isl${n.r.island.toFixed(0)} km${n.km.toFixed(2)} d${n.d.toFixed(0)}`).join(' | '))
      }
      setAttr('rings-lumpy', jp.ringList.filter((r) => r.roundness > 0.45).map((r) => `${Math.round(r.x)},${Math.round(r.z)} r${r.r.toFixed(0)} round${r.roundness.toFixed(2)} closed${r.closed ? 1 : 0} ways${r.ways.join('/')}`).join(' | '))
      setAttr('junction-bad-at', jp.worst.slice(0, 10).map((h) => `${Math.round(h.x)},${Math.round(h.z)}:${h.kind} ${h.why.join('+')} step${h.step.toFixed(2)} gap${h.gap.toFixed(1)} ov${h.overlap.toFixed(1)} ${h.cls.join('>')} t0${h.t0.toFixed(1)} nd${h.nodeDiff.toFixed(2)} w${h.ways.join('/')} ramp${h.ramp.join(',')} k:${h.kinds}`).join(' | '))
      setAttr('road-above', String(rp.above))
      setAttr('road-floating', String(rp.floating))
      setAttr('road-above-pts', String(rp.points))
      setAttr('road-above-worst', rp.worstAbove.toFixed(2))
      const bs = bends()
      setAttr('road-bend-kinks', String(bs.kinks))
      setAttr('road-bend-max', bs.maxTurn.toFixed(3))
      // The rider's own heading and pitch along the whole overlay track: no step at a node (radians per metre ridden)
      const tr = ot.track
      let hMax = 0
      let pMax = 0
      let prevH = 0
      let prevP = 0
      let pAt = 0
      let hAt = 0
      for (let m = 0; m <= tr.total; m++) {
        const [tx, tz] = tangentAt(tr, m, 6)
        const hd = Math.atan2(tx, -tz)
        const pt = Math.atan(gradeAt(tr, m))
        if (m > 0) {
          let dh = Math.abs(hd - prevH)
          if (dh > Math.PI) dh = 2 * Math.PI - dh
          if (dh > hMax) {
            hMax = dh
            hAt = m
          }
          if (Math.abs(pt - prevP) > pMax) {
            pMax = Math.abs(pt - prevP)
            pAt = m
          }
        }
        prevH = hd
        prevP = pt
      }
      setAttr('rider-step-heading', hMax.toFixed(3))
      setAttr('rider-step-pitch', pMax.toFixed(3))
      setAttr('rider-step-at', `h@${hAt} p@${pAt} of ${Math.round(tr.total)}`)
    }
    const ws = d.water.registry.stats()
    num('water-bodies', ws.bodies)
    fixed('water-level-max-step', ws.maxStep, 2)
    num('water-conflicts', ws.conflicts)
    fixed('water-ms', d.water.lastMs, 1)
    {
      // S3: the sea colour the water takes now, the vertices carrying a shore reflection (band) and the beach strip quads of the live cells
      let band = 0
      let beach = 0
      for (const g of liveGroups.values()) {
        const p = (g.group.userData.water as CellWaterInfo | undefined)?.paint
        if (p) {
          band += p.band
          beach += p.beachQuads
        }
      }
      if (attr.changed('water2', air.state.sea.getHex(), air.state.seaAmt, band, beach)) setAttr('water2', `sea=#${air.state.sea.getHexString()}:${air.state.seaAmt.toFixed(2)} band=${band} beach=${beach}`)
    }
    // S4: the regional facades of the live cells (styles by id / houses in a core / roofs by kind), also sky.info().facade.
    // E4: summed again only when the live set changed (a cell's facades are written in its build, before it goes live)
    if (f.liveChanged || !facadeOnce) {
      facadeOnce = true
      setAttr('facade', facadeTally(Array.from(liveGroups.values(), (g) => (g.group.userData.buildings as { facade?: FacadeInfo } | undefined)?.facade)))
    }
    {
      // O5: reused lists, the strings made again only when the live cells' water changed
      waterPieces.length = 0
      let pieceMax = 0
      for (const g of liveGroups.values()) {
        const wi = g.group.userData.water as CellWaterInfo | undefined
        if (wi?.maxPieceMs !== undefined) {
          waterPieces.push(wi.maxPieceMs)
          pieceMax = Math.max(pieceMax, wi.maxPieceMs)
        }
      }
      num('water-piece-ms', pieceMax)
      // P9: the colour classes of the live cells' water, summed (class id:count, first seen first), and the dry beds
      clsN = 0
      let beds = 0
      for (const g of liveGroups.values()) {
        const wi = g.group.userData.water as CellWaterInfo | undefined
        const c = wi?.classes
        if (c) for (const k in c) addClass(k, c[k])
        beds += wi?.dryBeds ?? 0
      }
      if (clsChanged(beds)) {
        let line = ''
        for (let i = 0; i < clsN; i++) line += (i ? ' ' : '') + `${clsKeys[i]}:${clsCounts[i]}`
        setAttr('water-classes', line + ` beds:${beds}`)
      }
      if (piecesChanged()) setAttr('water-piece-ms-best', bestOfThree(waterPieces, maxOf).toFixed(1))
    }
  }
}
