import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { runSync } from '../shared/steps'
import { RouteIndex } from '../shared/route-index'
import { trackFromLocal } from '../shared/route-track'
import type { NetLine } from '../v2/road-network'
import { buildRoadMesh, junctionPlans, stationsOf, thinStations, vkink } from './cell-road-mesh'

/** A straight skew way of 10 m samples with a slope, as the road network hands it over */
function line(id: number, x0: number, z0: number, x1: number, z1: number, cls: NetLine['cls'] = 'secondary'): NetLine {
  const len = Math.hypot(x1 - x0, z1 - z0)
  const n = Math.round(len / 10) + 1
  const sx = new Float64Array(n)
  const sz = new Float64Array(n)
  const y = new Float32Array(n)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    sx[i] = x0 + (x1 - x0) * t
    sz[i] = z0 + (z1 - z0) * t
    s[i] = len * t
    y[i] = 400 + 0.07 * len * t
  }
  const way = { id, k: cls, osm: [], x: [x0, x1], z: [z0, z1] }
  return { wayId: id, cls, x: [x0, x1], z: [z0, z1], sx, sz, bench: new Uint8Array(n), profile: { s, y, kind: new Array(n).fill('ground'), nodeAt: new Int32Array([0, n - 1]), cls, straight: false }, way }
}

const material = new THREE.MeshBasicMaterial()

/** The vertices of the mesh that lie on x = border, as sorted "z,y" keys (the shared cut) */
function cut(mesh: THREE.Mesh | null, border: number): string[] {
  const p = mesh!.geometry.getAttribute('position')
  const out: string[] = []
  for (let i = 0; i < p.count; i++) if (Math.abs(p.getX(i) - border) < 1e-5) out.push(`x=${p.getX(i)} z=${p.getZ(i).toFixed(4)} y=${p.getY(i).toFixed(4)}`)
  return [...new Set(out)].sort()
}

describe('buildRoadMesh', () => {
  const west = { minX: -1000, maxX: 0, minZ: -1000, maxZ: 1000 }
  const east = { minX: 0, maxX: 1000, minZ: -1000, maxZ: 1000 }

  it('cuts a way crossing a border at identical vertices on both sides', () => {
    // x0 = -300 puts a station exactly on the border, the others do not
    for (const [cls, x0] of [['secondary', -300], ['secondary', -297.3], ['residential', -301.77], ['path', -299.2], ['motorway', -296.4]] as const) {
      const l = line(1, x0, -120, 400, 210, cls)
      const a = runSync(buildRoadMesh([l], west, material))
      const b = runSync(buildRoadMesh([l], east, material))
      const ca = cut(a, 0)
      const cb = cut(b, 0)
      expect(ca.length, cls).toBeGreaterThanOrEqual(3)
      expect(cb, cls).toEqual(ca)
    }
  })

  it('keeps every vertex inside the cell and draws nothing for a way outside it', () => {
    const l = line(1, -300, -120, 400, 210)
    const mesh = runSync(buildRoadMesh([l], west, material))!
    const p = mesh.geometry.getAttribute('position')
    for (let i = 0; i < p.count; i++) {
      expect(p.getX(i)).toBeLessThanOrEqual(0)
      expect(p.getX(i)).toBeGreaterThanOrEqual(-1000)
    }
    expect(runSync(buildRoadMesh([line(2, 200, 0, 600, 40)], west, material))).toBeNull()
    expect(mesh.userData.roadOk).toBe(true)
  })
})

describe('thinStations (J13)', () => {
  const st = (s: number, y = 0, x = s, z = 0, kind: 'ground' | 'bridge' = 'ground', openL = false) => ({ s, x, z, y, kind, openL, openR: false })
  it('drops stations on a straight level run, keeps the ends', () => {
    const out = thinStations([st(0), st(10), st(20), st(30)] as never, 30)
    expect(out.map((q) => q.s)).toEqual([0, 30])
  })
  it('keeps a bend, a grade change, a kind change and an opening', () => {
    expect(thinStations([st(0), st(10, 0, 10, 1), st(20)] as never, 30)).toHaveLength(3)
    expect(thinStations([st(0), st(10, 0.5), st(20)] as never, 30)).toHaveLength(3)
    expect(thinStations([st(0), st(10, 0, 10, 0, 'bridge'), st(20)] as never, 30)).toHaveLength(3)
    expect(thinStations([st(0), st(10, 0, 10, 0, 'ground', true), st(20)] as never, 30)).toHaveLength(3)
  })
  it('caps the span', () => {
    expect(thinStations([st(0), st(10), st(20), st(30), st(40)] as never, 20).map((q) => q.s)).toEqual([0, 20, 40])
  })
})

