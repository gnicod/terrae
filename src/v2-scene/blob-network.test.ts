import { describe, expect, it } from 'vitest'
import { runSync } from '../shared/steps'
import { KIND_CODES, RoadNetwork, type NetCell, type NetWay, type SolvedWay } from '../v2/road-network'
import { HybridNetwork } from './blob-network'

function way(id: number, x0: number): NetWay {
  return { id, k: 'residential', ow: 0, roundabout: false, osm: [id * 10, id * 10 + 1, id * 10 + 2], x: Float64Array.from([x0, x0 + 40, x0 + 80]), z: Float64Array.from([0, 0, 0]) }
}

const flat = { tryDemAt: () => 100 }
const cellOf = (ways: NetWay[]): NetCell => ({ dem: flat, graph: { ways }, bounds: { minX: -500, minZ: -500, maxX: 500, maxZ: 500 } as never })

/** What a bake would hand over for a way */
function baked(a: NetWay): ReadonlyMap<number, SolvedWay> {
  const net = new RoadNetwork()
  net.smooth = false
  runSync(net.ensureProfilesSteps(cellOf([a])))
  const s = net.solvedOf(a.id)
  if (!s) throw new Error('not profiled')
  return new Map([[a.id, { raw: s.raw, y: s.pre.y, kind: s.pre.kind.map((k) => KIND_CODES.indexOf(k)), straight: s.pre.straight, dive: !!s.pre.dive }]])
}

describe('HybridNetwork', () => {
  it('eases an independently baked path to the established level of a junction', () => {
    const main = way(1, -40)
    const arm = { ...way(2, 0), k: 'path', osm: [11, 21, 22], x: [0, 0, 0], z: [0, 40, 80] }
    const net = new HybridNetwork()
    net.smooth = false
    net.loadSolved([main], baked(main), [[11, 100]])
    const blob = baked(arm)
    blob.get(2)!.y.fill(107.25)
    net.loadSolved([arm], blob, [[11, 107.25]])
    expect(net.heightAt(main.id, 40)).toBeCloseTo(100, 4)
    expect(net.heightAt(arm.id, 0)).toBeCloseTo(100, 4)
    expect(net.heightAt(arm.id, 4)).toBeCloseTo(100, 4)
    expect(net.heightAt(arm.id, 80)).toBeCloseTo(107.25, 4)
    expect(blob.get(2)!.y[0]).toBe(107.25)
  })

  it('rebuilds only incompatible ways on the cell DEM and keeps their neighbours solved', () => {
    const a = way(1, 0), b = way(2, 200), c = way(3, 300)
    const ways = [a, b, c]
    const solved = new Map([...baked(a), ...baked(b), ...baked(c)])
    const wrong = solved.get(b.id)!
    solved.set(b.id, { ...wrong, y: wrong.y.slice(1) })
    expect(() => new RoadNetwork().loadSolved(ways, solved, [])).toThrow(/profile samples/)
    const net = new HybridNetwork()
    expect(net.loadSolved(ways, solved, [])).toEqual([b.id])
    expect(net.blobWayCount).toBe(2)
    expect(net.profileOf(b.id)).toBeNull()
    const first = net.profileOf(a.id)
    const last = net.profileOf(c.id)
    runSync(net.ensureProfilesSteps({ ...cellOf(ways), dem: { tryDemAt: () => 110 } }))
    expect(net.heightAt(b.id, 40)).toBeCloseTo(110)
    expect(net.profileOf(a.id)).toBe(first)
    expect(net.profileOf(c.id)).toBe(last)
  })

  it('keeps the side road level when a live arm joins a baked through road', () => {
    const main = way(1, -40)
    const arm = { ...way(2, 0), osm: [11, 21, 22], x: [0, 0, 0], z: [0, 40, 80] }
    const net = new HybridNetwork()
    net.smooth = false
    net.loadSolved([main], baked(main), [[11, 100]])
    runSync(net.ensureProfilesSteps({ ...cellOf([main, arm]), dem: { tryDemAt: (_, z) => 100 + 0.06 * z } }))
    expect(net.heightAt(arm.id, 4)).toBeCloseTo(100, 4)
    expect(net.heightAt(arm.id, 12)).toBeCloseTo(100, 4)
    expect(net.heightAt(arm.id, 75)).toBeGreaterThan(103)
    expect(net.heightAt(main.id, 40)).toBeCloseTo(100, 4)
  })

  it('profiles the ways of a live cell after a blob cell was loaded', () => {
    const a = way(1, 0)
    const b = way(2, 200)
    const net = new HybridNetwork()
    net.smooth = false
    net.loadSolved([a], baked(a), [])
    expect(net.blobWayCount).toBe(1)
    expect(net.profileOf(1)).toBeTruthy()
    runSync(net.ensureProfilesSteps(cellOf([a, b])))
    expect(net.profileOf(2)).toBeTruthy()
  })

  it('the plain network stays frozen after loadSolved (why the hybrid exists)', () => {
    const a = way(1, 0)
    const b = way(2, 200)
    const net = new RoadNetwork()
    net.smooth = false
    net.loadSolved([a], baked(a), [])
    runSync(net.ensureProfilesSteps(cellOf([b])))
    expect(net.profileOf(2)).toBeNull()
  })

  it('a cell whose ways all came from blobs profiles nothing', () => {
    const a = way(1, 0)
    const net = new HybridNetwork()
    net.smooth = false
    net.loadSolved([a], baked(a), [])
    const v = net.version
    runSync(net.ensureProfilesSteps(cellOf([a])))
    expect(net.version).toBe(v)
  })
})
