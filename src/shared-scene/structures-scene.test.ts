import { describe, expect, it } from 'vitest'
import { CameraOccluders } from '../shared/occluders'
import { RoadClearance } from '../shared/road-clearance'
import type { Track } from '../shared/route-track'
import { buildRoadEdges, buildSnowWalls, edgePostPlan } from './road-edge-scene'
import { addDeck, addPortal, galleryCovers, galleryIntervals, Tris } from './structures-scene'

// Our road along x (s = x), the gallery lines given in world metres
const near = (x: number, z: number) => (Math.abs(z) < 12 ? { s: x, d: Math.abs(z) } : null)

function lineTrack(x0: number, z0: number, x1: number, z1: number, y: number, n = 21): Track {
  const s = new Float64Array(n)
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  const ys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    x[i] = x0 + (x1 - x0) * t
    z[i] = z0 + (z1 - z0) * t
    ys[i] = y
    if (i > 0) s[i] = s[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1])
  }
  return { n, s, x, y: ys, z, baseAlt: 0, total: s[n - 1], truncated: false, routeTotal: s[n - 1] }
}

describe('avalanche galleries over our road', () => {
  it('a gallery line along most of a tunnel stretch makes it a gallery', () => {
    expect(galleryCovers(100, 200, [[[95, 1], [205, 2]]], near)).toBe(true)
    expect(galleryCovers(100, 200, [[[100, 0], [140, 0]]], near)).toBe(false)
  })
  it('a gallery off our road or elsewhere along it does not count', () => {
    expect(galleryCovers(100, 200, [[[100, 40], [200, 40]]], near)).toBe(false)
    expect(galleryCovers(100, 200, [[[400, 0], [600, 0]]], near)).toBe(false)
  })
  it('a tunnel stretch with a shorter gallery splits: the gallery part only, snapped to the stretch end', () => {
    expect(galleryIntervals(100, 300, [[[205, 0], [295, 1]]], near)).toEqual([[205, 300]])
    expect(galleryIntervals(100, 300, [[[150, 0], [160, 1]]], near)).toEqual([])
  })
})

