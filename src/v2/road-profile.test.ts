import { describe, expect, it } from 'vitest'
import { GRADE_CAP, GRADE_CHANGE_PER_STEP, ease, easeMany, median5, profileAt, profileClass, profileWay, sampleWay, type Profile } from './road-profile'

/** A straight way along +x from x0, one vertex every `step` m */
function straightWay(len: number, step = 50, x0 = 0, z0 = 0) {
  const n = Math.floor(len / step) + 1
  const x = new Float64Array(n)
  const z = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    x[i] = x0 + i * step
    z[i] = z0
  }
  return { x, z }
}

/** Largest grade change between two steps, scaled to a 10 m step */
function maxGradeChange(p: Profile): number {
  let worst = 0
  for (let i = 2; i < p.s.length; i++) {
    const d0 = p.s[i - 1] - p.s[i - 2]
    const d1 = p.s[i] - p.s[i - 1]
    const g0 = (p.y[i - 1] - p.y[i - 2]) / d0
    const g1 = (p.y[i] - p.y[i - 1]) / d1
    worst = Math.max(worst, (Math.abs(g1 - g0) / ((d0 + d1) / 2)) * 10)
  }
  return worst
}

const maxGrade = (p: Profile) => {
  let worst = 0
  for (let i = 1; i < p.s.length; i++) worst = Math.max(worst, Math.abs((p.y[i] - p.y[i - 1]) / (p.s[i] - p.s[i - 1])))
  return worst
}

describe('sampling', () => {
  it('samples every 10 m plus every node', () => {
    const w = straightWay(100, 33)
    const s = sampleWay(w.x, w.z)
    expect(s.total).toBeCloseTo(99, 6)
    for (let i = 0; i < w.x.length; i++) expect(s.s[s.nodeAt[i]]).toBeCloseTo(i * 33, 6)
    for (let i = 1; i < s.s.length; i++) expect(s.s[i]).toBeGreaterThan(s.s[i - 1])
    // 10 m grid between nodes, a grid sample within 2 m of a node is dropped
    expect(Array.from(s.s).filter((v) => v % 10 === 0 && v > 0 && v < 99).length).toBeGreaterThanOrEqual(7)
  })

  it('maps class names', () => {
    expect(profileClass('trunk_link')).toBe('motorway')
    expect(profileClass('unclassified')).toBe('tertiary')
    expect(profileClass('living_street')).toBe('residential')
    expect(profileClass('track')).toBe('path')
  })

  it('median of 5 removes a one-sample spike', () => {
    const m = median5([0, 0, 50, 0, 0, 0])
    expect(Array.from(m)).toEqual([0, 0, 0, 0, 0, 0])
  })
})

