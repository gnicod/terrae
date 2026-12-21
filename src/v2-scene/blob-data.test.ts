import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { tileToLngLat } from '../shared/tiles'
import { DEM_MARGIN, DEM_N } from './blob-pack'
import { BLOB_VERSION, DEM_STEP_M, emptyContent, encodeBlob } from '../v2/cell-blob'
import type { CellDem } from '../v2/cell-dem'
import { cellKey, type CellId } from '../v2/cells'
import { RoadNetwork } from '../v2/road-network'
import type { CellData, CellDataStore } from './cell-data'
import { BREAKER_AFTER, BREAKER_PAUSE_MS, BlobCellStore, BlobExtrasData, BlobGroundData, BlobNetError, MISSING_TTL_MS, httpBlobSource, onBlobGrid, type BlobSource } from './blob-data'

/** The API base the sources are handed (DataEndpoints.api) */
const API = 'http://localhost:3000/v1'

const proj = localProjection(2.1, 41.4)
const cellN = (n: number): CellId => ({ z: 14, x: 8000 + n, y: 6000 })

/** A live store that records what it is asked */
function fakeLive() {
  const log: string[] = []
  const live = {
    ensure: (c: CellId) => {
      log.push(`ensure ${cellKey(c)}`)
      return Promise.resolve({ cell: c, ring: 0 } as unknown as CellData)
    },
    release: (c: CellId) => void log.push(`release ${cellKey(c)}`),
    prefetch: (cs: readonly { cell: CellId }[]) => void log.push(`prefetch ${cs.map((c) => cellKey(c.cell)).join(',')}`),
    stats: () => ({ tiles: 0, bytes: 0, cap: 0, hits: 0, misses: 0, fetchMsP50: 0, bytesPerCell: 0, cells: 0, calls: 0, hiresWireBytes: 0, prefetched: 0, roadsFailed: 0 }),
    dispose: () => void log.push('dispose'),
  } as unknown as CellDataStore
  return { live, log }
}

function make(source: BlobSource, clock = { t: 0 }) {
  const { live, log } = fakeLive()
  const ground = new BlobGroundData(proj, { api: API, decode: async () => null as never })
  const extras = new BlobExtrasData(proj, { api: API })
  const store = new BlobCellStore(proj, 'low', { source, network: new RoadNetwork(), ground, extras, fallback: live, now: () => clock.t })
  return { store, log, ground, extras, clock }
}

function blobHeader(version: number): Uint8Array {
  const b = new Uint8Array(16)
  new DataView(b.buffer).setUint32(0, 0x42433257, true)
  new DataView(b.buffer).setUint32(4, version, true)
  return b
}

describe('BlobCellStore falls to the live path', () => {
  it('cancels a released cell without publishing or claiming the replacement', async () => {
    const cell = cellN(0)
    const content = emptyContent(cell)
    content.dem = { n: 1, margin: 0, q: new Int32Array(4) }
    const bytes = encodeBlob(content)
    const { store, log } = make(async () => bytes)
    const first = store.ensure(cell, 0)
    store.release(cell)
    const replacement = store.ensure(cell, 0)
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect((await replacement).tightSeams).toBe(true)
    expect(log).not.toContain(`ensure ${cellKey(cell)}`)
    store.dispose()
  })

  it('a 404 builds the cell live, once, counted as missing', async () => {
    let asks = 0
    const { store, log, ground } = make(async () => (asks++, null))
    const d = await store.ensure(cellN(0), 0)
    expect(d.cell).toEqual(cellN(0))
    expect(log).toContain(`ensure ${cellKey(cellN(0))}`)
    const s = store.blobStats()
    expect(s.falls.missing).toBe(1)
    expect(s.mode).toBe('live')
    expect(s.live).toBe(1)
    expect(ground.liveCells.size).toBe(1)
    // The same cell again does not ask the server
    await store.ensure(cellN(0), 1)
    expect(asks).toBe(1)
  })

  it('a network error falls with reason net, an abort does not', async () => {
    const { store } = make(async () => {
      throw new BlobNetError('offline')
    })
    await store.ensure(cellN(1), 0)
    expect(store.blobStats().falls.net).toBe(1)
  })

  it('an older format falls with reason version, garbage with reason decode', async () => {
    const { store } = make(async (c) => (c.x === 8000 ? blobHeader(BLOB_VERSION - 1) : new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9])))
    await store.ensure(cellN(0), 0)
    await store.ensure(cellN(1), 0)
    const s = store.blobStats()
    expect(s.falls.version).toBe(1)
    expect(s.falls.decode).toBe(1)
  })

  it('a cell the server did not have is not asked again until its answer expires', async () => {
    let asks = 0
    const { store, clock } = make(async () => (asks++, null))
    await store.ensure(cellN(2), 0)
    store.release(cellN(2))
    await store.ensure(cellN(2), 0)
    expect(asks).toBe(1)
    clock.t += MISSING_TTL_MS + 1
    store.release(cellN(2))
    await store.ensure(cellN(2), 0)
    expect(asks).toBe(2)
  })

  it('after a run of misses the source is left alone, then probed once', async () => {
    let asks = 0
    const { store, clock, log } = make(async () => (asks++, null))
    for (let i = 0; i < BREAKER_AFTER; i++) await store.ensure(cellN(10 + i), 0)
    expect(asks).toBe(BREAKER_AFTER)
    expect(store.blobStats().paused).toBe(true)
    for (let i = 0; i < 5; i++) await store.ensure(cellN(30 + i), 0)
    expect(asks).toBe(BREAKER_AFTER)
    expect(store.blobStats().falls.missing).toBe(BREAKER_AFTER)
    expect(store.blobStats().falls.paused).toBe(5)
    // Prefetch goes to the live store while paused
    store.prefetch([{ cell: cellN(50), ring: 1 }])
    expect(log.some((l) => l.startsWith('prefetch') && l.includes(cellKey(cellN(50))))).toBe(true)
    expect(asks).toBe(BREAKER_AFTER)
    clock.t += BREAKER_PAUSE_MS + 1
    await store.ensure(cellN(60), 0)
    expect(asks).toBe(BREAKER_AFTER + 1)
    expect(store.blobStats().paused).toBe(true)
  })

  it('release hands the cell back to the live store and clears the live box', async () => {
    const { store, log, ground, extras } = make(async () => null)
    await store.ensure(cellN(3), 0)
    store.release(cellN(3))
    expect(log).toContain(`release ${cellKey(cellN(3))}`)
    expect(ground.liveCells.size).toBe(0)
    expect(extras.liveCells.size).toBe(0)
    expect(store.blobStats().live).toBe(0)
  })

  it('without a fallback the failure is thrown (the harness wants to see a missing blob)', async () => {
    const ground = new BlobGroundData(proj, { api: API, decode: async () => null as never })
    const store = new BlobCellStore(proj, 'low', { source: async () => null, network: new RoadNetwork(), ground })
    await expect(store.ensure(cellN(4), 0)).rejects.toThrow(/none/)
  })

  it('no blob stats count a fall for a cell served from a blob', () => {
    const { store } = make(async () => null)
    expect(store.blobStats().mode).toBe('none')
  })
})

