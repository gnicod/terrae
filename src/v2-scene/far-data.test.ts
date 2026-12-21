import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { farCellOf } from '../v2/far-plan'
import { BuiltUpCells, FarDem, builtBboxQuery, builtLineQuery } from './far-data'

/** The API base the sources are handed (DataEndpoints.api) */
const API = 'http://localhost:3000/v1'

function encodeRleForTest(cells: Uint8Array): string {
  const out: number[] = []
  let i = 0
  while (i < cells.length) {
    let j = i
    while (j < cells.length && cells[j] === cells[i]) j++
    out.push(cells[i])
    let len = j - i
    while (len >= 0x80) {
      out.push((len & 0x7f) | 0x80)
      len >>= 7
    }
    out.push(len)
    i = j
  }
  return btoa(String.fromCharCode(...out))
}

const proj = localProjection(6.13, 45.9)
const cell = farCellOf({ z: 10, x: 529, y: 363 }, proj)

/** A built-up answer of 4 x 3 cells, all 40 % built, 8 m tall */
const answer = () => ({
  v: 1,
  credit: 'x',
  res: 150,
  corridorM: 0,
  west: cell.west,
  north: cell.north,
  dLng: (cell.east - cell.west) / 4,
  dLat: (cell.north - cell.south) / 3,
  w: 4,
  h: 3,
  heightUnitM: 0.5,
  frac: encodeRleForTest(new Uint8Array(12).fill(40)),
  hgt: encodeRleForTest(new Uint8Array(12).fill(16)),
})

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
const sig = () => new AbortController().signal

describe('BuiltUpCells', () => {
  it('asks the box form first, one call per cell, and holds the grid', async () => {
    const urls: string[] = []
    const b = new BuiltUpCells(API, ((u: string) => {
      urls.push(u)
      return Promise.resolve(ok(answer()))
    }) as unknown as typeof fetch)
    await b.ensure([cell], sig())
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('/built-up?bbox=')
    expect(urls[0]).toContain('res=150')
    expect(b.grid(cell.key)?.w).toBe(4)
    await b.ensure([cell], sig())
    expect(urls).toHaveLength(1)
  })

  it('falls back to the polyline form on a 404 and stays on it', async () => {
    const urls: string[] = []
    const other = farCellOf({ z: 10, x: 530, y: 363 }, proj)
    const b = new BuiltUpCells(API, ((u: string) => {
      urls.push(u)
      return Promise.resolve(u.includes('bbox=') ? new Response('nope', { status: 404 }) : ok(answer()))
    }) as unknown as typeof fetch)
    await b.ensure([cell], sig())
    expect(urls.map((u) => (u.includes('bbox=') ? 'bbox' : 'line'))).toEqual(['bbox', 'line'])
    expect(b.grid(cell.key)).not.toBeNull()
    await b.ensure([other], sig())
    expect(urls.map((u) => (u.includes('bbox=') ? 'bbox' : 'line'))).toEqual(['bbox', 'line', 'line'])
    expect(b.stats().viaLine).toBe(2)
  })

  it('holds a failure as no grid (no cities there), not as an error', async () => {
    const b = new BuiltUpCells(API, (() => Promise.resolve(new Response('bad', { status: 502 }))) as unknown as typeof fetch)
    await b.ensure([cell], sig())
    expect(b.grid(cell.key)).toBeNull()
    expect(b.stats().failed).toBe(1)
  })

  it('does not keep what an aborted build asked', async () => {
    const ctrl = new AbortController()
    const b = new BuiltUpCells(API, (() => {
      ctrl.abort()
      return Promise.reject(new Error('aborted'))
    }) as unknown as typeof fetch)
    await b.ensure([cell], ctrl.signal)
    const urls: string[] = []
    const c = new BuiltUpCells(API, ((u: string) => (urls.push(u), Promise.resolve(ok(answer())))) as unknown as typeof fetch)
    await c.ensure([cell], sig())
    expect(urls).toHaveLength(1)
    // The aborted source asks again
    let asked = 0
    ;(b as unknown as { fetchImpl: unknown }).fetchImpl = () => (asked++, Promise.resolve(ok(answer())))
    await b.ensure([cell], sig())
    expect(asked).toBe(1)
  })

  it('forms the queries: a box in degrees, a U-shaped line around the cell', () => {
    const q = new URLSearchParams(builtBboxQuery(cell))
    const [w, s, e, n] = q.get('bbox')!.split(',').map(Number)
    expect(e).toBeGreaterThan(w)
    expect(n).toBeGreaterThan(s)
    expect(e - w).toBeGreaterThan(0.3)
    expect(new URLSearchParams(builtLineQuery(cell)).get('line')!.length).toBeGreaterThan(8)
  })
})

describe('FarDem', () => {
  const px = (v: number) => {
    // Terrarium: v metres -> R = (v + 32768) / 256
    const t = new Uint8ClampedArray(256 * 256 * 4)
    const m = Math.round((v + 32768) * 256)
    for (let i = 0; i < 256 * 256; i++) {
      t[4 * i] = Math.floor(m / 65536)
      t[4 * i + 1] = Math.floor(m / 256) % 256
      t[4 * i + 2] = m % 256
      t[4 * i + 3] = 255
    }
    return t
  }

  it('fetches a tile once, reads heights from it, drops the unwanted, and does not ask a failed tile again until dropped', async () => {
    const asked: string[] = []
    const fail = new Set(['10/1/1'])
    const dem = new FarDem(proj, async ({ z, x, y }) => {
      asked.push(`${z}/${x}/${y}`)
      return fail.has(`${z}/${x}/${y}`) ? null : px(1234)
    })
    const [lng, lat] = proj.toLngLat(0, 0)
    const n = 2 ** 10
    const tx = Math.floor(((lng + 180) / 360) * n)
    const r = (lat * Math.PI) / 180
    const ty = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
    const ids = [{ z: 10, x: tx, y: ty }, { z: 10, x: 1, y: 1 }]
    await dem.ensure(ids, new AbortController().signal)
    await dem.ensure(ids, new AbortController().signal)
    expect(asked.sort()).toEqual([`10/${tx}/${ty}`, '10/1/1'].sort())
    expect(dem.heightAt(0, 0, 10)).toBeCloseTo(1234, 1)
    expect(dem.heightAt(0, 0, 8)).toBeNull()
    dem.retain(new Set())
    expect(dem.heightAt(0, 0, 10)).toBeNull()
    expect(dem.stats().held).toBe(0)
    await dem.ensure(ids, new AbortController().signal)
    expect(asked.length).toBe(4)
  })
})
