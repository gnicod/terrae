import { describe, expect, it, vi } from 'vitest'
import { localProjection } from '../shared/projection'
import type { RoadsTile } from '../engine/roads-source'
import type { TilePixels } from '../engine/dem'
import { cellBounds, cellOf, type CellId } from '../v2/cells'
import { CellDataStore, ROADS_RETRY_MS, wayTouches, type CellDataFetchers } from './cell-data'

const proj = localProjection(6.13, 45.9)
const C = cellOf(0, 0, proj)
const px = (h: number): TilePixels => {
  const p = new Uint8ClampedArray(256 * 256 * 4)
  const v = h + 32768
  for (let i = 0; i < 256 * 256; i++) {
    p[i * 4] = Math.floor(v / 256)
    p[i * 4 + 1] = Math.floor(v) % 256
    p[i * 4 + 3] = 255
  }
  return p
}
const emptyMvt = () => ({ raster: new Uint8Array(0), buildings: [], waterways: [], lakes: [], roads: [], places: [], fields: [], meadows: [], brunnels: [], rails: [], churches: [], peaks: [] })

/** A road tile with one long east-west way through the middle of the cell's z13 tile, nodes 10 km apart in lng */
function roadsTile(x: number, y: number): RoadsTile {
  const [lng, lat] = proj.toLngLat(0, 0)
  const c = [Math.round((lng - 0.05) * 1e6), Math.round(lat * 1e6), Math.round((lng + 0.05) * 1e6), Math.round(lat * 1e6), Math.round(lng * 1e6), Math.round((lat + 0.2) * 1e6)]
  return { z: 13, x, y, ids: [111, 222, 333], c, ways: [{ id: 7, n: [0, 1], k: 'tertiary', name: 'Long' }, { id: 8, n: [2, 2], k: 'path' }] }
}

function fakes(over: Partial<CellDataFetchers> = {}) {
  const calls = { dem: 0, hires: 0, mvt: 0, roads: 0 }
  const fetchers: CellDataFetchers = {
    dem: async () => { calls.dem++; return px(100) },
    hires: async () => { calls.hires++; return { pixels: px(110), bytes: 1000 } },
    mvt: async () => { calls.mvt++; return emptyMvt() },
    roads: async (x, y) => { calls.roads++; return roadsTile(x, y) },
    ...over,
  }
  return { fetchers, calls }
}

