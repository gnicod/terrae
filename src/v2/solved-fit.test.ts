import { describe, expect, it } from 'vitest'
import { localProjection, metresPerDegLng } from '../shared/projection'
import { sampleCount, sampleWay, STEP_M } from './road-profile'
import { fitSolved, nearestStretch } from './solved-fit'
import type { SolvedWay } from './road-network'

// Ways near the Oisans (the plane game's start), as a bake from a route 0.85 degree south and this session see them
const WAYS: Array<{ lng: number[]; lat: number[] }> = [
  { lng: [6.0, 6.008, 6.015, 6.021, 6.03], lat: [45.05, 45.051, 45.0495, 45.052, 45.0515] },
  { lng: [6.01, 6.0135, 6.02, 6.0262], lat: [45.04, 45.043, 45.0441, 45.047] },
  { lng: [6.0, 6.004, 6.0101, 6.0187, 6.0212, 6.033, 6.0441], lat: [45.06, 45.0577, 45.0569, 45.0591, 45.0544, 45.0561, 45.0537] },
  { lng: [6.02, 6.0251, 6.0277, 6.0306], lat: [45.03, 45.0322, 45.0358, 45.0371] },
]
const BAKE_LAT = 44.6
const HERE_LAT = 45.05
const frame = (w: (typeof WAYS)[number], lat0: number) => {
  const p = localProjection(5.9, lat0)
  const pts = w.lng.map((lng, i) => p.toLocal(lng, w.lat[i]))
  return { x: pts.map((q) => q[0]), z: pts.map((q) => q[1]), p }
}
/** A height that depends on where the sample is on the ground, so both frames agree on it */
const heightAt = (lng: number, lat: number) => 1000 + (lng - 6) * 6000 + Math.sin(lat * 3000) * 5

function solvedIn(f: ReturnType<typeof frame>): SolvedWay {
  const s = sampleWay(f.x, f.z)
  const y = new Float32Array(s.s.length)
  const raw = new Float64Array(s.s.length)
  for (let i = 0; i < y.length; i++) {
    const [lng, lat] = f.p.toLngLat(s.x[i], s.z[i])
    y[i] = heightAt(lng, lat)
    raw[i] = y[i] - 1
  }
  return { y, raw, kind: new Uint8Array(s.s.length), straight: false, dive: false }
}

describe('fitSolved (GS1)', () => {
  const bakes = WAYS.map((w) => frame(w, BAKE_LAT))
  const heres = WAYS.map((w) => frame(w, HERE_LAT))
  const sols = bakes.map(solvedIn)
  const ours = heres.map((h) => sampleWay(h.x, h.z))

  it('the two frames sample the long way into different counts (why the fit exists)', () => {
    expect(sols[0].y.length).not.toBe(ours[0].s.length)
  })

  it('finds a stretch near the true one that gives the blob count', () => {
    const truth = metresPerDegLng(BAKE_LAT) / metresPerDegLng(HERE_LAT)
    const r = nearestStretch(heres[0].x, heres[0].z, ours[0].total, sols[0].y.length)
    expect(sampleWay(heres[0].x.map((v) => v * r), heres[0].z).s.length).toBe(sols[0].y.length)
    expect(Math.abs(r - truth) * ours[0].total).toBeLessThan(2 * STEP_M)
  })

  // The stretch is known to the count's resolution: a sample lands a few metres off along the way, about 0.5 m of height on
  // this 8% grade, and the nodes stay close
  it('reads the blob profile at our samples within a few dm', () => {
    const fit = fitSolved(heres[0].x, heres[0].z, ours[0], sols[0])
    expect(fit).not.toBeNull()
    expect(fit!.y.length).toBe(ours[0].s.length)
    let worst = 0
    for (let i = 0; i < ours[0].s.length; i++) {
      const [lng, lat] = heres[0].p.toLngLat(ours[0].x[i], ours[0].z[i])
      worst = Math.max(worst, Math.abs(fit!.y[i] - heightAt(lng, lat)))
    }
    expect(worst).toBeLessThan(1.2)
    const bakeNodes = sampleWay(bakes[0].x, bakes[0].z).nodeAt
    for (let k = 0; k < WAYS[0].lng.length; k++) expect(fit!.y[ours[0].nodeAt[k]]).toBeCloseTo(sols[0].y[bakeNodes[k]], 0)
    expect(fit!.raw[3]).toBeCloseTo(fit!.y[3] - 1, 3)
  })

  it('leaves a way alone when the counts match, or when no stretch in reach fits', () => {
    expect(fitSolved(heres[0].x, heres[0].z, ours[0], solvedIn(heres[0]))).toBeNull()
    const far = solvedIn(frame(WAYS[0], 20))
    expect(fitSolved(heres[0].x, heres[0].z, ours[0], far)).toBeNull()
  })
})

describe('sampleCount (GS1)', () => {
  it('counts what sampleWay samples, stretched, on random ways', () => {
    let seed = 7
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647
    const cum = new Float64Array(64)
    for (let t = 0; t < 300; t++) {
      const n = 2 + Math.floor(rnd() * 40)
      const x: number[] = [0]
      const z: number[] = [0]
      for (let i = 1; i < n; i++) {
        // short and long segments, a few repeated nodes
        const len = rnd() < 0.1 ? 0 : rnd() < 0.3 ? rnd() * 6 : rnd() * 80
        const a = rnd() * Math.PI * 2
        x.push(x[i - 1] + Math.cos(a) * len)
        z.push(z[i - 1] + Math.sin(a) * len)
      }
      for (const r of [1, 0.993, 1.0137]) expect(sampleCount(x, z, r, cum)).toBe(sampleWay(x.map((v) => v * r), z).s.length)
    }
  })

  it('a hint near the frame finds the same stretch class in fewer tries', () => {
    const h = WAYS.map((w) => frame(w, HERE_LAT))
    const b = WAYS.map((w) => frame(w, BAKE_LAT))
    const truth = metresPerDegLng(BAKE_LAT) / metresPerDegLng(HERE_LAT)
    for (let k = 0; k < WAYS.length; k++) {
      const s = sampleWay(h[k].x, h[k].z)
      const m = sampleWay(b[k].x, b[k].z).s.length
      if (m === s.s.length) continue
      const r = nearestStretch(h[k].x, h[k].z, s.total, m, truth)
      expect(sampleWay(h[k].x.map((v) => v * r), h[k].z).s.length).toBe(m)
      expect(Math.abs(r - truth) * s.total).toBeLessThan(2 * STEP_M)
    }
  })
})
