import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { mixHex } from '../shared/biome-look'
import { BIOME_IDS, PALETTES, type BiomeId } from '../shared/biome-palette'
import { KIT, rowOf, toneHex } from '../v2/verge-kit'
import { SMUDGE_CAP_TRIS, STROKE_LIFT_M, STROKE_TRIS, strokeRing, type SmudgeEnv, type Stroke } from '../v2/smudges'
import { chargedExtrasTris, TriAcc } from './cell-extras'
import { emptySmudgeStats, LineProbe, layStroke, laySmudges, smudgeHex, smudgesOffIn, type LayEnv } from './cell-smudges'
import { linePalette } from './cell-lines'
import { appendToBuildings, buildingLod } from './cell-buildings'

const drain = <T>(g: Generator<unknown, T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}
const hills = (x: number, z: number) => 300 + 18 * Math.sin(x / 90) + 12 * Math.cos(z / 70)
const stroke = (over: Partial<Stroke> = {}): Stroke => ({ x: 200, z: 500, len: 5, wid: 2, yaw: 0.4, kind: 'shrub', jit: 0.5, k: 0.2, cluster: 11, prio: 0.3, ...over })
const lay = (biome: BiomeId = 'garrigue', over: Partial<LayEnv> = {}): LayEnv => ({ groundY: hills, biomeAt: () => biome, season: 'summer', paintAt: (_x, _z, o) => o.set(PALETTES.garrigue.meadow), ...over })
const verts = (p: number[]): Array<[number, number, number]> => {
  const out: Array<[number, number, number]> = []
  for (let i = 0; i < p.length; i += 3) out.push([p[i], p[i + 1], p[i + 2]])
  return out
}

describe('smudge strokes (F6)', () => {
  it('a stroke is 6 triangles lying on the ground, wound upward, the lift above the drawn ground', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    layStroke(acc, stroke(), lay(), new Map())
    expect(acc.p.length / 9).toBe(STROKE_TRIS)
    expect(acc.c.length).toBe(acc.p.length)
    const v = verts(acc.p)
    for (const [x, y, z] of v) expect(y).toBeCloseTo(hills(x, z) + STROKE_LIFT_M, 6)
    for (let t = 0; t < v.length; t += 3) {
      const [a, b, c] = [v[t], v[t + 1], v[t + 2]]
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
      const wx = c[0] - a[0], wy = c[1] - a[1], wz = c[2] - a[2]
      const ny = uz * wx - ux * wz
      const nx = uy * wz - uz * wy
      const nz = ux * wy - uy * wx
      // Facing up: y dominant and positive
      expect(ny).toBeGreaterThan(0)
      expect(ny).toBeGreaterThan(Math.hypot(nx, nz))
    }
  })

  it('stroke ring stays within the stroke size (2-6 m long, 1-3 m wide, +-10 % hand-cut edge)', () => {
    const s = stroke({ len: 6, wid: 3, yaw: 0 })
    const r = strokeRing(s)
    const xs = r.map((p) => p[0] - s.x)
    const zs = r.map((p) => p[1] - s.z)
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(6 * 1.1 + 1e-6)
    expect(Math.max(...zs) - Math.min(...zs)).toBeLessThanOrEqual(3 * 1.1 + 1e-6)
  })

  it('colours come from the palette rows only: shrub = the kit dome tone, hedge and lavender = the lines, meadow = the ground paint', () => {
    for (const b of BIOME_IDS) {
      const row = rowOf(b)
      const dome = KIT[b].find((e) => e.shape === 'dome')!
      for (const k of [0, 0.9]) expect(smudgeHex('shrub', b, 'summer', k, null).toLowerCase()).toBe(toneHex(dome.tone, row, k).toLowerCase())
      expect(smudgeHex('hedge', b, 'summer', 0, null).toLowerCase()).toBe('#' + linePalette(b, 'summer').hedge.getHexString())
      expect(smudgeHex('lavender', b, 'summer', 0, null).toLowerCase()).toBe('#' + linePalette(b, 'summer').lavender.getHexString())
    }
    const paint = new THREE.Color(PALETTES['alpine-valley'].meadow)
    const light = new THREE.Color(smudgeHex('meadowLight', 'alpine-valley', 'summer', 0, paint))
    const dark = new THREE.Color(smudgeHex('meadowDark', 'alpine-valley', 'summer', 0, paint))
    const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
    expect(lum(light)).toBeGreaterThan(lum(paint))
    expect(lum(dark)).toBeLessThan(lum(paint))
    expect(smudgeHex('meadowLight', 'alpine-valley', 'summer', 0, paint)).toBe(mixHex('#' + paint.getHexString(), '#ffffff', 0.12))
  })

  it('winter and autumn tone the shrub toward the earth row like the hedge', () => {
    const w = new THREE.Color(smudgeHex('shrub', 'alpine-valley', 'winter', 0, null))
    const s = new THREE.Color(smudgeHex('shrub', 'alpine-valley', 'summer', 0, null))
    expect(w.getHex()).not.toBe(s.getHex())
  })

  it('value jitter is +-6 % around the tone', () => {
    const base = new THREE.Color(smudgeHex('shrub', 'garrigue', 'summer', 0.2, null))
    for (const jit of [0, 1]) {
      const acc = { p: [] as number[], c: [] as number[] }
      layStroke(acc, stroke({ jit, k: 0.2 }), lay(), new Map())
      const r = acc.c[0] / base.r
      expect(Math.abs(r - 1)).toBeLessThanOrEqual(0.0601)
    }
  })

  it('the switch: only ?w3dsmudges=off with the dev hooks', () => {
    expect(smudgesOffIn('?w3dsmudges=off', true)).toBe(true)
    expect(smudgesOffIn('?w3dsmudges=off&w3ddev=1', false)).toBe(true)
    expect(smudgesOffIn('?w3dsmudges=off', false)).toBe(false)
    expect(smudgesOffIn('', true)).toBe(false)
    expect(smudgesOffIn('?w3dlines=off', true)).toBe(false)
  })

  it('line probe: nearest distance and kind, 8 m bins', () => {
    const lp = new LineProbe()
    lp.addLine([[0, 0], [40, 0]], true)
    lp.addLine([[0, 30], [40, 30]], false)
    const near = lp.near(20, 3, 10)!
    expect(near.hedge).toBe(true)
    expect(near.d).toBeCloseTo(3, 0)
    expect(lp.near(20, 15, 10)).toBeNull()
    expect(lp.near(20, 27, 10)!.hedge).toBe(false)
    expect(lp.near(20, 3, 2)).toBeNull()
  })
})

