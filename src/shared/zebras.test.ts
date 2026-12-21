import { describe, expect, it } from 'vitest'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from './projection'
import { buildTrack, trackFromLocal } from './route-track'
import { RouteIndex } from './route-index'
import { corridorLine, encodePolyline, MAX_LINE_POINTS, MAX_LINE_URL_CHARS, parseCrossings, stripeOffsets, STRIPE_GAP, STRIPE_W, thinLine, zebraSites } from './zebras'

function trackFrom(xz: Array<[number, number]>) {
  const proj = localProjection(6, 45)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 300, distance: d }
  })
  return buildTrack(pts, proj, { cornerM: 0, maxM: Infinity })!
}

describe('pedestrian crossings', () => {
  it('keeps only marked crossings from the answer', () => {
    const nodes = parseCrossings({ elements: [
      { type: 'node', lat: 45.1, lon: 6.01, tags: { highway: 'crossing', crossing: 'zebra' } },
      { type: 'node', lat: 45.1, lon: 6.02, tags: { highway: 'crossing', 'crossing:markings': 'zebra' } },
      { type: 'node', lat: 45.1, lon: 6.03, tags: { highway: 'crossing', crossing: 'unmarked' } },
      { type: 'node', lat: 45.1, lon: 6.04, tags: { highway: 'crossing', 'crossing:markings': 'no' } },
      { type: 'way', tags: { highway: 'crossing', crossing: 'zebra' } },
    ] })
    expect(nodes.map((n) => n.lng)).toEqual([6.01, 6.02])
    expect(parseCrossings(null)).toEqual([])
  })

  it('asks once for the whole route corridor, along the route thinned to a point every 200 m', () => {
    const pts = Array.from({ length: 1001 }, (_, i) => ({ lng: 6 + i * 1e-4, lat: 45, distance: i * 7.9 }))
    const line = thinLine(pts)
    expect(line.length).toBeGreaterThan(35)
    expect(line.length).toBeLessThan(45)
    expect(line[0]).toEqual([6, 45])
    expect(line[line.length - 1]).toEqual([6 + 1000e-4, 45])
  })

  it('puts a crossing on our road, on the side road it sits on, or nowhere (never an invented one)', () => {
    const track = trackFrom([[0, 0], [0, -1000]])
    const index = new RouteIndex(track)
    // A side road east from our road at z = -600
    const side = trackFromLocal([[6, -600], [300, -600]], () => 0)!
    const sites = zebraSites([{ x: 1, z: -300 }, { x: 0.5, z: -302 }, { x: 150, z: -600.5 }, { x: 150, z: -700 }], track, index, [{ track: side, half: 2.5 }])
    expect(sites).toHaveLength(2)
    expect(sites[0]).toMatchObject({ on: 'route' })
    expect((sites[0] as { s: number }).s).toBeCloseTo(300, -1)
    expect(sites[1]).toMatchObject({ on: 'side', half: 2.5 })
    expect(Math.abs((sites[1] as { ux: number }).ux)).toBeCloseTo(1, 3)
  })

  it('stripes a carriageway with 0.5 m bands 0.5 m apart, centred, inside the edges', () => {
    const o = stripeOffsets(3)
    expect(o.length).toBeGreaterThanOrEqual(5)
    expect(o[0] + o[o.length - 1]).toBeCloseTo(0, 6)
    for (let k = 1; k < o.length; k++) expect(o[k] - o[k - 1]).toBeCloseTo(STRIPE_W + STRIPE_GAP, 6)
    expect(o[o.length - 1] + STRIPE_W / 2).toBeLessThanOrEqual(3 - 0.3)
    expect(stripeOffsets(1.1).length).toBeGreaterThanOrEqual(1)
  })
})

describe('the crossings GET line', () => {
  it('encodes a Google polyline (precision 5)', () => {
    // The reference example from the format's documentation
    expect(encodePolyline([[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]])).toBe('_p~iF~ps|U_ulLnnqC_mqNvxq`@')
    expect(encodePolyline([])).toBe('')
  })
  it('keeps one point every 200 m on a normal ride, fewer on a long one, always under the limits', () => {
    const route = (km: number) => Array.from({ length: km * 20 + 1 }, (_x, i) => ({ lng: 5 + i * 0.0006 + Math.sin(i) * 0.0003, lat: 45 + i * 0.0003, distance: i * 50 }))
    const short = corridorLine(route(40))
    expect(short.line.length).toBe(201)
    expect(short.encoded).toBe(encodePolyline(short.line))
    for (const km of [150, 400, 1200]) {
      const { line, encoded } = corridorLine(route(km))
      expect(line.length).toBeLessThanOrEqual(MAX_LINE_POINTS)
      expect(encodeURIComponent(encoded).length).toBeLessThanOrEqual(MAX_LINE_URL_CHARS)
      expect(line[line.length - 1]).toEqual([route(km).at(-1)!.lng, route(km).at(-1)!.lat])
    }
  })
})
