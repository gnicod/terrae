import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createEngineLive, liveAccount, CALIBRATE_MIN_BUILT, OVER_CAP_OFF, type EngineLiveDeps, type LiveGroup } from './engine-live'
import type { CellId } from '../v2/cells'

const cell = (x: number): CellId => ({ z: 14, x, y: 0 })

function group(ud: Record<string, unknown>, ring: 0 | 1 = 0): LiveGroup {
  const g = new THREE.Group()
  Object.assign(g.userData, ud)
  return { cell: cell(0), ring, group: g }
}

function setup(near = false) {
  const acct = liveAccount()
  const liveGroups = new Map<string, LiveGroup>()
  const lanes: unknown[][] = []
  const lines: unknown[] = []
  const crossings: unknown[][] = []
  let replans = 0
  let settled = false
  const rebuilt: string[][] = []
  const ledger = {
    planOnce: true, visible: 0.5, cap: 1_000_000,
    calibrate: () => {},
    overspent: () => [] as string[],
  }
  let drawn = 0
  const d: EngineLiveDeps = {
    acct, liveGroups, camera: new THREE.PerspectiveCamera(),
    traffic: { setLanes: (l) => lanes.push(l), mesh: new THREE.Group() },
    trains: { setLines: (l) => lines.push(l), setCrossings: (c) => crossings.push(c) },
    far: { stats: () => ({ tris: 100 }) }, cyclists: { group: new THREE.Group() }, overlay: { group: new THREE.Group() },
    ledger: ledger as unknown as EngineLiveDeps['ledger'], budgetOn: true, drawnTris: () => drawn,
    cells: { replan: () => { replans++ }, settled: () => settled, rebuild: (k) => rebuilt.push([...k]) },
    dressingSpent: () => 0, riderNear: () => near, heals: new Map(),
  }
  return { live: createEngineLive(d), acct, liveGroups, lanes, lines, crossings, replans: () => replans, setSettled: (v: boolean) => { settled = v }, rebuilt, setDrawn: (n: number) => { drawn = n }, ledger }
}

