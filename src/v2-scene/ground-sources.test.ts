import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { farCellOf } from '../v2/far-plan'
import { GroundData, groundBboxQuery, groundLineQuery, serpentine } from './ground-sources'

/** The API base the sources are handed (DataEndpoints.api) */
const API = 'http://localhost:3000/v1'

/** The backend's row-major RLE: value, then the run length as a little-endian varint */
function rle(cells: Uint8Array): string {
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
const mid = (): [number, number] => [(cell.west + cell.east) / 2, (cell.south + cell.north) / 2]

/** A landcover answer over the cell: 4 x 3 cells of one class */
const landcover = (cls: number) => ({
  v: 1,
  res: 40,
  west: cell.west,
  north: cell.north,
  dLng: (cell.east - cell.west) / 4,
  dLat: (cell.north - cell.south) / 3,
  w: 4,
  h: 3,
  rle: rle(new Uint8Array(12).fill(cls)),
})
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
const fast = { sleep: () => Promise.resolve() }

describe('ground sources by box', () => {
  it('asks the box form once per z10 cell and reads the class from it', async () => {
    const urls: string[] = []
    const data = new GroundData(proj, { api: API, ...fast, fetchImpl: ((u: string) => (urls.push(u), Promise.resolve(ok(landcover(10))))) as unknown as typeof fetch })
    await data.landcover.ensure([cell])
    await data.landcover.ensure([cell])
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('/landcover?bbox=')
    expect(urls[0]).toContain('res=40')
    const [lng, lat] = mid()
    const [x, z] = proj.toLocal(lng, lat)
    expect(data.landcoverAt(x, z)).toBe(10)
    expect(data.version).toBe(1)
  })

  it('goes on by the polyline form on a 404, for that cell and the next ones', async () => {
    const urls: string[] = []
    const other = farCellOf({ z: 10, x: 530, y: 363 }, proj)
    const data = new GroundData(proj, { api: API, ...fast, fetchImpl: ((u: string) => (urls.push(u), Promise.resolve(u.includes('bbox=') ? new Response('no', { status: 404 }) : ok(landcover(30))))) as unknown as typeof fetch })
    await data.landcover.ensure([cell])
    await data.landcover.ensure([other])
    expect(urls.map((u) => (u.includes('bbox=') ? 'bbox' : 'line'))).toEqual(['bbox', 'line', 'line'])
    expect(data.landcover.has(cell.key)).toBe(true)
    expect(data.landcover.stats().viaLine).toBe(2)
  })

  it('waits out a 429 by Retry-After and asks again', async () => {
    const slept: number[] = []
    let n = 0
    const data = new GroundData(proj, { api: API,
      sleep: (ms) => (slept.push(ms), Promise.resolve()),
      fetchImpl: (() => Promise.resolve(++n === 1 ? new Response('slow down', { status: 429, headers: { 'Retry-After': '7' } }) : ok(landcover(10)))) as unknown as typeof fetch,
    })
    await data.landcover.ensure([cell])
    expect(slept).toEqual([7000])
    expect(data.landcover.has(cell.key)).toBe(true)
    expect(data.landcover.stats().throttled).toBe(1)
  })

  it('does not mistake a 429 for an old backend: the box form stays', async () => {
    const urls: string[] = []
    let n = 0
    const data = new GroundData(proj, { api: API, ...fast, fetchImpl: ((u: string) => (urls.push(u), Promise.resolve(++n < 3 ? new Response('x', { status: 429 }) : ok(landcover(10))))) as unknown as typeof fetch })
    await data.landcover.ensure([cell])
    expect(urls.every((u) => u.includes('bbox='))).toBe(true)
    expect(urls).toHaveLength(3)
  })

  it('keeps a failed cell as no grid, and does not ask it again inside the cool-down', async () => {
    let t = 1000
    let asked = 0
    const data = new GroundData(proj, { api: API, ...fast, now: () => t, fetchImpl: (() => (asked++, Promise.resolve(new Response('bad', { status: 502 })))) as unknown as typeof fetch })
    await data.landcover.ensure([cell])
    await data.landcover.ensure([cell])
    expect(asked).toBe(1)
    expect(data.landcover.has(cell.key)).toBe(false)
    t += 25000
    await data.landcover.ensure([cell])
    expect(asked).toBe(2)
    expect(data.landcoverAt(0, 0)).toBe(0)
  })

  it('reads crops and forest through the class grids, and the leaf type from the forest class', async () => {
    const answer = (classes: string[]) => ({ ...landcover(1), classes, res: undefined })
    const data = new GroundData(proj, { api: API, ...fast, fetchImpl: ((u: string) => Promise.resolve(ok(u.includes('/crops') ? answer(['', 'wheat']) : answer(['', 'evergreen-needle'])))) as unknown as typeof fetch })
    await data.ensureNear(...cellBox())
    const [lng, lat] = mid()
    const [x, z] = proj.toLocal(lng, lat)
    expect(data.cropAt(x, z)).toBe('wheat')
    expect(data.leafAt(x, z)).toBe('needleleaved')
  })

  it('lists the z10 cells a box meets, nearest first', () => {
    const data = new GroundData(proj, { api: API, ...fast, fetchImpl: (() => Promise.reject(new Error('no'))) as unknown as typeof fetch })
    const cells = data.cellsOf(-100, -100, 100, 100)
    expect(cells.length).toBeGreaterThanOrEqual(1)
    expect(cells.length).toBeLessThanOrEqual(4)
    const wide = data.cellsOf(-30000, -30000, 30000, 30000)
    expect(wide.length).toBeGreaterThan(cells.length)
    expect(Math.hypot((wide[0].minX + wide[0].maxX) / 2, (wide[0].minZ + wide[0].maxZ) / 2)).toBeLessThanOrEqual(Math.hypot((wide[wide.length - 1].minX + wide[wide.length - 1].maxX) / 2, (wide[wide.length - 1].minZ + wide[wide.length - 1].maxZ) / 2))
  })

  it('forms the queries: a box in degrees, a serpentine whose corridor covers the cell', () => {
    const q = new URLSearchParams(groundBboxQuery('forest', cell))
    expect(q.get('res')).toBe('100')
    const [w, s, e, n] = q.get('bbox')!.split(',').map(Number)
    expect(e - w).toBeGreaterThan(0.3)
    expect(n).toBeGreaterThan(s)
    expect(new URLSearchParams(groundLineQuery('tint', cell)).get('res')).toBe('60')
    const line = serpentine(cell, 1000)
    const lats = line.map((p) => p[1])
    const m = 1000 / 110574
    expect(Math.min(...lats) - cell.south).toBeLessThanOrEqual(m)
    expect(cell.north - Math.max(...lats)).toBeLessThanOrEqual(m)
    const rows = [...new Set(lats)].sort((a, b) => a - b)
    for (let i = 1; i < rows.length; i++) expect(rows[i] - rows[i - 1]).toBeLessThanOrEqual((2 * 1000) / 110574 + 1e-9)
  })
})

function cellBox(): [number, number, number, number] {
  const [lng, lat] = mid()
  const [x, z] = proj.toLocal(lng, lat)
  return [x - 50, z - 50, x + 50, z + 50]
}
