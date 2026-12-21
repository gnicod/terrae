import { afterEach, expect, it, vi } from 'vitest'
import { localProjection } from '../shared/projection'
import { browserFetchers } from './cell-data-browser'

const tile = { z: 14, x: 8459, y: 5845 }
const template = 'https://example.test/vector/{z}/{x}/{y}.pbf'
const signal = new AbortController().signal
const open = (vectorTiles: string) => browserFetchers(localProjection(5.88795, 45.74409), {
  api: '', vectorTiles, staticBase: '', terrarium: '',
})
afterEach(() => vi.unstubAllGlobals())

it('uses a fixed XYZ source and reloads an empty cached body', async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response('')).mockResolvedValueOnce(new Response(new Uint8Array([8, 1])))
  vi.stubGlobal('fetch', request)
  const session = open(template)
  const data = await session.fetchers.mvt(tile, signal)
  expect(data).not.toBeNull()
  expect(request).toHaveBeenLastCalledWith('https://example.test/vector/14/8459/5845.pbf', expect.objectContaining({ cache: 'reload' }))
  session.dispose()
})

it('recovers after a transient TileJSON failure instead of caching null', async () => {
  const request = vi.fn().mockResolvedValueOnce(new Response(null, {status: 503}))
    .mockResolvedValueOnce(Response.json({ tiles: [template] })).mockResolvedValueOnce(new Response(new Uint8Array([8, 1])))
  vi.stubGlobal('fetch', request)
  const session = open('https://example.test/planet')
  expect(await session.fetchers.mvt(tile, signal)).not.toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
  session.dispose()
})