describe('vkink (J13b)', () => {
  // Tibidabo km 1, way 1408679284: level at the junction to 10.83 m, then the grade
  const ps = [0, 2.5, 5, 7.5, 10.83, 20, 24.09, 30]
  const py = [133.35, 133.35, 133.35, 133.35, 133.35, 132.3, 131.41, 131.07]
  it('keeps the bend where the level junction stretch meets the grade', () => {
    expect(vkink(ps, py, 7.5, 133.35, 4)).toBe(true)
  })
  it('lets a sag go unless the strip would float far over it', () => {
    expect(vkink([0, 10, 20], [1, 0.9, 1], 0, 1, 1)).toBe(false)
    expect(vkink([0, 10, 20], [1, 0.5, 1], 0, 1, 1)).toBe(true)
    expect(vkink([0, 10, 20], [1, 1.1, 1], 0, 1, 1)).toBe(true)
  })
  it('lets a sample on the chord go', () => {
    expect(vkink(ps, py, 0, 133.35, 2)).toBe(false)
    expect(vkink([0, 5, 10, 15], [0, 0.5, 1, 1.5], 0, 0, 1)).toBe(false)
  })
  it('has nothing to keep at the last sample', () => {
    expect(vkink(ps, py, 24.09, 131.41, ps.length - 1)).toBe(false)
  })
})

describe('junctionPlans mitre (J13b)', () => {
  const withNodes = (l: NetLine, a: number, b: number): NetLine => ({ ...l, way: { ...l.way, osm: [a, b] } })
  // The row vertex at offset o of an end row: node + o (L + sk t), t the travel direction, L = (-tz, tx)
  const corner = (l: NetLine, first: boolean, sk: number, o: number): [number, number] => {
    const n = l.sx.length
    const [ix, jx] = first ? [0, 1] : [n - 2, n - 1]
    const dx = l.sx[jx] - l.sx[ix]
    const dz = l.sz[jx] - l.sz[ix]
    const len = Math.hypot(dx, dz)
    const tx = dx / len
    const tz = dz / len
    const px = first ? l.sx[0] : l.sx[n - 1]
    const pz = first ? l.sz[0] : l.sz[n - 1]
    return [px - tz * o + tx * sk * o, pz + tx * o + tz * sk * o]
  }

  it('two ways ending at one node with a bend meet edge to edge on both sides', () => {
    const c = Math.cos(Math.PI / 6) * 100
    const s = Math.sin(Math.PI / 6) * 100
    const a = withNodes(line(1, -100, 0, 0, 0, 'tertiary'), 11, 7)
    const b = withNodes(line(2, 0, 0, c, s, 'tertiary'), 7, 12)
    const plans = junctionPlans([a, b])
    const pa = plans.get(1)!
    const pb = plans.get(2)!
    expect(pa.trim1).toBe(0)
    expect(pb.trim0).toBe(0)
    expect(Math.abs(pa.sk1)).toBeCloseTo(Math.tan(Math.PI / 12), 3)
    for (const o of [-6, -3, 3, 6]) {
      const qa = corner(a, false, pa.sk1, o)
      const qb = corner(b, true, pb.sk0, o)
      expect(Math.hypot(qa[0] - qb[0], qa[1] - qb[1])).toBeLessThan(1e-6)
    }
  })

  it('joins a short clipped link through a gentle bend', () => {
    const a = withNodes(line(1, -6, 0, 0, 0, 'secondary'), 11, 7)
    const b = withNodes(line(2, 0, 0, 70, 18, 'secondary'), 7, 12)
    const plans = junctionPlans([a, b])
    expect(plans.get(1)!.mit1).toBeDefined()
    expect(plans.get(1)!.mit1).toEqual(plans.get(2)!.mit0)
  })

  it('covers the outside of an unmitred right-angle split across the cell edge', () => {
    const a = withNodes(line(1, -100, 0, 0, 0, 'residential'), 11, 7)
    const b = withNodes(line(2, 0, 0, 0, 100, 'residential'), 7, 12)
    for (const l of [a, b]) l.profile.y.fill(400)
    const mesh = runSync(buildRoadMesh([a, b], { minX: .25, maxX: 120, minZ: -100, maxZ: 100 }, material))!
    const ray = new THREE.Raycaster(new THREE.Vector3(1, 500, -1), new THREE.Vector3(0, -1, 0))
    expect(ray.intersectObject(mesh)[0].point.y).toBeCloseTo(400.05, 2)
    mesh.geometry.dispose()
  })

  it('leaves a straight continuation and a bend sharper than MITRE_MAX_RAD square', () => {
    const a = withNodes(line(1, -100, 0, 0, 0, 'tertiary'), 11, 7)
    expect(junctionPlans([a, withNodes(line(2, 0, 0, 100, 0, 'tertiary'), 7, 12)]).get(1)!.sk1).toBe(0)
    expect(junctionPlans([a, withNodes(line(2, 0, 0, -50, 90, 'tertiary'), 7, 12)]).get(1)!.sk1).toBe(0)
  })
})

