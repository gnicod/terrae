import { expect, it } from 'vitest'
import * as THREE from 'three'
import type { RoutePoint as ElevationPoint } from '../engine/route-point'
import { localProjection } from '../shared/projection'
import { buildTrack, type Track } from '../shared/route-track'
import { RoadClearance } from '../shared/road-clearance'
import { sweepClearance } from './clearance-sweep'

const proj = localProjection(5.69, 47.13)
function line(xz: Array<[number, number]>): Track {
  let d = 0
  const pts: ElevationPoint[] = xz.map(([x, z], i) => {
    if (i) d += Math.hypot(x - xz[i - 1][0], z - xz[i - 1][1])
    const [lng, lat] = proj.toLngLat(x, z)
    return { lng, lat, elevation: 200, distance: d }
  })
  const t = buildTrack(pts, proj, { cornerM: 0 })!
  for (let i = 0; i < t.n; i++) t.y[i] = 0
  return t
}

// A town chunk's worth: 5 km of winding road, 60 side streets, 400k merged vertices and 20k
// instances spread over it. Measured 300 ms on the server under load (2026-10-09); the guard
// runs in slices of 6000 tests, so a phone (about x4) spreads it over frames
it('sweeps a dense town chunk within budget', () => {
  const xz: Array<[number, number]> = []
  for (let i = 0; i <= 1250; i++) xz.push([Math.sin(i / 50) * 200, -i * 4])
  const t = line(xz)
  const sides = Array.from({ length: 60 }, (_, k) => ({ track: line(Array.from({ length: 50 }, (_, i) => [-500 + i * 20, -k * 80] as [number, number])), half: 2.5, cars: true }))
  const t0 = performance.now()
  const rc = new RoadClearance(t, sides)
  const ruleMs = performance.now() - t0
  const N = 400_000
  const p = new Float32Array(N * 3)
  let seed = 7
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < N; i++) {
    p[i * 3] = (rnd() - 0.5) * 1000
    p[i * 3 + 1] = rnd() * 10
    p[i * 3 + 2] = -rnd() * 5000
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(p, 3))
  const g = new THREE.Group()
  g.add(new THREE.Mesh(geo))
  const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(3, 1), undefined, 20000)
  for (let i = 0; i < 20000; i++) im.setMatrixAt(i, new THREE.Matrix4().makeTranslation((rnd() - 0.5) * 1000, 0, -rnd() * 5000))
  g.add(im)
  const t1 = performance.now()
  const r = sweepClearance(g, rc)
  const sweepMs = performance.now() - t1
  expect(r.count).toBeGreaterThan(0)
  expect(ruleMs, `rule ${ruleMs.toFixed(0)} ms`).toBeLessThan(200)
  expect(sweepMs, `sweep ${sweepMs.toFixed(0)} ms`).toBeLessThan(700)
})