describe('profileWay', () => {
  it('removes DEM spikes', () => {
    const w = straightWay(600)
    const dem = (x: number) => 100 + 0.05 * x + (Math.abs(x - 300) < 6 ? 40 : 0)
    const p = profileWay(w, dem, 'secondary')
    const clean = (x: number) => 100 + 0.05 * x
    for (let i = 0; i < p.s.length; i++) expect(Math.abs(p.y[i] - clean(p.s[i]))).toBeLessThan(2)
  })

  it('keeps the climb of a steady road', () => {
    const w = straightWay(3000)
    const p = profileWay(w, (x) => 500 + 0.07 * x, 'primary')
    expect(p.y[p.y.length - 1] - p.y[0]).toBeCloseTo(210, 0)
    expect(maxGrade(p)).toBeLessThan(0.075)
  })

  it('keeps hairpins continuous: no grade jump above 4 % per 10 m on a steep slope', () => {
    // legs of 200 m at ~10 % across a 30 % slope, joined by 20 m turns going straight up the slope
    const xs: number[] = []
    const zs: number[] = []
    let x = 0
    let z = 0
    let dir = 1
    for (let leg = 0; leg < 6; leg++) {
      for (let i = 0; i < 4; i++) {
        xs.push(x)
        zs.push(z)
        x += dir * 47
        z -= 16
      }
      for (let i = 0; i < 2; i++) {
        xs.push(x)
        zs.push(z)
        z -= 10
      }
      dir = -dir
    }
    const way = { x: Float64Array.from(xs), z: Float64Array.from(zs) }
    const dem = (_x: number, zz: number) => 300 - 0.3 * zz
    const p = profileWay(way, dem, 'tertiary')
    expect(maxGradeChange(p)).toBeLessThanOrEqual(GRADE_CHANGE_PER_STEP + 1e-4)
    expect(maxGrade(p)).toBeLessThanOrEqual(GRADE_CAP.tertiary + 1e-4)
    // the climb is still there (within a few %)
    const rise = 0.3 * (zs[0] - zs[zs.length - 1])
    expect(p.y[p.y.length - 1] - p.y[0]).toBeGreaterThan(rise * 0.9)
  })

  it('reads the DEM along the way, not the pixel under a crossing', () => {
    // a loop that crosses itself; the DEM differs per pass through a function of the way position only if
    // it were read by arc length - here it is a plain surface, so both passes read the same height and the
    // profile stays continuous at the crossing (no jump above the change limit)
    const pts: Array<[number, number]> = []
    for (let a = 0; a <= 2 * Math.PI * 1.25; a += 0.12) pts.push([200 * Math.sin(2 * a), 100 * Math.sin(a)])
    const way = { x: Float64Array.from(pts.map((p) => p[0])), z: Float64Array.from(pts.map((p) => p[1])) }
    const p = profileWay(way, (x, z) => 400 + 0.03 * x - 0.02 * z, 'residential')
    expect(maxGradeChange(p)).toBeLessThanOrEqual(GRADE_CHANGE_PER_STEP + 1e-4)
  })

  it('detects an untagged bridge over a valley', () => {
    const w = straightWay(1000)
    const valley = (x: number) => (Math.abs(x - 500) < 60 ? 35 * (1 - Math.abs(x - 500) / 60) ** 0.5 : 0)
    const dem = (x: number) => 600 - valley(x)
    const p = profileWay(w, dem, 'secondary')
    const bridge = Array.from(p.s).filter((_, i) => p.kind[i] === 'bridge')
    expect(bridge.length).toBeGreaterThan(5)
    expect(Math.min(...bridge)).toBeGreaterThan(400)
    expect(Math.max(...bridge)).toBeLessThan(600)
    // straight and level over the valley, nowhere near the valley floor
    for (let i = 0; i < p.s.length; i++) if (p.kind[i] === 'bridge') expect(p.y[i]).toBeGreaterThan(597)
    expect(p.kind[0]).toBe('ground')
  })

  it('draws a tagged bridge as a straight line between its end heights', () => {
    const w = { ...straightWay(300, 100), br: 1 as const }
    const dem = (x: number) => 200 + (x > 100 && x < 200 ? -30 : 0) + x * 0.02
    const p = profileWay(w, dem, 'primary')
    expect(p.straight).toBe(true)
    expect(new Set(p.kind)).toEqual(new Set(['bridge']))
    const slope = (p.y[p.y.length - 1] - p.y[0]) / (p.s[p.s.length - 1] - p.s[0])
    for (let i = 0; i < p.s.length; i++) expect(p.y[i]).toBeCloseTo(p.y[0] + slope * p.s[i], 3)
  })

  it('marks a cutting and a tunnel where the ground stands over the road', () => {
    const w = straightWay(2000)
    // a ridge 80 m high and 60 m wide in the road's way: 150 m of primary smoothing cuts through it
    const ridge = (x: number) => (Math.abs(x - 1000) < 30 ? 80 : 0)
    const p = profileWay(w, (x) => 300 + ridge(x), 'primary')
    expect(p.kind.includes('tunnel') || p.kind.includes('cutting')).toBe(true)
    const t = Array.from(p.kind).filter((k) => k === 'tunnel').length
    expect(t).toBeGreaterThan(0)
    const shallow = profileWay(w, (x) => 300 + (Math.abs(x - 1000) < 30 ? 30 : 0), 'primary')
    expect(shallow.kind.includes('cutting')).toBe(true)
    expect(shallow.kind.includes('tunnel')).toBe(false)
  })

  it('a tagged tunnel under low ground dives under it instead of floating over it or surfacing (J13)', () => {
    const w = { ...straightWay(600, 50), tu: 1 as const }
    // both portals at 100, the ground in between dips to 94: the straight line would float 6 m above it
    const dem = (x: number) => 100 - 6 * Math.sin((Math.PI * x) / 600)
    const p = profileWay(w, dem, 'primary')
    const mid = p.s.findIndex((v) => v >= 300)
    expect(p.kind[mid]).toBe('tunnel')
    expect(p.y[mid]).toBeLessThanOrEqual(94 - 6)
    // the portals are on the ground
    expect(p.y[0]).toBeCloseTo(100, 1)
    expect(p.y[p.y.length - 1]).toBeCloseTo(100, 1)
    expect(maxGrade(p)).toBeLessThanOrEqual(GRADE_CAP.primary + 1e-4)
    // a short underpass in flat ground stays nearly level but is a tunnel in its middle (the portal needs the kind)
    const flat = profileWay({ ...straightWay(120, 10), tu: 1 as const }, () => 50, 'secondary')
    const fm = flat.s.findIndex((v) => v >= 60)
    expect(flat.kind[fm]).toBe('tunnel')
    expect(flat.y[fm]).toBeLessThan(50 - 1)
    // J13b: a dived tunnel is drawn nowhere (no detached surface stub by its portals) and says so
    expect(flat.dive).toBe(true)
    expect(flat.kind.every((k) => k === 'tunnel')).toBe(true)
    expect(p.dive).toBe(true)
    // under a real hill it stays a tunnel at the line height
    const hill = profileWay(w, (x) => 100 + (x > 100 && x < 500 ? 40 : 0), 'primary')
    const hm = hill.s.findIndex((v) => v >= 300)
    expect(hill.kind[hm]).toBe('tunnel')
    expect(hill.y[hm]).toBeCloseTo(100, 0)
    expect(hill.dive).toBeUndefined()
  })

  it('a tagged tunnel under a shallow hill stays a tunnel from portal to portal (Montaigu, Chemin de Vatagna underpass)', () => {
    // 70 m underpass, portals on the ground at 100, 0.8 to 3 m of cover in between: the samples under less than TUNNEL_BURY_M
    // of ground surfaced as plain road and cut the tunnel into fragments with a portal mid-way
    const w = { ...straightWay(70, 10), tu: 1 as const }
    const cover = [0, 0.8, 1.6, 3, 2.4, 1.2, 0.6, 0]
    const p = profileWay(w, (x) => 100 + (cover[Math.round(x / 10)] ?? 0), 'residential')
    expect(p.kind.every((k) => k === 'tunnel')).toBe(true)
    expect(p.straight).toBe(true)
    expect(p.dive).toBeUndefined()
    for (const y of p.y) expect(y).toBeCloseTo(100, 1)
  })

  it('the ease keeps a dived tunnel under the ground (J13b, Tunnel de l\'Etoile 5 m over it once restraightened)', () => {
    const w = { ...straightWay(600, 50), tu: 1 as const }
    const dem = (x: number) => 100 - 6 * Math.sin((Math.PI * x) / 600)
    const p = profileWay(w, dem, 'primary')
    const e = easeMany(p, [{ node: 0, y: 100.5 }, { node: p.nodeAt.length - 1, y: 101 }])
    const mid = p.s.findIndex((v) => v >= 300)
    expect(e.y[mid]).toBeLessThanOrEqual(94 - 5)
    expect(e.y[0]).toBeCloseTo(100.5, 3)
  })

  it('clamps the grade per class', () => {
    const w = straightWay(2000)
    // 5 % climb with a 30 m step at x = 1000 (a 75 % wall): every class stays under its own cap
    const smooth = (u: number) => u * u * (3 - 2 * u)
    const dem = (x: number) => 100 + 0.05 * x + 30 * smooth(Math.max(0, Math.min(1, (x - 980) / 40)))
    const motor = profileWay(w, dem, 'motorway')
    const prim = profileWay(w, dem, 'primary')
    const res = profileWay(w, dem, 'residential')
    expect(maxGrade(motor)).toBeLessThanOrEqual(GRADE_CAP.motorway + 1e-4)
    expect(maxGrade(prim)).toBeLessThanOrEqual(GRADE_CAP.primary + 1e-4)
    expect(maxGrade(res)).toBeLessThanOrEqual(GRADE_CAP.residential + 1e-4)
    expect(maxGrade(motor)).toBeGreaterThan(GRADE_CAP.motorway - 1e-3)
    expect(maxGrade(res)).toBeGreaterThan(GRADE_CAP.primary)
    // the climb is kept
    expect(motor.y[motor.y.length - 1] - motor.y[0]).toBeCloseTo(130, 0)
  })

  it('clamps a gentle road to the cap exactly when the climb allows it', () => {
    const w = straightWay(2000)
    // 20 m wobble every 100 m on a 5 % climb: motorway cap 8 % must hold
    const p = profileWay(w, (x) => 100 + 0.05 * x + 6 * Math.sin(x / 15), 'motorway')
    expect(maxGrade(p)).toBeLessThanOrEqual(GRADE_CAP.motorway + 1e-4)
    expect(maxGradeChange(p)).toBeLessThanOrEqual(GRADE_CHANGE_PER_STEP + 1e-4)
  })

  it('survives a way with no DEM (NaN) and a two-vertex way', () => {
    const w = straightWay(100, 100)
    const p = profileWay(w, () => NaN, 'path')
    expect(Array.from(p.y).every((v) => v === 0)).toBe(true)
    const q = profileWay(w, (x) => 10 + x / 10, 'path')
    expect(profileAt(q, 0)).toBeCloseTo(10, 3)
    expect(profileAt(q, 100)).toBeCloseTo(20, 3)
    expect(profileAt(q, 50)).toBeCloseTo(15, 1)
  })
})