describe('stationsOf on a hairpin (P15)', () => {
  // A half circle of radius 10 m on a secondary road, samples every 0.7 m (what the smoothed way hands over)
  const R = 10
  const n = Math.round((Math.PI * R) / 0.7) + 1
  const sx = new Float64Array(n)
  const sz = new Float64Array(n)
  const y = new Float32Array(n)
  const s = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const a = (i / (n - 1)) * Math.PI
    sx[i] = R * Math.sin(a)
    sz[i] = R * (1 - Math.cos(a))
    s[i] = ((Math.PI * R) / (n - 1)) * i
    y[i] = 400
  }
  const hp: NetLine = { wayId: 1, cls: 'secondary', x: [0], z: [0], sx, sz, bench: new Uint8Array(n), profile: { s, y, kind: new Array(n).fill('ground'), nodeAt: new Int32Array([0, n - 1]), cls: 'secondary', straight: false }, way: { id: 1, k: 'secondary', osm: [], x: [0], z: [0] } }
  const plan = junctionPlans([hp]).get(1)!
  const worst = (st: Array<{ x: number; z: number }>) => {
    let m = 0
    for (let i = 1; i + 1 < st.length; i++) {
      const a = Math.atan2(st[i].z - st[i - 1].z, st[i].x - st[i - 1].x)
      const b = Math.atan2(st[i + 1].z - st[i].z, st[i + 1].x - st[i].x)
      m = Math.max(m, Math.abs(b - a))
    }
    return m
  }
  it('rows come every 9 degrees or less near the route and keep the old spacing far away', () => {
    const near = stationsOf(hp, plan, false)
    const far = stationsOf(hp, plan, true)
    expect(worst(near)).toBeLessThan(0.17)
    expect(worst(far)).toBeGreaterThan(0.25)
    expect(near.length).toBeGreaterThan(far.length)
    expect(near.length).toBeLessThan(40)
  })
})

it('seats a hanging shoulder into the bank without changing road height or a bridge', () => {
  const way = line(1, 0, 0, 80, 0)
  const bounds = { minX: -20, minZ: -30, maxX: 120, maxZ: 30 }
  const low = () => 395
  const mesh = runSync(buildRoadMesh([way], bounds, material, undefined, low))!
  const pos = mesh.geometry.getAttribute('position')
  expect(mesh.geometry.boundingSphere).toBeTruthy()
  expect(Math.min(...pos.array.filter((_, i) => i % 3 === 1))).toBe(395)
  for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getZ(i)) < 3) expect(pos.getY(i)).toBeGreaterThanOrEqual(400)
  way.profile.kind.fill('bridge')
  const deck = runSync(buildRoadMesh([way], bounds, material, undefined, low))!
  deck.geometry.computeBoundingBox()
  expect(deck.geometry.boundingBox!.min.y).toBeGreaterThan(396)
  mesh.geometry.dispose()
  deck.geometry.dispose()
})

