import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { ExtrasData, EXTRAS_ZOOM, extraTouches } from './extras-data'

/** The API base the sources are handed (DataEndpoints.api) */
const API = 'http://localhost:3000/v1'

const proj = localProjection(6.13, 45.9)
const fast = { sleep: () => Promise.resolve() }
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
const extrasBody = (lng: number, lat: number, id = 'n1') => ({ v: 1, features: [{ k: 'wall', id, l: [[lng, lat], [lng + 0.0005, lat]], t: {} }, { k: 'memorial', id: id + 'm', p: [lng, lat], t: {} }] })
const crossBody = (lng: number, lat: number) => ({ elements: [{ type: 'node', lat, lon: lng, tags: { highway: 'crossing', crossing: 'zebra' } }, { type: 'node', lat, lon: lng, tags: { highway: 'crossing' } }] })

describe('extras data by tile (J12)', () => {
  it('asks the box form once per z13 tile, for extras and crossings, and reads features in session metres', async () => {
    const urls: string[] = []
    const f = ((u: string) => {
      urls.push(u)
      return Promise.resolve(ok(u.includes('/world/extras') ? extrasBody(6.13, 45.9) : crossBody(6.131, 45.901)))
    }) as unknown as typeof fetch
    const d = new ExtrasData(proj, { api: API, ...fast, fetchImpl: f })
    const cells = d.cellsOf(-50, -50, 50, 50)
    expect(cells[0].z).toBe(EXTRAS_ZOOM)
    await d.ensureNear(-50, -50, 50, 50)
    await d.ensureNear(-50, -50, 50, 50)
    expect(urls.length).toBe(cells.length * 2)
    expect(urls.every((u) => u.includes('bbox='))).toBe(true)
    const near = d.extrasIn(-50, -50, 50, 50)
    expect(near.map((e) => e.kind).sort()).toEqual(['memorial', 'wall'])
    expect(d.crossingsIn(-100, -200, 200, 100)).toHaveLength(1)
    expect(d.version).toBeGreaterThan(0)
    expect(d.settledNear(-50, -50, 50, 50)).toBe(true)
  })

  it('falls back to the polyline form on 404, never on 429, and waits the 429 out', async () => {
    const urls: string[] = []
    let n429 = 0
    const f = ((u: string) => {
      urls.push(u)
      if (u.includes('bbox=') && !u.includes('world/extras')) return Promise.resolve(new Response('', { status: 404 }))
      if (u.includes('bbox=') && n429++ < 2) return Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '1' } }))
      return Promise.resolve(ok(u.includes('/world/extras') ? extrasBody(6.13, 45.9) : crossBody(6.13, 45.9)))
    }) as unknown as typeof fetch
    const d = new ExtrasData(proj, { api: API, ...fast, fetchImpl: f })
    await d.ensureNear(-10, -10, 10, 10)
    expect(d.extras.stats().throttled).toBe(2)
    expect(urls.filter((u) => u.includes('/world/extras') && u.includes('line=')).length).toBe(0)
    expect(d.extras.has(d.cellsOf(-10, -10, 10, 10)[0].key)).toBe(true)
    expect(d.crossings.stats().viaLine).toBeGreaterThan(0)
    expect(urls.some((u) => u.includes('/pois/crossings?line='))).toBe(true)
  })

  it('a 4xx is final, a 500 cools down, and neither blocks the build', async () => {
    let calls = 0
    let clock = 0
    const d = new ExtrasData(proj, { api: API, ...fast, now: () => clock, fetchImpl: (() => (calls++, Promise.resolve(new Response('', { status: 500 })))) as unknown as typeof fetch })
    await d.ensureNear(-10, -10, 10, 10)
    const first = calls
    expect(d.settledNear(-10, -10, 10, 10)).toBe(true)
    await d.ensureNear(-10, -10, 10, 10)
    expect(calls).toBe(first)
    clock = 30000
    expect(d.settledNear(-10, -10, 10, 10)).toBe(false)
  })

  it('a line feature belongs to every box its bounds meet', () => {
    const e = { kind: 'wall' as const, id: 'w1', line: [[-5, 0], [15, 0]] as Array<[number, number]>, tags: {} }
    expect(extraTouches(e, 0, -5, 10, 5)).toBe(true)
    expect(extraTouches(e, 20, -5, 30, 5)).toBe(false)
  })
})