describe('ease', () => {
  const way = straightWay(600, 100)
  const p = profileWay(way, (x) => 200 + 0.03 * x, 'tertiary')

  it('puts the node exactly on the target and dies away over the ease length', () => {
    const node = 3
    const target = p.y[p.nodeAt[node]] + 1
    const e = ease(p, node, target)
    expect(e.y[e.nodeAt[node]]).toBeCloseTo(target, 5)
    // 60 m ease: nothing changes beyond it
    for (let i = 0; i < p.s.length; i++) if (Math.abs(p.s[i] - 300) > 61) expect(e.y[i]).toBeCloseTo(p.y[i], 4)
    // C0: no jump between neighbours bigger than the grade cap allows
    for (let i = 1; i < e.s.length; i++) expect(Math.abs(e.y[i] - e.y[i - 1])).toBeLessThanOrEqual((e.s[i] - e.s[i - 1]) * (GRADE_CAP.tertiary + 0.06))
  })

  it('respects the grade-change clamp', () => {
    for (const d of [3, 6, -6]) {
      const e = ease(p, 3, p.y[p.nodeAt[3]] + d)
      expect(maxGradeChange(e)).toBeLessThanOrEqual(GRADE_CHANGE_PER_STEP + 5e-3)
    }
  })

  it('eases bigger roads over a shorter stretch', () => {
    const q = profileWay(way, (x) => 200 + 0.03 * x, 'primary')
    const a = ease(q, 3, q.y[q.nodeAt[3]] + 0.5)
    const b = ease(p, 3, p.y[p.nodeAt[3]] + 0.5)
    const reach = (pr: Profile, base: Profile) => Math.max(...Array.from(pr.s).filter((_, i) => Math.abs(pr.y[i] - base.y[i]) > 0.05).map((v) => Math.abs(v - 300)))
    expect(reach(a, q)).toBeLessThan(reach(b, p))
  })

  it('blends two close nodes and keeps both heights', () => {
    const w = straightWay(300, 30)
    const q = profileWay(w, () => 100, 'residential')
    const e = easeMany(q, [{ node: 4, y: 102 }, { node: 6, y: 99 }])
    expect(e.y[e.nodeAt[4]]).toBeCloseTo(102, 5)
    expect(e.y[e.nodeAt[6]]).toBeCloseTo(99, 5)
  })

  it('keeps a tagged bridge straight when an end moves', () => {
    const w = { ...straightWay(300, 100), br: 1 as const }
    const q = profileWay(w, () => 50, 'primary')
    const e = easeMany(q, [{ node: 0, y: 53 }])
    expect(e.y[0]).toBeCloseTo(53, 5)
    const slope = (e.y[e.y.length - 1] - e.y[0]) / (e.s[e.s.length - 1] - e.s[0])
    for (let i = 0; i < e.s.length; i++) expect(e.y[i]).toBeCloseTo(e.y[0] + slope * e.s[i], 4)
  })

  it('a short way between two level mouths at different heights blends between them: flat at each mouth cut, no step between', () => {
    const n = 33
    const q: Profile = { s: Float32Array.from({ length: n }, (_, i) => i), y: Float32Array.from({ length: n }, (_, i) => 100 + i * 0.04), kind: new Array(n).fill('ground'), nodeAt: Int32Array.from([0, 32]), cls: 'path', straight: false }
    const e = easeMany(q, [{ node: 0, y: 100, flat: 28 }, { node: 1, y: 102.5, flat: 28 }])
    for (let i = 0; i <= 11; i++) expect(e.y[i]).toBeCloseTo(100, 1)
    for (let i = 21; i <= 32; i++) expect(e.y[i]).toBeCloseTo(102.5, 1)
    let worst = 0
    for (let i = 1; i < n; i++) worst = Math.max(worst, Math.abs(e.y[i] - e.y[i - 1]))
    expect(worst).toBeLessThan(0.5)
  })

  it('a mouth flat stops short of a plain node inside its reach and blends to it, no spike at the node (J13b, Tibidabo cycleway)', () => {
    // The cycleway 1316818048: s 0 2.5 5 7.14 11.07 12.74, nodes at 0 and 7.14 (69.86) and at 11.07 and 12.74 (68.6, mouths). Before
    // the fix: 69.86 68.6 68.6 69.86 68.6 68.6
    const s = [0, 2.5, 5, 7.14, 11.07, 12.74]
    const q: Profile = { s: Float32Array.from(s), y: Float32Array.from([67.7, 67.69, 67.69, 67.72, 67.81, 67.86]), kind: new Array(s.length).fill('ground'), nodeAt: Int32Array.from([0, 3, 4, 5]), cls: 'path', straight: false }
    const e = easeMany(q, [{ node: 0, y: 69.86 }, { node: 1, y: 69.86 }, { node: 2, y: 68.6, flat: 28 }, { node: 3, y: 68.6, flat: 28 }])
    expect(e.y[3]).toBeCloseTo(69.86, 4)
    expect(e.y[4]).toBeCloseTo(68.6, 4)
    // No sample between the two plain nodes drops to the mouth's level (the ease toward the next node may sag them a little)
    for (let i = 0; i <= 3; i++) expect(e.y[i]).toBeGreaterThan(69.2)
  })

  it('a plain node at the mouth level inside the flat does not cut it (J13b, Paris km 0.7 residential 4472367)', () => {
    const n = 31
    const q: Profile = { s: Float32Array.from({ length: n }, (_, i) => i), y: Float32Array.from({ length: n }, (_, i) => 44 + i * 0.05), kind: new Array(n).fill('ground'), nodeAt: Int32Array.from([0, 26, 30]), cls: 'residential', straight: false }
    const e = easeMany(q, [{ node: 0, y: 44 }, { node: 1, y: 45.32 }, { node: 2, y: 45.32, flat: 28 }])
    // The mouth cut reaches 6.9 m: level there
    for (let i = 20; i <= 30; i++) expect(e.y[i]).toBeCloseTo(45.32, 2)
  })
})

