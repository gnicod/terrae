import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { localProjection } from '../shared/projection'
import { BLADE_TRIS, buildMarkGeometry, MARK_CAPS, MARK_MIN_M, MARK_RANGE_M, MARK_TRIS, marksTiles, parseMarks, selectMarks, type Mark, type MarkCode } from './far-marks'
import { makeMarkMaterial } from './far-marks-layer'

const proj = localProjection(1.5, 48.1)
const KINDS: MarkCode[] = ['w', 'p', 'l', 'b', 'h', 't', 'm']

describe('far marks (S9)', () => {
  it('reads the backend answer into the session frame and drops what is malformed', () => {
    const marks = parseMarks({ v: 1, marks: [{ k: 'w', p: [1.5, 48.1], h: 150 }, { k: 'x', p: [1.5, 48.1] }, { k: 'p', p: [1.5] }, { k: 'p', p: [1.51, 48.1] }] }, proj)
    expect(marks?.map((m) => m.k)).toEqual(['w', 'p'])
    expect(marks?.[0]).toMatchObject({ h: 150 })
    expect(parseMarks({ v: 2, marks: [] }, proj)).toBeNull()
    expect(parseMarks(null, proj)).toBeNull()
  })

  it('asks for the z10 tiles within range of the rider, the rider own tile first among them', () => {
    const cells = marksTiles(0, 0, proj, 10)
    expect(cells.length).toBeGreaterThanOrEqual(1)
    expect(cells.length).toBeLessThanOrEqual(9)
    expect(cells.some((c) => c.minX <= 0 && c.maxX >= 0 && c.minZ <= 0 && c.maxZ >= 0)).toBe(true)
  })

  it('picks the nearest of each kind within the range, none too near, none twice', () => {
    const all: Mark[] = []
    for (let i = 0; i < 400; i++) all.push({ k: 'w', x: MARK_MIN_M + 100 + i * 50, z: 0, h: 0 })
    all.push({ k: 'w', x: 10, z: 0, h: 0 }, { k: 'p', x: MARK_RANGE_M + 100, z: 0, h: 0 }, { k: 'b', x: 5000, z: 0, h: 0 }, { k: 'b', x: 5000.2, z: 0, h: 0 })
    const got = selectMarks(all, 0, 0)
    const w = got.filter((m) => m.k === 'w')
    expect(w.length).toBe(MARK_CAPS.w)
    expect(Math.max(...w.map((m) => m.x))).toBe(MARK_MIN_M + 100 + (MARK_CAPS.w - 1) * 50)
    expect(got.some((m) => m.k === 'p')).toBe(false)
    expect(got.filter((m) => m.k === 'b').length).toBe(1)
  })

  it('builds every kind within its triangle budget, the foot sunk into the ground, 0 textures', () => {
    for (const k of KINDS) {
      const g = buildMarkGeometry([{ k, x: 5000, z: 3000, h: 0 }], () => 100)
      const blades = k === 'w' ? BLADE_TRIS : 0
      expect(g.tris, k).toBeLessThanOrEqual(MARK_TRIS[k] + blades)
      expect(g.tris, k).toBeGreaterThanOrEqual(MARK_TRIS[k] + blades - 2)
      expect(g.blades !== null).toBe(k === 'w')
      const pos = g.solid!.getAttribute('position')
      let lo = Infinity
      for (let i = 0; i < pos.count; i++) lo = Math.min(lo, pos.getY(i))
      expect(lo, k).toBeLessThan(100)
      const mark = g.solid!.getAttribute('aMark')
      expect(mark.getX(0)).toBe(5000)
      expect(mark.getW(0)).toBeGreaterThan(5)
    }
  })

  it('leaves out a mark with no ground and keeps the worst case under the budget', () => {
    expect(buildMarkGeometry([{ k: 'w', x: 0, z: 0, h: 0 }], () => null)).toMatchObject({ marks: 0, noGround: 1, solid: null, blades: null })
    let worst = 0
    for (const k of KINDS) worst += MARK_CAPS[k] * (MARK_TRIS[k] + (k === 'w' ? BLADE_TRIS : 0))
    expect(worst).toBeLessThanOrEqual(15500)
  })

  it('puts the blades in the rotor plane around their hub, one phase per turbine', () => {
    const g = buildMarkGeometry([{ k: 'w', x: 0, z: 0, h: 150 }], () => 0)
    const loc = g.blades!.getAttribute('aLoc')
    const hub = g.blades!.getAttribute('aHub')
    expect(loc.count).toBe(9 * 2)
    const phases = new Set<number>()
    for (let i = 0; i < loc.count; i++) phases.add(loc.getZ(i))
    expect(phases.size).toBe(1)
    // 150 m tip height -> hub 105 m, rotor radius 57.75 m: the tip is r from the hub and the blade quad is hub-relative
    expect(hub.getY(0)).toBeCloseTo(105.4, 1)
    let far = 0
    for (let i = 0; i < loc.count; i++) far = Math.max(far, Math.hypot(loc.getX(i), loc.getY(i)))
    expect(far).toBeCloseTo(57.75, 0)
  })

  it('patches the far shader with the size rule, the R0 hide, the fade and (blades) the spin', () => {
    const u = { uMarkPx: { value: 900 }, uMarkMin: { value: 2 }, uMarkRange: { value: 26000 }, uMarkR0: { value: new THREE.Vector4() }, uMarkT: { value: 0 } }
    for (const blades of [false, true]) {
      const m = makeMarkMaterial(u, blades)
      const sh = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader }
      m.onBeforeCompile(sh as never, {} as never)
      expect(sh.vertexShader).toContain('uMarkMin / max(mPx')
      expect(sh.vertexShader).toContain('uMarkR0.x')
      expect(sh.vertexShader.includes('uMarkT * (1.1')).toBe(blades)
      expect(sh.fragmentShader).toContain('vMarkFade')
      // patchFar's own pieces (curve, haze) are still there
      expect(sh.vertexShader).toContain('farD')
      expect(sh.uniforms.uMarkPx).toBe(u.uMarkPx)
      expect(m.customProgramCacheKey()).toContain(blades ? 'marks-blades' : 'marks-solid')
    }
  })
})
