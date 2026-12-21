import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from '../shared/projection'
import { buildTrack, type Track } from '../shared/route-track'
import { RoadClearance, CLEAR_MARGIN_M, CLEAR_ABOVE_M } from '../shared/road-clearance'
import { ROUTE_HALF_M } from '../shared/buildings'
import { sweepClearance, sweepClearanceSteps } from './clearance-sweep'

function trackFrom(xz: Array<[number, number]>, y = 0): Track {
  const proj = localProjection(5.69, 47.13)
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i > 0) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 200, distance: d }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = y
  return t
}

// Our road along -z from the origin; a side road along +x from x = 50, at z = -300
const road = trackFrom([[0, 0], [0, -600]])
const sideRoad = trackFrom([[50, -300], [400, -300]])
const rule = () => new RoadClearance(road, [{ track: sideRoad, half: 2.5, cars: true }])

const box = (x: number, y: number, z: number, s = 1) => new THREE.Mesh(new THREE.BoxGeometry(s, s, s).translate(x, y + s / 2, z))

describe('the road-clearance rule', () => {
  it('our corridor: the asphalt plus a margin, up to head height; overhead and beside it are clear', () => {
    const rc = rule()
    expect(rc.hit(0, 0.5, -100)?.on).toBe('route')
    expect(rc.hit(ROUTE_HALF_M + CLEAR_MARGIN_M - 0.1, 0.5, -100)).not.toBeNull()
    expect(rc.hit(ROUTE_HALF_M + CLEAR_MARGIN_M + 0.1, 0.5, -100)).toBeNull()
    expect(rc.hit(0, CLEAR_ABOVE_M + 0.5, -100)).toBeNull()
    expect(rc.hit(0, -3, -100)).toBeNull()
    // Edge furniture only has to keep off the asphalt
    expect(rc.hit(ROUTE_HALF_M + 0.3, 0.5, -100, true)).toBeNull()
    expect(rc.hit(ROUTE_HALF_M - 0.2, 0.5, -100, true)).not.toBeNull()
  })
  it("a side road's own carriageway counts too", () => {
    const rc = rule()
    expect(rc.hit(200, 0.5, -301)?.on).toBe('side')
    expect(rc.hit(200, 0.5, -310)).toBeNull()
  })
})

describe('the clearance sweep over a chunk', () => {
  it('drops a rock on our road and one on a side road, keeps what stands clear and what belongs on the road', () => {
    const group = new THREE.Group()
    const rock = box(1, 0, -120)
    rock.userData.kind = 'rocks'
    const sideRock = box(220, 0, -300)
    sideRock.userData.kind = 'extras'
    const tree = box(12, 0, -150)
    const paint = box(0, 0, -200)
    paint.userData.roadOk = true
    group.add(rock, sideRock, tree, paint)
    const res = sweepClearance(group, rule())
    expect(res.count).toBe(2)
    expect(res.violations.map((v) => v.kind).sort()).toEqual(['extras', 'rocks'])
    expect(res.violations.find((v) => v.kind === 'rocks')).toMatchObject({ on: 'route' })
    // The offending triangles are collapsed; the tree and the paint are untouched
    const p = rock.geometry.getAttribute('position')
    const idx = rock.geometry.getIndex()!.array
    for (let t = 0; t < idx.length; t += 3) expect(idx[t + 1]).toBe(idx[t])
    expect(p.count).toBeGreaterThan(0)
    expect(sweepClearance(group, rule()).count).toBe(0)
  })
  it('drops an instance standing on the road, keeps the others', () => {
    const geo = new THREE.BoxGeometry(1, 2, 1).translate(0, 1, 0)
    const im = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial(), 3)
    im.userData.kind = 'trees'
    im.setMatrixAt(0, new THREE.Matrix4().makeTranslation(15, 0, -100))
    im.setMatrixAt(1, new THREE.Matrix4().makeTranslation(2, 0, -110))
    im.setMatrixAt(2, new THREE.Matrix4().makeTranslation(-20, 0, -120))
    const g = new THREE.Group()
    g.add(im)
    const res = sweepClearance(g, rule())
    expect(res.count).toBe(1)
    expect(res.violations[0]).toMatchObject({ kind: 'trees', on: 'route' })
    const m = new THREE.Matrix4()
    im.getMatrixAt(1, m)
    expect(m.elements[0]).toBe(0)
    im.getMatrixAt(0, m)
    expect(m.elements[12]).toBe(15)
  })
  it('edge furniture by the road stays; on the asphalt it goes', () => {
    const g = new THREE.Group()
    const post = box(ROUTE_HALF_M + 0.5, 0, -100, 0.2)
    post.userData.edge = true
    const badPost = box(1.5, 0, -140, 0.2)
    badPost.userData.edge = true
    badPost.userData.kind = 'edge posts'
    g.add(post, badPost)
    const res = sweepClearance(g, rule())
    expect(res.count).toBe(1)
    expect(res.violations[0].kind).toBe('edge posts')
  })
  it('collapses a wide merged-mesh wall bridging across the road even when all its vertices stand outside the corridor', () => {
    const g = new THREE.Group()
    const wall = new THREE.Mesh(new THREE.BoxGeometry(14, 2, 0.4).translate(0, 1, -180))
    wall.userData.kind = 'houses'
    g.add(wall)
    const res = sweepClearance(g, rule())
    expect(res.count).toBe(1)
    expect(res.dropped).toBeGreaterThan(0)
  })
})

describe('streaming clearance', () => {
  it.each([false, true])('pauses inside the triangle sweep and keeps the final crossing, indexed %s', indexed => {
    const geo = new THREE.BufferGeometry()
    const p: number[] = []
    for (let i = 0; i < 2048; i++) p.push(-12, 1, -50, 12, 1, -50, 12, 1, -62)
    geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
    if (indexed) geo.setIndex(Array.from({ length: p.length / 3 }, (_, i) => i))
    const m = new THREE.Mesh(geo)
    const first = sweepClearanceSteps(m, rule())
    expect(first.next().done).toBe(false)
    first.return({ checked: 0, count: 0, violations: [], dropped: 0 })
    expect(m.userData.swept).toBeFalsy()
    const job = sweepClearanceSteps(m, rule())
    let pauses = 0
    for (;;) {
      const r = job.next()
      if (r.done) {
        expect(r.value.dropped).toBe(2048)
        expect(m.userData.swept).toBe(true)
        break
      }
      pauses++
    }
    expect(pauses).toBeGreaterThan(8)
  })

  it('keeps the active instance transform if another cell sweeps during a yield', () => {
    const geo = new THREE.BufferGeometry()
    const p = new Float32Array(2100 * 3)
    for (let i = 0; i < p.length; i += 3) p[i] = 15
    p[p.length - 3] = 0
    geo.setAttribute('position', new THREE.BufferAttribute(p, 3))
    const m = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial(), 1)
    m.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 1, -120))
    const job = sweepClearanceSteps(m, rule())
    expect(job.next().done).toBe(false)
    const other = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 1)
    other.setMatrixAt(0, new THREE.Matrix4().makeTranslation(150, 1, -20))
    sweepClearance(other, rule())
    expect(job.next().value).toMatchObject({ dropped: 1 })
  })
})