describe('CellDataStore', () => {
  it('assembles dem (blended), mvt and the road slice with whole ways', async () => {
    const { fetchers } = fakes()
    const store = new CellDataStore(proj, 'medium', fetchers)
    const r0 = await store.ensure(C, 0)
    expect(r0.dem.hiresShare).toBe(1)
    const b = cellBounds(C, proj)
    expect(r0.dem.demAt((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2)).toBeCloseTo(110, 1)
    expect(r0.mvtOk).toBe(true)
    // The way is far longer than the cell: full geometry, OSM ids, not clipped. The nodeless-in-cell 8 (a point) is not touching
    const w = r0.graph.ways.find((x) => x.id === 7)!
    expect(w.osm).toEqual([111, 222])
    expect(w.x[1] - w.x[0]).toBeGreaterThan(5000)
    expect(wayTouches(w, b)).toBe(true)
    const r1 = await store.ensure({ z: 14, x: C.x, y: C.y }, 1)
    expect(r1.dem.hiresShare).toBe(0)
    store.dispose()
  })

  it('shares tiles between overlapping cells and counts a re-ensure as a hit', async () => {
    const { fetchers, calls } = fakes()
    const store = new CellDataStore(proj, 'medium', fetchers)
    await store.ensure(C, 1)
    const first = { ...calls }
    const m0 = store.stats().misses
    // The neighbour east shares the z13 DEM tile and the road tile (cells pair up in z13 tiles)
    const nb: CellId = { z: 14, x: C.x % 2 === 0 ? C.x + 1 : C.x - 1, y: C.y }
    await store.ensure(nb, 1)
    expect(calls.dem).toBeLessThan(first.dem * 2)
    expect(calls.mvt).toBe(first.mvt + 1)
    const h0 = store.stats().hits
    await store.ensure(C, 1)
    expect(store.stats().hits).toBeGreaterThan(h0)
    expect(store.stats().misses).toBeGreaterThanOrEqual(m0)
    expect(calls.mvt).toBe(first.mvt + 1)
    store.dispose()
  })

  it('pins claimed tiles, evicts released ones oldest first once over the cap', async () => {
    const { fetchers, calls } = fakes({ roads: async () => null })
    // 5 MiB cap; a cell here reads 1-4 Terrarium tiles of 256 KiB (60 m margin at a z13 corner: 4)
    const store = new CellDataStore(proj, 'medium', fetchers, { capBytes: 5 * 1024 * 1024 })
    const cell = (i: number): CellId => ({ z: 14, x: C.x + 8 * i, y: C.y })
    for (let i = 0; i < 6; i++) await store.ensure(cell(i), 1)
    const full = store.stats()
    // Every tile is claimed: nothing is evicted although the store is over the cap
    expect(full.bytes).toBeGreaterThan(5 * 1024 * 1024)
    store.release(cell(0))
    // Over the cap: the oldest unclaimed go first, until it fits
    const after0 = store.stats()
    expect(after0.bytes).toBeLessThanOrEqual(5 * 1024 * 1024)
    expect(after0.tiles).toBeLessThan(full.tiles)
    store.release(cell(1))
    const demCalls = calls.dem
    // Cell 1 is released but still cached (under the cap); cell 0 was evicted; cell 5 is claimed
    await store.ensure(cell(1), 1)
    await store.ensure(cell(5), 1)
    expect(calls.dem).toBe(demCalls)
    await store.ensure(cell(0), 1)
    expect(calls.dem).toBeGreaterThan(demCalls)
    store.dispose()
  })

  it('a roads tile that fails leaves the cell with terrain and no roads, is counted, and is asked again after a rest (J10b)', async () => {
    let fail = true
    const calls = { roads: 0 }
    const { fetchers } = fakes({ roads: async (x, y) => (calls.roads++, fail ? null : roadsTile(x, y)) })
    const store = new CellDataStore(proj, 'medium', fetchers)
    vi.useFakeTimers({ toFake: ['performance'] })
    try {
      const a = await store.ensure(C, 0)
      expect(a.graph.roadsOk).toBe(false)
      expect(a.graph.ways).toEqual([])
      const b = cellBounds(C, proj)
      expect(a.dem.demAt((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2)).toBeCloseTo(110, 1)
      expect(store.stats().roadsFailed).toBeGreaterThanOrEqual(1)
      const asked = calls.roads
      // Within the rest the held answer is reused; after it a cell that wants the tile asks again
      await store.ensure(C, 0)
      expect(calls.roads).toBe(asked)
      fail = false
      vi.advanceTimersByTime(ROADS_RETRY_MS + 1000)
      store.release(C)
      const c = await store.ensure(C, 0)
      expect(calls.roads).toBeGreaterThan(asked)
      expect(c.graph.roadsOk).toBe(true)
      expect(c.graph.ways.length).toBeGreaterThan(0)
      expect(store.stats().roadsFailed).toBe(0)
    } finally {
      vi.useRealTimers()
      store.dispose()
    }
  })

  it('prefetch warms tiles without claiming them', async () => {
    const { fetchers, calls } = fakes()
    const store = new CellDataStore(proj, 'medium', fetchers)
    store.prefetch([{ cell: C, ring: 1 }])
    await new Promise((r) => setTimeout(r, 20))
    expect(calls.mvt).toBe(1)
    expect(store.stats().cells).toBe(0)
    const m = store.stats().misses
    await store.ensure(C, 1)
    expect(calls.mvt).toBe(1)
    expect(store.stats().misses).toBe(m)
    store.dispose()
  })

  it('keeps giving hires after the wire counter passed the tier maxBytes, and survives failed tiles', async () => {
    const { fetchers } = fakes({ hires: async () => ({ pixels: px(110), bytes: 9 * 1024 * 1024 }) })
    const store = new CellDataStore(proj, 'low', fetchers)
    const first = await store.ensure(C, 0)
    expect(first.dem.hiresShare).toBe(1)
    expect(store.stats().hiresWireBytes).toBeGreaterThan(8 * 1024 * 1024)
    const next = await store.ensure({ z: 14, x: C.x + 20, y: C.y }, 0)
    expect(next.dem.hiresShare).toBe(1)
    store.dispose()
    const bad = fakes({ hires: async () => null, mvt: async () => null })
    const s2 = new CellDataStore(proj, 'low', bad.fetchers)
    const r = await s2.ensure(C, 0)
    expect(r.dem.hiresShare).toBe(0)
    expect(r.mvtOk).toBe(false)
    expect(Number.isFinite(r.dem.demAt(1, 1))).toBe(true)
    s2.dispose()
  })

  it('holds at most maxTiles hires tiles: an overflow evicts an unclaimed one, and refuses only when all are claimed', async () => {
    const { fetchers, calls } = fakes()
    const store = new CellDataStore(proj, 'low', fetchers)
    const cell = (i: number): CellId => ({ z: 14, x: C.x + i, y: C.y })
    for (let i = 0; i < 16; i++) expect((await store.ensure(cell(i), 0)).dem.hiresShare).toBe(1)
    const held = calls.hires
    expect(held).toBe(64)
    // All 64 are claimed: the 17th cell gets Terrarium only
    expect((await store.ensure(cell(16), 0)).dem.hiresShare).toBe(0)
    expect(calls.hires).toBe(held)
    // A released cell frees its tiles: the next cell evicts one of them and gets hires
    store.release(cell(0))
    expect((await store.ensure(cell(17), 0)).dem.hiresShare).toBeGreaterThan(0)
    expect(calls.hires).toBeGreaterThan(held)
    // Evicted tiles may be fetched again
    store.release(cell(1))
    store.release(cell(2))
    const again = await store.ensure(cell(0), 0)
    expect(again.dem.hiresShare).toBeGreaterThan(0)
    store.dispose()
  })

  it('can leave a ride while a background road retry has no waiting caller', async () => {
    const { fetchers } = fakes({ roads: async () => null })
    const store = new CellDataStore(proj, 'medium', fetchers)
    await store.ensure(C, 0)
    expect(store.reaskRoads(C, Infinity)).toBe('loading')
    store.dispose()
    // Let the pending retry finish. An unhandled rejection here fails the suite.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.reaskRoads(C)).toBe('none')
  })

  it('dispose aborts the fetches in flight', async () => {
    let signal: AbortSignal | null = null
    const { fetchers } = fakes({ dem: (_k, s) => { signal = s; return new Promise(() => {}) } })
    const store = new CellDataStore(proj, 'medium', fetchers)
    void store.ensure(C, 1).catch(() => {})
    await new Promise((r) => setTimeout(r, 5))
    store.dispose()
    expect((signal as AbortSignal | null)?.aborted).toBe(true)
    await expect(store.ensure(C, 1)).rejects.toThrow()
  })
})
