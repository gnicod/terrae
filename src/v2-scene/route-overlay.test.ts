import { describe, expect, it } from 'vitest'
import type { Mesh } from 'three'
import { resampleRoute } from '../v2/map-match'
import { applyMatch, matchRequest, matchRoads } from '../v2/match-roads'
import { OverlayTrack } from '../v2/overlay-track'
import { RoadNetwork } from '../v2/road-network'
import { RouteOverlay } from './route-overlay'

describe('Étrepigney route markings', () => {
  it.each([false, true])('keeps tile IDs and follows the deck through a junction (worker %s)', worker => {
    const net = new RoadNetwork()
    const dem = () => 220
    const a = -23572609000024, b = -23572609000023
    net.ensureProfiles({
      dem: { tryDemAt: dem },
      graph: { ways: [
        { id: a, k: 'residential', osm: [1, 2, 3], x: [0, 100, 192], z: [0, 0, 0] },
        { id: b, k: 'residential', osm: [3, 4, 5], x: [192, 230, 300], z: [0, -38, -108] },
      ] },
      bounds: { minX: -500, minZ: -500, maxX: 500, maxZ: 500 },
    })
    const ot = new OverlayTrack(net, resampleRoute([0, 192, 300], [0, 0, -108], [0, 192, 192 + 108 * Math.SQRT2]), dem, dem)
    const m = ot.matcher
    if (worker) {
      for (const [from, to] of [[0, 184], [188, 400]]) {
        applyMatch(m, matchRoads(matchRequest(net, m, from, to, false)!))
      }
    }
    ot.refresh(0, 400)
    expect(m.wayId[m.indexAt(180)]).toBe(a)
    expect(m.wayId[m.indexAt(204)]).toBe(b)
    expect(ot.drawn.every(Boolean)).toBe(true)
    expect(ot.halfAt(180)).toBe(net.halfWidthAt(a, m.t[m.indexAt(180)]))
    const overlay = new RouteOverlay(ot, false)
    overlay.roadY = x => 220.1 + x * 0.001
    overlay.update(190)
    expect(overlay.lastRoad.runs).toBe(0)
    const guide = (overlay.group.getObjectByName('route-guide') as Mesh).geometry
    const p = guide.getAttribute('position')
    expect(guide.index!.count).toBe((p.count / 2 - 1) * 6)
    let nearest = Infinity
    for (let i = 0; i < p.count; i += 2) {
      const x = (p.getX(i) + p.getX(i + 1)) / 2
      const z = (p.getZ(i) + p.getZ(i + 1)) / 2
      const width = Math.hypot(p.getX(i) - p.getX(i + 1), p.getZ(i) - p.getZ(i + 1))
      expect(width).toBeCloseTo(0.124, 4)
      nearest = Math.min(nearest, Math.hypot(x - 192, z))
      expect(p.getY(i)).toBeCloseTo(220.14 + x * 0.001, 4)
    }
    expect(nearest).toBeGreaterThan(0.05)
    expect(nearest).toBeLessThanOrEqual(0.51)
    overlay.dispose()
  })
})
