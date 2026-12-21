import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { encodePolyline } from '../shared/zebras'
import { FAR_DEM_N, encodeFarBlob, type FarBlob } from '../v2/far-blob'
import { farCellOf } from '../v2/far-plan'
import { FarBlobs, decodePolyline, farBlobFetch, farBlobTiles, farTileOfQuery, builtBboxQuery, builtLineQuery } from './far-data'

const proj = localProjection(6.13, 45.9)
const cell = farCellOf({ z: 10, x: 529, y: 363 }, proj)

const blob = (): FarBlob => ({
  z: 10,
  x: 529,
  y: 363,
  dem: new Int16Array(FAR_DEM_N * FAR_DEM_N).fill(2400),
  built: { west: cell.west, north: cell.north, dLng: (cell.east - cell.west) / 4, dLat: (cell.north - cell.south) / 3, w: 4, h: 3, res: 150, heightUnitM: 0.5, frac: new Uint8Array([40, 12]), hgt: new Uint8Array([16, 12]) },
  land: { west: cell.west, north: cell.north, dLng: (cell.east - cell.west) / 8, dLat: (cell.north - cell.south) / 6, w: 8, h: 6, res: 40, rle: new Uint8Array([10, 48]) },
})

const source = (have: Record<string, FarBlob | Error | null>, asked: string[] = []) => async (c: { z: number; x: number; y: number }) => {
  const k = `${c.z}/${c.x}/${c.y}`
  asked.push(k)
  const v = have[k]
  if (v instanceof Error) throw v
  return v ? encodeFarBlob(v) : null
}

describe('farTileOfQuery', () => {
  it('finds the z10 tile of the box form and of the polyline form', () => {
    expect(farTileOfQuery(builtBboxQuery(cell))).toMatchObject({ z: 10, x: 529, y: 363 })
    expect(farTileOfQuery(builtLineQuery(cell))).toMatchObject({ z: 10, x: 529, y: 363 })
    expect(farTileOfQuery('res=150')).toBeNull()
  })

  it('decodes what encodePolyline wrote', () => {
    const pts: Array<[number, number]> = [[6.1, 45.9], [6.25, 46.01], [6.2, 45.95]]
    const back = decodePolyline(encodePolyline(pts))
    back.forEach((p, i) => {
      expect(p[0]).toBeCloseTo(pts[i][0], 5)
      expect(p[1]).toBeCloseTo(pts[i][1], 5)
    })
  })
})

describe('FarBlobs', () => {
  it('asks a cell once and keeps the blob', async () => {
    const asked: string[] = []
    const fb = new FarBlobs(source({ '10/529/363': blob() }, asked))
    const a = await fb.get({ z: 10, x: 529, y: 363 })
    const b = await fb.get({ z: 10, x: 529, y: 363 })
    expect(a).toBe(b)
    expect(asked).toEqual(['10/529/363'])
    expect(fb.stats).toMatchObject({ asked: 1, served: 1, missing: 0 })
  })

  it('answers null for a 404, a bad file and a network error, and counts each', async () => {
    const fb = new FarBlobs(async (c) => {
      if (c.x === 1) return null
      if (c.x === 2) return new Uint8Array(40)
      throw new Error('offline')
    })
    expect(await fb.get({ z: 10, x: 1, y: 1 })).toBeNull()
    expect(await fb.get({ z: 10, x: 2, y: 1 })).toBeNull()
    expect(await fb.get({ z: 10, x: 3, y: 1 })).toBeNull()
    expect(fb.stats).toMatchObject({ missing: 1, failed: 2, served: 0 })
  })

  it('asks a missing cell again only after the miss ages, and leaves the source alone after a run of misses (prod before the bake)', async () => {
    let t = 0
    const asked: string[] = []
    const fb = new FarBlobs(source({}, asked), () => t)
    await fb.get({ z: 10, x: 1, y: 1 })
    await fb.get({ z: 10, x: 1, y: 1 })
    expect(asked).toHaveLength(1)
    t = 130000
    await fb.get({ z: 10, x: 1, y: 1 })
    expect(asked).toHaveLength(2)
    for (let i = 2; i < 8; i++) await fb.get({ z: 10, x: i, y: 1 })
    const n = asked.length
    await fb.get({ z: 10, x: 99, y: 1 })
    expect(asked.length).toBe(n)
    t += 61000
    await fb.get({ z: 10, x: 99, y: 1 })
    expect(asked.length).toBe(n + 1)
  })

  it('does not take another zoom', async () => {
    const asked: string[] = []
    const fb = new FarBlobs(source({}, asked))
    expect(await fb.get({ z: 8, x: 1, y: 1 })).toBeNull()
    expect(asked).toHaveLength(0)
  })
})

describe('the far shims', () => {
  it('answers /built-up and /landcover of a baked cell from the blob, in the JSON the backend sends', async () => {
    const fb = new FarBlobs(source({ '10/529/363': blob() }))
    const real = (async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
    const f = farBlobFetch(fb, real)
    const built = await (await f(`http://x/v1/built-up?${builtLineQuery(cell)}`)).json()
    expect(built).toMatchObject({ v: 1, w: 4, h: 3, res: 150, heightUnitM: 0.5 })
    expect(atob(built.frac).length).toBe(2)
    const land = await (await f(`http://x/v1/landcover?bbox=${[cell.west, cell.south, cell.east, cell.north].join(',')}&res=40`)).json()
    expect(land).toMatchObject({ v: 1, w: 8, h: 6, res: 40 })
    expect(fb.stats).toMatchObject({ built: 1, land: 1 })
  })

  it('leaves a ask that straddles the z10 edge to the live path', async () => {
    const urls: string[] = []
    const real = (async (u: string) => {
      urls.push(u)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const f = farBlobFetch(new FarBlobs(source({ '10/529/363': blob() })), real)
    const wide = { ...cell, west: cell.west - 0.2, east: cell.east + 0.2 }
    await f(`http://x/v1/landcover?${new URLSearchParams({ bbox: [cell.west - 0.05, wide.south, cell.east + 0.05, wide.north].join(','), res: '40' })}`)
    expect(urls).toHaveLength(1)
  })

  it('passes every other ask, and a cell with no blob, to the real fetch', async () => {
    const urls: string[] = []
    const real = (async (u: string) => {
      urls.push(u)
      return new Response('{}', { status: 200 })
    }) as unknown as typeof fetch
    const fb = new FarBlobs(source({}))
    const f = farBlobFetch(fb, real)
    await f(`http://x/v1/built-up?${builtLineQuery(cell)}`)
    await f('http://x/v1/crops?bbox=1,2,3,4&res=40')
    await f('http://x/v1/world/roads?z=13')
    expect(urls).toHaveLength(3)
  })

  it('serves a z10 Terrarium tile from the blob and every other tile from the live fetcher', async () => {
    const live: string[] = []
    const fb = new FarBlobs(source({ '10/529/363': blob() }))
    const tiles = farBlobTiles(fb, async (k) => {
      live.push(`${k.z}/${k.x}/${k.y}`)
      return null
    })
    const px = await tiles({ z: 10, x: 529, y: 363 }, new AbortController().signal)
    expect(px).toHaveLength(FAR_DEM_N * FAR_DEM_N * 4)
    await tiles({ z: 10, x: 1, y: 1 }, new AbortController().signal)
    await tiles({ z: 8, x: 132, y: 90 }, new AbortController().signal)
    expect(live).toEqual(['10/1/1', '8/132/90'])
    expect(fb.stats.dem).toBe(1)
  })
})