describe('structure and road-edge collision clearance', () => {
  it('cuts a parapet span crossing a narrow path between posts but retains an overpass', () => {
    const track = lineTrack(0, 0, 80, 0, 0)
    const build = (y: number) => buildRoadEdges({
      track, s0: 0, s1: 80, groundY: () => -10,
      skip: (_, side) => side < 0, kitAt: () => 'parapet',
      clearance: new RoadClearance(track, [{ track: lineTrack(42, -8, 42, 8, y), half: 0.55, cars: false }]),
    })
    const grade = build(0)
    const bridge = build(7)
    expect(bridge.metres).toBe(76)
    expect(grade.metres).toBe(72)
    const vertices = grade.geometry!.getAttribute('position')
    for (let k = 0; k < vertices.count; k += 3) {
      const xs = [vertices.getX(k), vertices.getX(k + 1), vertices.getX(k + 2)]
      expect(Math.max(...xs) <= 40 || Math.min(...xs) >= 44).toBe(true)
    }
    bridge.geometry?.dispose()
    grade.geometry?.dispose()
  })


  it('keeps overpass bridge piers out of an underlying route carriageway', () => {
    // Route runs east along z = 0 at y = 0; an 80 m side-road overpass crosses at x = 40 from z = -40..+40 at y = 7 m
    const route = lineTrack(0, 0, 80, 0, 0)
    const overpass = lineTrack(40, -40, 40, 40, 7)
    const rc = new RoadClearance(route, [{ track: overpass, half: 3.6, cars: true }])
    const T = new Tris()
    addDeck(
      T,
      { track: overpass, s0: 0, s1: overpass.total, half: 3.6, stone: false, metal: true },
      () => 0,
      () => false,
      (x, y0, y1, z, r) => rc.hitR(x, y0, y1, z, r) !== null,
    )
    expect(T.p.length).toBeGreaterThan(0)
    // No vertex below head-height (y < 4.2 m) may sit inside the route corridor (|z| < 3.6 m)
    for (let i = 0; i < T.p.length; i += 3) {
      if (T.p[i + 1] < 4.2) expect(Math.abs(T.p[i + 2])).toBeGreaterThanOrEqual(3.5)
    }
  })

  it('trims a tunnel portal wing-wall when an adjacent road runs beside the tunnel mouth', () => {
    const tunnel = lineTrack(0, 0, 40, 0, 0)
    const T = new Tris()
    // Adjacent road sits on the +z side (z > 6 m) right outside the portal at s = 40
    addPortal(T, tunnel, 40, 1, 4.4, 6.0, (_x, _y, z) => z > 6)
    let maxZ = -Infinity
    let minZ = Infinity
    for (let i = 0; i < T.p.length; i += 3) {
      maxZ = Math.max(maxZ, T.p[i + 2])
      minZ = Math.min(minZ, T.p[i + 2])
    }
    expect(maxZ).toBeLessThan(5.3)
    expect(minZ).toBeLessThan(-7.5)
  })

  it('checks a snow pole up to its top band on a stacked hairpin', () => {
    const track = lineTrack(0, 0, 60, 0, 0)
    const poles = (alt: number) => edgePostPlan({
      track, s0: 0, s1: 60, skip: () => false,
      kitAt: () => ({ edge: 'delineator-it', snow: 'snowpole-fr' }),
      clearance: new RoadClearance(track, [{ track: lineTrack(60, 7, 0, 7, alt), half: 3, cars: true }]),
    }).get('snowpole-fr')
    expect(poles(2)).toHaveLength(2)
    expect(poles(5)).toHaveLength(3)
  })

  it('tucks snow walls back so an adjacent tight switchback leg stays clear', () => {
    // Leg 1 goes east at z = 0; switchback leg 2 returns west at z = 11 m (only 11 m centre-to-centre)
    const leg1 = lineTrack(0, 0, 60, 0, 0)
    const leg2 = lineTrack(60, 11, 0, 11, 2)
    const rc = new RoadClearance(leg1, [{ track: leg2, half: 3, cars: true }])
    const out = buildSnowWalls({
      track: leg1,
      s0: 0,
      s1: 60,
      groundY: () => 0,
      skip: () => false,
      heightAt: () => 2.8,
      seed: 7,
      clearance: rc,
    })
    expect(out.geometry).not.toBeNull()
    const pos = out.geometry!.getAttribute('position')
    for (let i = 0; i < pos.count; i++) {
      // Leg 2's carriageway + margin spans z in [7.7, 14.3]: no snow-wall vertex may reach z >= 6.5 m
      expect(pos.getZ(i)).toBeLessThan(6.5)
    }
  })

  it('keeps the top of a tall snowbank clear of a higher return leg and gaps a path between rows', () => {
    const track = lineTrack(0, 0, 60, 0, 0)
    const build = (height: number) => buildSnowWalls({
      track, s0: 0, s1: 60, groundY: () => 0, seed: 7,
      skip: (_, side) => side < 0, heightAt: () => 4.5,
      clearance: new RoadClearance(track, [
        { track: lineTrack(60, 9.7, 0, 9.7, height), half: 3, cars: true },
        { track: lineTrack(19.5, 0, 19.5, 10, height), half: 0.55, cars: false },
      ]),
    })
    const close = build(3.9)
    const clear = build(12)
    expect(close.metres).toBe(54)
    expect(clear.metres).toBe(57)
    for (const wall of [close, clear]) {
      wall.geometry!.computeBoundingBox()
      expect(wall.geometry!.boundingBox!.max.z).toBeCloseTo(wall === close ? 5.8 : 8.5)
      wall.geometry!.dispose()
    }
  })

  it('elevated overpass slabs occlude a high chase-camera boom without occluding the rider below', () => {
    const occ = new CameraOccluders()
    occ.addSlab({ cx: 20, cz: 0, ux: 0, uz: 1, w: 20, d: 8 }, 4.5, 6.2, 0.3)
    // Rider head at y = 1.3 under the slab is clear; a high boom rising to y = 5.2 behind the rider stops before the soffit
    expect(occ.inside(20, 1.3, 0)).toBe(false)
    expect(occ.clearFraction(23, 1.3, 0, 16, 5.2, 0)).toBeLessThan(0.85)
    // Low boom staying at y = 2.6 under the 4.5 m soffit passes cleanly underneath
    expect(occ.clearFraction(23, 1.3, 0, 16, 2.6, 0)).toBe(1)
  })
})