describe('laySmudges (F6)', () => {
  const env = (over: Partial<SmudgeEnv> = {}): SmudgeEnv => ({
    bounds: { minX: -900, minZ: 0, maxX: 900, maxZ: 1800 },
    roadDist: (x) => Math.abs(x),
    routeDist: undefined,
    groundAt: () => 'open',
    biomeAt: () => 'alpine-valley' as BiomeId,
    heightAt: hills,
    clear: () => true,
    snowLineAt: () => Infinity,
    lineNear: () => null,
    density: 2.2,
    lean: false,
    ...over,
  })
  const run = (over: Partial<SmudgeEnv> = {}, sphere: THREE.Sphere | null = null) => {
    const acc = { p: [] as number[], c: [] as number[] }
    const st = drain(laySmudges({ ...env(over), groundY: hills, season: 'summer', paintAt: (_x, _z, o) => o.set(PALETTES['alpine-valley'].meadow), acc, sphere }))
    return { st, acc }
  }

  it('lays the planned strokes: tris = 6 x drawn, under the cap, kinds counted', () => {
    const { st, acc } = run()
    expect(st.drawn).toBeGreaterThan(100)
    expect(st.tris).toBe(st.drawn * STROKE_TRIS)
    expect(acc.p.length / 9).toBe(st.tris)
    expect(st.tris).toBeLessThanOrEqual(SMUDGE_CAP_TRIS)
    expect(Object.values(st.by).reduce((a, b) => a + b, 0)).toBe(st.drawn)
    expect(st.clusters).toBeGreaterThan(20)
  })

  it('stays inside the host bounds: a small sphere keeps strokes out, so the host never grows', () => {
    const sphere = new THREE.Sphere(new THREE.Vector3(200, 300, 500), 120)
    const { st, acc } = run({}, sphere)
    expect(st.drawn).toBeLessThan(run().st.drawn)
    for (const [x, y, z] of verts(acc.p)) expect(new THREE.Vector3(x, y, z).distanceTo(sphere.center)).toBeLessThanOrEqual(sphere.radius + 1e-6)
  })

  it('the host: with the strokes in the accumulator the bounding sphere is today\'s (TriAcc.sphere is the sphere the geometry gets)', () => {
    const acc = new TriAcc()
    acc.add([0, 0, 0, 10, 0, 0, 0, 5, 10], [1, 1, 1, 1, 1, 1, 1, 1, 1])
    acc.add([300, 20, 40, 310, 20, 40, 300, 25, 50], [1, 1, 1, 1, 1, 1, 1, 1, 1])
    const s = acc.sphere()!
    const g = acc.geometry()!
    expect(s.center.distanceTo(g.boundingSphere!.center)).toBeLessThan(1e-4)
    expect(s.radius).toBeCloseTo(g.boundingSphere!.radius, 3)
    expect(new TriAcc().sphere()).toBeNull()
  })

  it('smudge triangles are not charged to the ledger: the charge is the props minus lines minus smudges', () => {
    // props 5000 incl. 800 lines and 300 smudges: the account carries 3900 (+ cables/blades)
    expect(chargedExtrasTris(5000, 800 + 300, 0, 0)).toBe(3900)
    expect(chargedExtrasTris(5000, 800 + 300, 40, 60)).toBe(4000)
  })

  it('off or empty: the stats are the empty ones', () => {
    const e = emptySmudgeStats()
    expect(e.drawn).toBe(0)
    expect(e.tris).toBe(0)
    expect(e.into).toBe('none')
    expect(run({ density: 1.2 }).st.drawn).toBe(0)
  })
})

describe('a second append to the buildings mesh (lines, then smudges)', () => {
  it('keeps the first tail drawn', () => {
    const tris = 20
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(1), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(0.5), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(0.2), 3))
    g.setAttribute('aWin', new THREE.BufferAttribute(new Int16Array(tris * 12), 4))
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    const twins = [[0, 0, 2, 5, 0, 10]]
    m.userData.bldLod = buildingLod(g, 10, twins)
    m.userData.bldLodArgs = { mainTris: 10, twins, fades: [] }
    const tri = (n: number) => ({ p: Array.from({ length: n }, () => [0, 0, 0, 0, 0, 1, 1, 0, 0]).flat(), c: new Array<number>(n * 9).fill(0.5) })
    appendToBuildings(m, tri(4).p, tri(4).c)
    appendToBuildings(m, tri(6).p, tri(6).c)
    const g2 = m.geometry
    const a = g2.getIndex()!.array
    const drawn = new Set<number>()
    for (let i = 0; i < g2.drawRange.count; i += 3) drawn.add(a[i] / 3)
    for (let k = 20; k < 30; k++) expect(drawn.has(k)).toBe(true)
  })
})
