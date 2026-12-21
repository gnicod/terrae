import { describe, expect, it } from 'vitest'
import { SURFACE_ID } from '../shared/surface'
import { RoadNetwork, type NetCell, type NetWay } from './road-network'
import { resampleRoute } from './map-match'
import { OverlayTrack } from './overlay-track'
import { roadSurfaceId } from './road-surface'

describe('road surface id', () => {
  it('draws a through road paved whatever an unpaved tag says (Annecy D 909: secondary + fine_gravel)', () => {
    expect(roadSurfaceId('fine_gravel', 'secondary', 'secondary')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId('dirt', 'tertiary', 'tertiary')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId('gravel', 'primary', 'primary_link')).toBe(SURFACE_ID.asphalt)
  })

  it('keeps the tag on a lane and keeps paved variants on a through road', () => {
    // Montaigu, Chemin de Mancy: unclassified + fine_gravel is a lane of gravel
    expect(roadSurfaceId('fine_gravel', 'tertiary', 'unclassified')).toBe(SURFACE_ID.gravel)
    expect(roadSurfaceId('cobblestone', 'secondary', 'secondary')).toBe(SURFACE_ID.cobbles)
    expect(roadSurfaceId('paving_stones', 'residential', 'residential')).toBe(SURFACE_ID.paving)
  })

  it('reads an untagged classed road as asphalt, an untagged track or path as gravel, an untagged cycleway as asphalt', () => {
    expect(roadSurfaceId(undefined, 'tertiary', 'unclassified')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId(null, 'residential', 'residential')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId(undefined, 'residential', 'service')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId(undefined, 'path', 'track')).toBe(SURFACE_ID.gravel)
    expect(roadSurfaceId(undefined, 'path', 'path')).toBe(SURFACE_ID.gravel)
    expect(roadSurfaceId(undefined, 'path', 'cycleway')).toBe(SURFACE_ID.asphalt)
    expect(roadSurfaceId('unknown-value', 'tertiary', 'unclassified')).toBe(SURFACE_ID.asphalt)
  })
})

describe('matched surface of an off-snap sample', () => {
  /** One straight east-west way along z = 0, and a route that meets it at 30 degrees, starting 12 m off it */
  function setup(way: Partial<NetWay>) {
    const net = new RoadNetwork()
    const xs = Array.from({ length: 41 }, (_, i) => i * 10)
    const w: NetWay = { id: 1, k: 'residential', osm: xs.map((_, i) => 100 + i), x: xs, z: xs.map(() => 0), ...way }
    net.ensureProfiles({ dem: { tryDemAt: () => 500 }, graph: { ways: [w] }, bounds: { minX: -1e4, minZ: -1e4, maxX: 1e4, maxZ: 1e4 } } satisfies NetCell)
    const c = Math.cos(Math.PI / 6)
    const s = Math.sin(Math.PI / 6)
    const len = 200
    const px = [0, len * c]
    const pz = [12, 12 - len * s]
    const dist = [0, len]
    const ot = new OverlayTrack(net, resampleRoute(px, pz, dist), () => 500, () => 500)
    ot.refresh(0, 1e9)
    return ot
  }

  it('hands the way surface to a matched sample that does not snap (12 m off, 30 degrees across)', () => {
    const ot = setup({ k: 'residential' })
    expect(ot.matcher.wayId[0]).toBe(1)
    expect(ot.onRoad[0]).toBe(0)
    expect(ot.matchedSurfaceId(0)).toBe(SURFACE_ID.asphalt)
    const lane = setup({ k: 'unclassified', surface: 'fine_gravel' })
    expect(lane.matchedSurfaceId(0)).toBe(SURFACE_ID.gravel)
    const track = setup({ k: 'track' })
    expect(track.matchedSurfaceId(0)).toBe(SURFACE_ID.gravel)
  })

  it('has no opinion on a sample the road draws (onRoad) or one that matched nothing', () => {
    const ot = setup({ k: 'residential' })
    const on = Array.from({ length: ot.track.n }, (_, i) => i).find((i) => ot.onRoad[i])
    expect(on).toBeDefined()
    expect(ot.matchedSurfaceId(on as number)).toBe(-1)
  })
})