describe('mouth flats hold at the cut (JM, Montaigu junctions)', () => {
  const at = (e: Profile, sv: number) => {
    let i = 0
    while (i < e.s.length - 2 && e.s[i + 1] < sv) i++
    return e.y[i] + ((e.y[i + 1] - e.y[i]) * (sv - e.s[i])) / (e.s[i + 1] - e.s[i])
  }

  it('two mouths on a 19 m way: the cut just inside the reach reads the mouth level, not a sample past it (Montaigu 32,-2116)', () => {
    const s = [0, 2.5, 5, 7.5, 10, 11.5, 14, 16.5, 19]
    const q: Profile = { s: Float32Array.from(s), y: Float32Array.from(s.map((v) => 50 + v * 0.02)), kind: new Array(s.length).fill('ground'), nodeAt: Int32Array.from([0, 8]), cls: 'tertiary', straight: false }
    const e = easeMany(q, [{ node: 0, y: 50, flat: 28 }, { node: 1, y: 50.9, flat: 28 }])
    expect(at(e, 6.6)).toBeCloseTo(50, 3)
    expect(at(e, 19 - 6.6)).toBeCloseTo(50.9, 3)
    let worst = 0
    for (let i = 1; i < s.length; i++) worst = Math.max(worst, Math.abs(e.y[i] - e.y[i - 1]))
    // The flats take the sample past their reach (the cut is read between samples), which leaves the blend 2.5 m of the 2.8 m rise
    expect(worst).toBeLessThan(0.7)
  })
})

