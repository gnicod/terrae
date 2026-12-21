import { describe, expect, it } from 'vitest'
import { RoadNetwork } from './road-network'
import { repairGrades, roundJunctionRamps } from './junction-ramps'
import { MOUTH_FLAT_M, easeMany, profileWay, type Profile } from './road-profile'

function peak({ s, y }: Profile) {
  let worst = 0
  for (let i = 1; i < s.length; i++) worst = Math.max(worst, Math.abs((y[i] - y[i - 1]) / (s[i] - s[i - 1])))
  return worst
}

describe('junction vertical curves', () => {
  it('reserves the junction mouths on a steep preview link and holds both anchors', () => {
    const x = [0, 2, 4, 8, 12, 16, 18, 20]
    const profile = profileWay({ x, z: x.map(() => 0) }, d => 700 + d / 10, 'secondary')
    const raw = { ...profile, y: Float32Array.from(profile.s, s => 700 + s / 10) }
    const fit = repairGrades(raw, x.map(d => d + 1), id => id === 1 || id === 21)
    expect(fit.y[0]).toBe(700)
    expect(fit.y[fit.y.length - 1]).toBe(702)
    expect(fit.y[fit.nodeAt[2]]).toBeLessThan(700.17)
    expect(fit.y[fit.nodeAt[5]]).toBeGreaterThan(701.83)
    expect(peak(fit)).toBeLessThan(.161)
  })

  it.each([0.08, -0.08, 0.14, -0.14])('keeps the rise and trainer slope on an irregular %s grade', grade => {
    const x = [0, 9, 17, 26, 29, 34, 41, 106, 250, 400]
    const p = profileWay({ x, z: x.map(() => 0) }, d => 700 + grade * d, 'secondary')
    const raw = easeMany(p, [{ node: 0, flat: MOUTH_FLAT_M, y: 700 }, { node: 8, y: 700 + grade * 250 }])
    const heights = raw.y.slice()
    const { surface, ridden } = roundJunctionRamps(raw, x.map(d => d + 1), id => id === 1 || id === 251)!
    expect(peak(raw)).toBeGreaterThan(0.25)
    expect(peak(surface)).toBeLessThan(Math.abs(grade) * 1.8)
    expect(raw.y).toEqual(heights)
    for (let i = 0; i < raw.s.length; i++) {
      if (raw.s[i] <= MOUTH_FLAT_M || raw.s[i] >= 150) expect(surface.y[i]).toBe(raw.y[i])
      expect(ridden.y[i]).toBeCloseTo(700 + grade * raw.s[i], 3)
      if (i) expect((surface.y[i] - surface.y[i - 1]) * grade).toBeGreaterThanOrEqual(-1e-8)
    }
  })

  it('keeps both junction cuts on a short climb with two overlapping approaches', () => {
    const x = [0, 6, 12.5, 19, 25, 32, 38, 47, 51, 56, 64]
    const p = profileWay({ x, z: x.map(() => 0) }, d => 305 + d / 16, 'residential')
    const raw = easeMany(p, [{ node: 0, flat: 28, y: 305 }, { node: x.length - 1, flat: 28, y: 309 }])
    const { surface } = roundJunctionRamps(raw, x.map(d => d + 1), id => id === 1 || id === 65)!
    expect(peak(surface)).toBeLessThan(0.18)
    for (let i = 0; i < raw.s.length; i++) {
      if (raw.s[i] <= 12 || raw.s[i] >= 52) expect(surface.y[i]).toBe(raw.y[i])
    }
  })

  it('keeps the Alpe connector level at both cuts with sparse stations, including after a bake', () => {
    const x = [0, 24.411, 40.95, 47.973]
    const arm = { id: 1, k: 'secondary', osm: [10, 11, 12, 13], x, z: x.map(() => 0) }
    const make = () => {
      const net = new RoadNetwork()
      net.smooth = false
      return net
    }
    const start = 719.171
    const end = 722.799
    const net = make()
    const bounds = { minX: -5, minZ: -5, maxX: 55, maxZ: 5 }
    const cross = (at: number, id: number, node: number) => ({
      id, k: 'primary', osm: [100 + id, node, 200 + id], x: [at, at, at], z: [-50, 0, 50],
    })
    net.ensureProfiles({
      graph: { ways: [arm, cross(0, 2, 10), cross(x[3], 3, 13)] }, bounds,
      dem: { tryDemAt: d => start + (end - start) * d / x[3] },
    })
    const saved = net.solvedOf(arm.id)!
    expect(peak(saved.pre)).toBeGreaterThan(0.35)
    const loaded = make()
    loaded.loadSolved([arm], new Map([[arm.id, {
      raw: saved.raw, y: saved.pre.y, kind: new Uint8Array(saved.raw.length), straight: false, dive: false,
    }]]), [[10, start], [13, end]])
    for (const network of [net, loaded]) {
      const row = network.linesNear(bounds, 1).find(l => l.wayId === arm.id)!
      expect(peak(row.profile)).toBeLessThan(0.22)
      expect(row.sx.length).toBe(saved.raw.length + 2)
      expect(row.bench.length).toBe(row.sx.length)
      expect(network.heightAt(1, 12)).toBeCloseTo(start, 3)
      expect(network.heightAt(1, x[3] - 12)).toBeCloseTo(end, 3)
      for (let k = 0; k < x.length; k++) expect(row.sx[row.profile.nodeAt[k]]).toBeCloseTo(x[k], 4)
      expect(network.solvedOf(1)!.pre.y).toEqual(saved.pre.y)
      const ridden = network.ridingProfileOf(1)!
      for (let i = 0; i < row.sx.length; i++) {
        expect(row.profile.s[i]).toBeCloseTo(row.sx[i], 4)
        expect(ridden.y[i]).toBeCloseTo(start + (end - start) * row.sx[i] / x[3], 3)
      }
    }
  })

  it.each([true, false])('opens the Montaigu climb between one mouth and a through node, reversed %s', reverse => {
    const length = 33.85
    const x = [0, reverse ? length - 22.76 : 22.76, length]
    const arm = { id: 1, k: 'tertiary', osm: [10, 11, 12], x, z: x.map(() => 0) }
    const p = profileWay(arm, d => 273.13 - .086 * (reverse ? length - d : d), 'tertiary')
    const mouth = reverse ? 2 : 0
    const high = 273.508
    const low = 268.77
    const raw = easeMany(p, [{ node: mouth, flat: 28, y: high }, { node: 2 - mouth, y: low }])
    expect(peak(raw)).toBeGreaterThan(.30)
    const net = new RoadNetwork()
    net.smooth = false
    net.loadSolved([arm], new Map([[1, {
      raw: Float64Array.from(p.y), y: raw.y, kind: new Uint8Array(raw.y.length), straight: false, dive: false,
    }]]), [[arm.osm[mouth], high], [arm.osm[2 - mouth], low]])
    const row = net.linesNear({ minX: -5, minZ: -5, maxX: 45, maxZ: 5 }, 1)[0]
    expect(peak(row.profile)).toBeLessThanOrEqual(.2501)
    for (let k = 0; k < x.length; k++) expect(row.sx[row.profile.nodeAt[k]]).toBeCloseTo(x[k], 4)
    for (const d of [0, 7, 11.99]) expect(net.heightAt(1, reverse ? length - d : d)).toBeCloseTo(high, 3)
    expect(net.heightAt(1, reverse ? 0 : length)).toBeCloseTo(low, 3)
    expect(peak(net.ridingProfileOf(1)!)).toBeCloseTo((high - low) / length, 4)
    expect(net.solvedOf(1)!.pre.y).toEqual(raw.y)
  })

  it('eases the Stelvio dip from both sides while keeping the three through nodes fixed', () => {
    const s = [12.08, 12.91, 16.27, 19.6, 21.27, 22.11, 22.98, 25.54, 29.94, 30.83]
    const p: Profile = {
      s: Float32Array.from(s),
      y: Float32Array.from([906.774, 906.696, 906.669, 906.645, 906.638, 906.415, 906.644, 906.67, 906.721, 906.755]),
      nodeAt: Int32Array.from([0, 5, 9]), kind: s.map(() => 'ground'), cls: 'tertiary', straight: false,
    }
    expect(peak(p)).toBeGreaterThan(0.26)
    const { surface, ridden } = roundJunctionRamps(p, [1, 2, 3], () => true)!
    for (const q of [surface, ridden]) {
      expect(peak(q)).toBeLessThan(0.06)
      for (const i of p.nodeAt) expect(q.y[i]).toBe(p.y[i])
      expect(Math.min(...q.y)).toBe(p.y[5])
    }
    expect(roundJunctionRamps(p, [1, 2, 3], id => id !== 2)).toBeUndefined()
  })

  it('does not fit across a bridge, a tunnel, a summit or an unsolved end', () => {
    const x = [0, 100, 200]
    const p = profileWay({ x, z: [0, 0, 0] }, d => 100 + 0.08 * d, 'secondary')
    const raw = easeMany(p, [{ node: 0, flat: 28, y: 100 }])
    expect(roundJunctionRamps(raw, x, () => false)).toBeUndefined()
    for (const kind of ['bridge', 'tunnel'] as const) {
      const q = { ...raw, kind: raw.kind.map((k, i) => raw.s[i] >= 80 && raw.s[i] <= 110 ? kind : k) }
      const { surface } = roundJunctionRamps(q, [1, 2, 3], id => id === 1)!
      for (let i = 0; i < raw.s.length; i++) if (raw.s[i] >= 70) expect(surface.y[i]).toBe(raw.y[i])
    }
    raw.y[raw.nodeAt[1]] = 130
    expect(roundJunctionRamps(raw, [1, 2, 3], id => id === 1)).toBeUndefined()
  })
})