it('draws tapered pavement and paint at the same width across a cell cut', () => {
  const way = line(1, -60, 0, 60, 0)
  const { s } = way.profile
  way.widths = { s, half: s.map(t => Math.min(3.6, 2.4 + Math.abs(60 - t) * .06)) }
  const west = runSync(buildRoadMesh([way], { minX: -100, maxX: 0, minZ: -20, maxZ: 20 }, material))!
  const east = runSync(buildRoadMesh([way], { minX: 0, maxX: 100, minZ: -20, maxZ: 20 }, material))!
  expect(cut(west, 0)).toEqual(cut(east, 0))
  const pos = east.geometry.getAttribute('position')
  const road = east.geometry.getAttribute('aRoad')
  let edges = 0
  for (let i = 0; i < pos.count; i++) {
    if (pos.getX(i) === 0 && road.getZ(i) > 0 && road.getX(i) !== 0) {
      expect(road.getZ(i)).toBeCloseTo(2.4)
      expect(Math.abs(pos.getZ(i))).toBeCloseTo(2.4)
      edges++
    }
  }
  expect(edges).toBeGreaterThanOrEqual(2)
  west.geometry.dispose()
  east.geometry.dispose()
})

describe('inner bend cap smoothing', () => {
  it('eases the inside edge back to full width instead of jumping between rows', () => {
    // A hairpin: straight, tight 180-degree turn, straight again.
    // Points every 2 m; the apex has a radius of about 3 m.
    const pts: Array<[number, number]> = []
    for (let i = 0; i <= 10; i++) pts.push([i * 2, 0]) // straight in, +x
    for (let i = 1; i <= 8; i++) {
      const a = (i / 8) * Math.PI
      pts.push([20 + Math.sin(a) * 3, 3 - Math.cos(a) * 3]) // semicircle apex
    }
    for (let i = 1; i <= 10; i++) pts.push([20 - i * 2, 6]) // straight out, -x

    const n = pts.length
    const sx = Float64Array.from(pts, p => p[0])
    const sz = Float64Array.from(pts, p => p[1])
    const s = new Float32Array(n)
    for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(sx[i] - sx[i - 1], sz[i] - sz[i - 1])
    const y = new Float32Array(n)
    const way = { id: 1, k: 'secondary', osm: [], x: [pts[0][0], pts[n - 1][0]], z: [pts[0][1], pts[n - 1][1]] }
    const l: NetLine = {
      wayId: 1, cls: 'secondary', x: [pts[0][0], pts[n - 1][0]], z: [pts[0][1], pts[n - 1][1]],
      sx, sz, bench: new Uint8Array(n),
      profile: { s, y, kind: new Array(n).fill('ground'), nodeAt: new Int32Array([0, n - 1]), cls: 'secondary', straight: false },
      way,
    }

    const mesh = runSync(buildRoadMesh([l], { minX: -100, maxX: 100, minZ: -100, maxZ: 100 }, material))!
    const pos = mesh.geometry.getAttribute('position')
    const road = mesh.geometry.getAttribute('aRoad')

    // aRoad carries uncompressed shader coordinates. Measure the drawn
    // carriageway itself, from each crown to the two neighbouring edges.
    const widths: number[] = []
    for (let i = 1; i < pos.count; i++) {
      if (road.getX(i) !== 0) continue
      const width = (j: number) => Math.hypot(pos.getX(i) - pos.getX(j), pos.getZ(i) - pos.getZ(j))
      widths.push(width(i - 1))
      expect(width(i + 1)).toBeCloseTo(widths[0], 4)
      if (widths.length > 1) {
        const ds = road.getY(i) - road.getY(i - 3)
        expect(Math.abs(widths.at(-1)! - widths.at(-2)!)).toBeLessThanOrEqual(ds * .34 + .001)
      }
    }
    expect(widths.length).toBeGreaterThan(10)
    expect(Math.min(...widths)).toBeLessThan(widths[0] - .2)
    mesh.geometry.dispose()
  })
})