describe('engine live set', () => {
  it('consumes lanes and rails once per live version, R0 lanes only', () => {
    const r = setup()
    r.liveGroups.set('a', group({ lanes: [1, 2] }))
    r.liveGroups.set('b', group({ lanes: [3] }, 1))
    r.live.consume(0)
    r.live.consume(0)
    expect(r.lanes).toEqual([[1, 2]])
    expect(r.lines).toHaveLength(1)
    r.live.consume(1)
    expect(r.lanes).toHaveLength(2)
  })

  it('counts the built triangles when the version changed, and says so', () => {
    const r = setup()
    r.liveGroups.set('a', group({ terrain: { tris: 1000 }, trees: { tris: 50 }, structures: { tris: 7 } }))
    expect(r.live.count(3)).toBe(true)
    expect(r.acct.parts).toMatchObject({ terrain: 1000, trees: 50, structures: 7, far: 100 })
    expect(Object.keys(r.acct.parts)).toEqual(['terrain', 'roads', 'water', 'bld', 'trees', 'life', 'fields', 'extras', 'cover', 'epic', 'structures', 'far', 'traffic', 'cyclists', 'overlay'])
    expect(r.acct.builtTotal).toBe(1157)
    expect(r.live.count(3)).toBe(false)
  })

  it('the ledger runs every 250 ms and latches over the cap until OVER_CAP_OFF of it', () => {
    const r = setup()
    r.acct.builtTotal = CALIBRATE_MIN_BUILT
    r.setDrawn(r.ledger.cap + 1)
    expect(r.live.ledger(100)).toBe(false)
    expect(r.live.ledger(300)).toBe(true)
    expect(r.acct.overCap).toBe(true)
    expect(r.replans()).toBe(1)
    expect(r.acct.driftPending).toBe(-1)
    expect(r.live.ledger(400)).toBe(false)
    r.setDrawn(r.ledger.cap * OVER_CAP_OFF - 1)
    expect(r.live.ledger(600)).toBe(true)
    expect(r.acct.overCap).toBe(false)
    expect(r.replans()).toBe(1)
  })

  it('replaces a moved road near the rider once while distant scenery streams', () => {
    const r = setup(true)
    const data = { movedNear: () => true }
    r.liveGroups.set('outer', group(data, 1))
    r.liveGroups.set('near', group(data))
    r.live.ledger(300)
    r.live.ledger(600)
    expect(r.rebuilt).toEqual([['near']])
    r.liveGroups.set('near', group(data))
    r.live.ledger(900)
    expect(r.rebuilt).toEqual([['near'], ['near']])
    const far = setup()
    far.liveGroups.set('distant', group(data))
    far.live.ledger(300)
    expect(far.rebuilt).toEqual([])
  })

  it('heals a drifting road under a settled stream, a few times at most', () => {
    const r = setup()
    r.setSettled(true)
    r.liveGroups.set('a', group({ roadDrift: () => 1 }))
    let t = 0
    for (let i = 0; i < 5; i++) r.live.ledger((t += 300))
    expect(r.rebuilt).toEqual([['a'], ['a'], ['a']])
    expect(r.acct.healed).toBe(3)
    expect(r.acct.driftPending).toBe(0)
  })

  it('slices seam checks and commits the same ordered batch only after the sweep', () => {
    const r = setup()
    r.setSettled(true)
    let checks = 0
    const keys = Array.from({ length: 49 }, (_, i) => String(i))
    for (const key of keys) r.liveGroups.set(key, group({ roadDrift: () => { checks++; return 1 }, waterStale: () => true }))
    expect(r.live.ledger(300)).toBe(true)
    expect(checks).toBeLessThanOrEqual(8)
    expect(r.rebuilt).toHaveLength(0)
    for (let t = 301; t < 355 && !r.rebuilt.length; t++) expect(r.live.ledger(t)).toBe(false)
    expect(checks).toBe(49)
    expect(r.rebuilt).toEqual([keys])
    expect(r.acct.healedWater).toBe(49)
  })

  it('drops pending repairs when streaming resumes or the live set changes', () => {
    for (const change of ['busy', 'replace']) {
      const r = setup()
      r.setSettled(true)
      r.live.consume(1)
      for (let i = 0; i < 12; i++) r.liveGroups.set(String(i), group({ roadDrift: () => 1, waterStale: () => true }))
      r.live.ledger(300)
      if (change === 'busy') r.setSettled(false)
      else r.live.consume(2)
      r.live.ledger(330)
      r.liveGroups.clear()
      r.setSettled(true)
      r.live.ledger(600)
      expect(r.rebuilt).toEqual([])
      expect(r.acct.healedWater).toBe(0)
    }
  })

  it('the facades share the reserve nearest first, ties in live order (the old filter + stable sort)', () => {
    const r = setup()
    const order: string[] = []
    const at = (name: string, x: number, z: number, lod = true) => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry())
      mesh.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, 0, z), 10)
      const ud: Record<string, unknown> = { buildingsMesh: mesh }
      if (lod) ud.bldLod = (_x: number, _z: number, left: number) => {
        order.push(`${name}@${left}`)
        return 100
      }
      r.liveGroups.set(name, group(ud))
    }
    at('far', 500, 0)
    at('tieA', 0, 100)
    at('none', 1, 1, false)
    at('near', 10, 0)
    at('tieB', 100, 0)
    r.liveGroups.set('nomesh', group({ bldLod: () => (order.push('nomesh'), 0) }))
    r.live.lod(0)
    const reserve = r.acct.bldLodExtra
    expect(order.map((o) => o.split('@')[0])).toEqual(['nomesh', 'near', 'tieA', 'tieB', 'far'])
    expect(reserve).toBe(400)
    order.length = 0
    r.liveGroups.delete('near')
    r.live.lod(200)
    expect(order.map((o) => o.split('@')[0])).toEqual(['nomesh', 'tieA', 'tieB', 'far'])
  })

  it('the LOD pass runs every 100 ms, the cover every 200 ms, at the camera', () => {
    const r = setup()
    const calls: string[] = []
    r.liveGroups.set('a', group({ treeLod: () => { calls.push('tree'); return 2 }, coverLod: () => { calls.push('cover'); return 5 } }))
    r.live.lod(0)
    r.live.lod(50)
    r.live.lod(150)
    expect(calls).toEqual(['tree', 'cover', 'tree'])
    expect(r.acct.treeLodNear).toBe(2)
    expect(r.acct.coverDrawn).toBe(5)
  })
})