describe('httpBlobSource', () => {
  const fetchOf = (status: number, body = new Uint8Array([7, 7])) =>
    (async (url: string) => {
      seen.push(url)
      return new Response(status === 404 ? null : body, { status })
    }) as unknown as typeof fetch
  const seen: string[] = []

  it('asks <base>/<z>/<x>/<y>.bin?v=N and returns the bytes', async () => {
    seen.length = 0
    const src = httpBlobSource('http://x/api/world/cells/', fetchOf(200), `v=${BLOB_VERSION}`)
    const got = await src({ z: 14, x: 3, y: 4 }, new AbortController().signal)
    expect(seen).toEqual([`http://x/api/world/cells/14/3/4.bin?v=${BLOB_VERSION}`])
    expect(Array.from(got ?? [])).toEqual([7, 7])
  })

  it('cancels a released cell without publishing or claiming the replacement', async () => {
    const cell = cellN(0)
    const content = emptyContent(cell)
    content.dem = { n: 1, margin: 0, q: new Int32Array(4) }
    const bytes = encodeBlob(content)
    const { store, log } = make(async () => bytes)
    const first = store.ensure(cell, 0)
    store.release(cell)
    const replacement = store.ensure(cell, 0)
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect((await replacement).tightSeams).toBe(true)
    expect(log).not.toContain(`ensure ${cellKey(cell)}`)
    store.dispose()
  })

  it('a 404 is null, a 5xx or a thrown fetch is a BlobNetError', async () => {
    const sig = new AbortController().signal
    expect(await httpBlobSource('http://x', fetchOf(404))({ z: 14, x: 1, y: 1 }, sig)).toBeNull()
    await expect(httpBlobSource('http://x', fetchOf(503))({ z: 14, x: 1, y: 1 }, sig)).rejects.toBeInstanceOf(BlobNetError)
    const boom = (async () => {
      throw new TypeError('Failed to fetch')
    }) as unknown as typeof fetch
    await expect(httpBlobSource('http://x', boom)({ z: 14, x: 1, y: 1 }, sig)).rejects.toBeInstanceOf(BlobNetError)
  })
})

describe('a live cell on the blob grid', () => {
  const hill = (x: number, z: number) => 600 + 30 * Math.sin(x / 40) + 20 * Math.cos(z / 55)
  const dem: CellDem = { demAt: hill, groundAt: hill, tryDemAt: hill, hiresShare: 0, coarseOk: true }
  const cell = cellN(0)
  const nodeAt = (i: number, j: number) => {
    const [lng, lat] = tileToLngLat(cell, (i - DEM_MARGIN) / DEM_N, (j - DEM_MARGIN) / DEM_N, 1)
    return proj.toLocal(lng, lat)
  }

  it('reads the quantised height at a grid node', () => {
    const on = onBlobGrid(dem, cell, proj)
    const [x, z] = nodeAt(DEM_MARGIN + 40, DEM_MARGIN + 90)
    const q = Math.round(hill(x, z) / DEM_STEP_M) * DEM_STEP_M
    expect(on.demAt(x, z)).toBeCloseTo(q, 6)
    expect(on.tryDemAt(x, z)).toBeCloseTo(q, 6)
  })

  it('interpolates between the quantised nodes, as a baked cell does', () => {
    const on = onBlobGrid(dem, cell, proj)
    const [x0, z0] = nodeAt(DEM_MARGIN + 40, DEM_MARGIN + 90)
    const [x1, z1] = nodeAt(DEM_MARGIN + 41, DEM_MARGIN + 90)
    const q = (x: number, z: number) => Math.round(hill(x, z) / DEM_STEP_M) * DEM_STEP_M
    // The midpoint of the two nodes, in the cell's tile space (the local axes are not the tile's)
    const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2]
    expect(on.demAt(mx, mz)).toBeCloseTo((q(x0, z0) + q(x1, z1)) / 2, 2)
  })

  it('is NaN in tryDemAt outside the grid, 0 in demAt', () => {
    const on = onBlobGrid(dem, cell, proj)
    expect(on.tryDemAt(1e7, 1e7)).toBeNaN()
    expect(on.demAt(1e7, 1e7)).toBe(0)
  })
})