it('keeps the lane across a tile border even if the centre never crosses it', () => {
  const road = line(1, -1, -80, -1, 80)
  const mesh = runSync(buildRoadMesh([road], { minX: 0, maxX: 100, minZ: -100, maxZ: 100 }, material))!
  const ray = new THREE.Raycaster(new THREE.Vector3(1, 500, 0), new THREE.Vector3(0, -1, 0))
  const hit = ray.intersectObject(mesh)[0]
  expect(hit.point.y).toBeCloseTo(405.66, 2)
  mesh.geometry.dispose()
})

it('meets the visible grade across both halves of a sloping four-way intersection', () => {
  const arms = [
    line(1, -100, 0, 0, 0), line(2, 0, 0, 100, 0),
    line(3, 0, -100, 0, 0, 'residential'), line(4, 0, 0, 0, 100, 'residential'),
  ]
  arms.forEach((l, i) => {
    l.way.osm = i % 2 ? [10, i + 1] : [i + 1, 10]
    for (let j = 0; j < l.sx.length; j++) l.profile.y[j] = 400 + .1 * l.sx[j]
  })
  const mesh = runSync(buildRoadMesh(arms, { minX: -150, maxX: 150, minZ: -150, maxZ: 150 }, material))!
  for (const x of [-2, 2]) {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 500, .1), new THREE.Vector3(0, -1, 0))
    const hits = ray.intersectObject(mesh)
    expect(hits.length).toBeGreaterThanOrEqual(2)
    for (const hit of hits) expect(Math.abs(hit.point.y - (400.07 + x * .1))).toBeLessThan(.05)
  }
  mesh.geometry.dispose()
})

it('follows a shallow bend on a narrow trail even when the heading changes by less than five degrees', () => {
  const trail = line(1, 0, 0, 30, 0, 'path')
  trail.sz = Float64Array.of(0, .42, .42, 0)
  const mesh = runSync(buildRoadMesh([trail], { minX: -10, maxX: 40, minZ: -10, maxZ: 10 }, material))!
  const ray = new THREE.Raycaster(new THREE.Vector3(15, 500, 1.42), new THREE.Vector3(0, -1, 0))
  expect(ray.intersectObject(mesh).length).toBeGreaterThan(0)
  mesh.geometry.dispose()
})

it('keeps the queryable road crown through a mountain tunnel and omits buried dives', () => {
  const tunnel = line(1, 0, 0, 40, 0)
  tunnel.profile.kind.fill('tunnel')
  tunnel.profile.straight = true
  const bounds = { minX: -5, maxX: 45, minZ: -10, maxZ: 10 }
  const mesh = runSync(buildRoadMesh([tunnel], bounds, material))!
  const ray = new THREE.Raycaster(new THREE.Vector3(20, 500, 0), new THREE.Vector3(0, -1, 0))
  expect(ray.intersectObject(mesh)[0].point.y).toBeCloseTo(401.47, 3)
  mesh.geometry.dispose()
  tunnel.profile.dive = true
  expect(runSync(buildRoadMesh([tunnel], bounds, material))).toBeNull()
})

it('settles low overlapping strips on a matched lane without pulling a higher deck down', () => {
  const track = trackFromLocal([[0, 0], [30, 0]], () => 400, { step: 1 })!
  const ride = { track, index: new RouteIndex(track), drawn: new Uint8Array(track.n).fill(1), wayId: new Float64Array(track.n).fill(1) }
  const lines = [400, 400.8, 405].map((h, i) => {
    const l = line(i + 1, 0, 0, 30, 0)
    l.profile.y.fill(h)
    return l
  })
  const mesh = runSync(buildRoadMesh(lines, { minX: -5, maxX: 35, minZ: -10, maxZ: 10 }, material, undefined, undefined, ride))!
  const ray = new THREE.Raycaster(new THREE.Vector3(12, 500, .01), new THREE.Vector3(0, -1, 0))
  const hits = ray.intersectObject(mesh)
  expect(hits.length).toBe(3)
  expect(hits[0].point.y).toBeCloseTo(405.07, 2)
  // The crossfall starts at the crown. At 1 cm off-centre the seam must stay below 1 mm.
  expect(Math.abs(hits[1].point.y - hits[2].point.y)).toBeLessThan(.001)
  mesh.geometry.dispose()
})