describe('profileWay keeps the climb (J13d)', () => {
  // A switchback climb: 300 m legs at 10 % with 60 m of 2 % in the turns, five legs (about 157 m of gain), with DEM noise of
  // +-1 m every 10 m on top, ridden as one secondary way
  const dem = (x: number) => {
    const leg = 360
    const k = Math.floor(x / leg)
    const r = x - k * leg
    const base = k * (300 * 0.1 + 60 * 0.02) + (r < 300 ? r * 0.1 : 30 + (r - 300) * 0.02)
    return 500 + base + Math.sin(x * 0.63) * 1
  }
  const truth = (x: number) => dem(x) - Math.sin(x * 0.63)
  const gain = (p: Profile, f: (s: number) => number) => {
    let road = 0
    let ref = 0
    for (let s = 10; s <= p.s[p.s.length - 1]; s += 10) {
      road += Math.max(0, profileAt(p, s) - profileAt(p, s - 10))
      ref += Math.max(0, f(s) - f(s - 10))
    }
    return [road, ref]
  }
  it('keeps at least 95 % of the gain and the steep legs at 10 % within 2 points', () => {
    const p = profileWay(straightWay(1800), (x) => dem(x), 'secondary')
    const [road, ref] = gain(p, truth)
    expect(road / ref).toBeGreaterThan(0.95)
    expect(road / ref).toBeLessThan(1.05)
    // the middle of a steep leg
    const g = (profileAt(p, 360 + 250) - profileAt(p, 360 + 50)) / 200
    expect(Math.abs(g - 0.1)).toBeLessThan(0.02)
    // no descent anywhere on a climb
    for (let s = 30; s <= 1800; s += 10) expect(profileAt(p, s) - profileAt(p, s - 30)).toBeGreaterThan(-0.3)
  })
})

describe('sag keeps the chord (J13d)', () => {
  it('a 3 m wide-30 m dip on a tertiary does not draw down and up', () => {
    const w = straightWay(400, 10)
    const dem = (x: number) => 200 - (Math.abs(x - 200) < 15 ? 3 * (1 - Math.abs(x - 200) / 15) : 0)
    const p = profileWay(w, dem, 'tertiary')
    let lo = Infinity
    for (let i = 0; i < p.y.length; i++) if (Math.abs(w.x[i] - 200) < 20) lo = Math.min(lo, p.y[i])
    expect(lo).toBeGreaterThan(199)
  })
})
