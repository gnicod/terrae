import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { roadsFetcher } from '../engine/roads-source'
import { createRegionalPacks } from './provider'
import { regionalReader, requestedTile, rangeSource } from './reader'
import { decodeTile, expandTile } from './codec'
import type { Region } from './regions'

const data = new Uint8Array(readFileSync(new URL('./__fixtures__/sample.pmtiles', import.meta.url)))
const sha256 = createHash('sha256').update(data).digest('hex')
const region: Region = {
  id: 'test', name: 'Test', bounds: [0, 0, 0.36, 0.36], file: 'test-' + sha256.slice(0, 16) + '.pmtiles',
  bytes: data.byteLength, sha256,
}
const manifest = { version: 1, regions: [region] }
const read = regionalReader(rangeSource({ ...region, blob: new Blob([data]) }))
const tile = { z: 13, x: 4098, y: 4095, layer: 'graph' } as const
const url = '/v1/world/roads?z=13&x=4098&y=4095'


const manifestUrl = 'https://example.test/tiles/manifest.json'

describe('World v2 synthetic PMTiles archive', () => {
  it('resolves cross-tile ways and preserves shared node IDs above 32 bits', async () => {
    const packs = createRegionalPacks({ installed: async () => [{ ...region, blob: new Blob([data]) }] })
    const fetchRoad = roadsFetcher('/v1', packs.worldFetch)
    for (const x of [4097, 4098, 4096]) {
      const graph = await fetchRoad(x, 4095)
      const way = graph!.ways.find(w => w.id === 5200000001)!
      expect(way).toMatchObject({ k: 'residential', name: 'Río', surface: 'asphalt', br: 1, ow: -1 })
      expect(way.n.map(i => graph!.ids[i])).toEqual([9100000001, 9100000002])
    }
    const other = vi.fn(async () => new Response(null, { status: 404 }))
    expect(await roadsFetcher('/v1', other)(4098, 4095)).toBeNull()
    expect(other).toHaveBeenCalledTimes(1)
  })

  it('preserves barriers, crossings, distant marks, empty tiles and missing coverage', async () => {
    expect(await read({ ...tile, layer: 'features' })).toMatchObject({ features: [
      { k: 'power_tower', p: [0.106, 0.024] }, { k: 'wall', l: [[0.012, 0.022], [0.106, 0.024]] },
    ] })
    expect(await read({ ...tile, layer: 'elements' })).toMatchObject({
      elements: [{ id: 9100000002, lon: 0.105, lat: 0.022, tags: { crossing: 'marked' } }],
    })
    expect(await read({ z: 10, x: 512, y: 511, layer: 'marks' })).toEqual({ marks: [{ k: 'p', p: [0.106, 0.024], h: 32 }] })
    expect(await read({ ...tile, x: 4100 })).toMatchObject({ graph: { ways: [] } })
    expect(await read({ ...tile, x: 4095 })).toBeUndefined()
  })

  it('rejects broken tiles and missing references instead of returning partial data', async () => {
    expect(() => decodeTile(new Uint8Array([82, 80, 1, 255]).buffer, 0, 0)).toThrow()
    await expect(expandTile({ graph: { ...tile, c: [], ids: [], ways: [] },
      refs: [{ tile: 4, road: true, id: 1 }], details: new Map() }, async () => undefined)).rejects.toThrow()
  })

  it('matches exact Terrae tile boxes at four decimals, never a corridor or an arbitrary box', () => {
    expect(requestedTile(url)).toEqual(tile)
    expect(requestedTile('/api/v1/world/extras?bbox=0.0879,0.0000,0.1318,0.0439')).toEqual({ ...tile, layer: 'features' })
    expect(requestedTile('/v1/pois/crossings?bbox=0.0879,0.0000,0.1318,0.0439')).toEqual({ ...tile, layer: 'elements' })
    expect(requestedTile('/v1/world/marks?bbox=0,0,0.3516,0.3516')).toEqual({ z: 10, x: 512, y: 511, layer: 'marks' })
    expect(requestedTile('/v1/world/extras?line=foo')).toBeUndefined()
    expect(requestedTile('/v1/pois/crossings?bbox=0,0,0.1,0.1')).toBeUndefined()
    expect(requestedTile('/v1/world/roads?z=13&x=9000&y=5')).toBeUndefined()
  })
})

describe('regional transport', () => {
  it('verifies a download before accepting it, then serves it without network access', async () => {
    const fetchImpl = vi.fn(async () => new Response(data))
    const online = createRegionalPacks({ manifest: manifestUrl, fetchImpl })
    const progress = vi.fn()
    const archive = await online.download(region, new AbortController().signal, progress)
    expect(progress).toHaveBeenLastCalledWith(1)
    await expect(online.download({ ...region, sha256: '0'.repeat(64) }, new AbortController().signal)).rejects.toThrow('Corrupt')
    fetchImpl.mockClear()
    const offline = createRegionalPacks({ manifest: manifestUrl, installed: async () => [archive], fetchImpl })
    const response = await offline.worldFetch(url)
    expect(response.headers.get('X-OSM-Source')).toBe('download')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('shares reads across layers, preserves covered empty tiles and falls back outside the region', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === manifestUrl) return Response.json(manifest)
      const range = new Headers(init?.headers).get('Range')!
      const [from, to] = range.slice(6).split('-').map(Number)
      return new Response(data.slice(from, to + 1), { status: 206 })
    })
    const fallback = vi.fn(async () => Response.json({ fallback: true }))
    const { worldFetch } = createRegionalPacks({ fetchImpl, manifest: manifestUrl, fallback })
    const [roads, extras] = await Promise.all([worldFetch(url), worldFetch('/v1/world/extras?bbox=0.0879,0,0.1318,0.0439')])
    expect(roads.headers.get('X-OSM-Source')).toBe('pmtiles')
    expect((await extras.json()).features).toHaveLength(2)
    expect(fetchImpl.mock.calls.filter(([path]) => path === manifestUrl)).toHaveLength(1)
    expect((await (await worldFetch(url.replace('4098', '4100'))).json()).graph.ways).toEqual([])
    expect(fallback).not.toHaveBeenCalled()
    await worldFetch(url.replace('4098', '8000'))
    await worldFetch(url, { method: 'POST' })
    await worldFetch('/v1/world/extras?line=here')
    expect(fallback).toHaveBeenCalledTimes(3)
  })

  it('falls back on blocked storage or ignored HTTP ranges, and backs off broken archives', async () => {
    const fetchImpl = vi.fn(async (path: RequestInfo | URL) =>
      path === manifestUrl ? Response.json(manifest) : new Response(data))
    const fallback = vi.fn(async () => new Response(null, { status: 204 }))
    const { worldFetch } = createRegionalPacks({
      manifest: manifestUrl, installed: async () => { throw new Error('Storage disabled') }, fetchImpl, fallback,
    })
    await worldFetch(url)
    await worldFetch(url)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(fallback).toHaveBeenCalledTimes(2)
  })

  it('cancels the waiting caller without cancelling a sibling or starting a fallback', async () => {
    const fallback = vi.fn(async () => new Response())
    const archive = { ...region, blob: new Blob([data]) }
    const { worldFetch } = createRegionalPacks({ installed: async () => [archive], fallback })
    const ctrl = new AbortController()
    const cancelled = worldFetch(url, { signal: ctrl.signal })
    const sibling = worldFetch(url)
    ctrl.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    expect((await sibling).headers.get('X-OSM-Source')).toBe('download')
    expect(fallback).not.toHaveBeenCalled()
  })
})
