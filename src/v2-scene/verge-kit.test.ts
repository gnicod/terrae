import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { createKitMat, buildKit, kitBytes, kitShapeTris } from './verge-kit'
import { KIT_REACH_M, KIT_SECTOR_M, KIT_TRIS, type KitItem, type KitShape } from '../v2/verge-kit'

const item = (x: number, z: number, shape: KitShape, variant = 0): KitItem => ({
  x, y: 100, z, yaw: 0.3, sx: 1.2, sy: 1, sz: 1.1, shape, variant, tone: 'rock', jit: 0.5, k: 0.2, pick: 1, run: 0, s: x,
})
const run = <T>(g: Generator<unknown, T>): T => {
  let r = g.next()
  while (!r.done) r = g.next()
  return r.value
}

describe('verge kit meshes', () => {
  it('has the spec triangle counts and about 40 KB of geometry at most', () => {
    for (const shape of ['boulder', 'dome', 'stone'] as const) {
      for (let v = 0; v < 3; v++) expect(kitShapeTris(shape, v, false)).toBe(KIT_TRIS[shape].full[v])
      expect(kitShapeTris(shape, 0, true)).toBe(KIT_TRIS[shape].low)
    }
    expect(kitBytes()).toBeLessThan(40_000)
  })
  it('merges a 160 m sector into one mesh, full mesh and twin of every object, vertex coloured, facets only', () => {
    const items = [item(10, 5, 'boulder'), item(40, -6, 'dome', 2), item(70, 6, 'stone'), item(200, 5, 'boulder', 1)]
    const kit = run(buildKit(items, createKitMat(), undefined))
    expect(kit.sectors).toHaveLength(2)
    expect(kit.group.children).toHaveLength(2)
    const first = kit.sectors[0]
    expect(first.items).toHaveLength(3)
    const g = first.mesh.geometry
    const expectTris = 12 + 8 + (40 + 12) + (6 + 2)
    expect(g.getAttribute('position').count / 3).toBe(expectTris)
    expect(g.getAttribute('color').count).toBe(g.getAttribute('position').count)
    expect(g.getAttribute('aKit').itemSize).toBe(4)
    expect(g.getIndex()).toBeNull()
    expect(first.mesh.castShadow).toBe(false)
    // Every object is at its place
    const pos = g.getAttribute('position')
    let near = 0
    for (let i = 0; i < pos.count; i++) if (Math.hypot(pos.getX(i) - 10, pos.getZ(i) - 5) < 2.5) near++
    expect(near).toBeGreaterThan(10)
  })
  it('the sector shows only in reach and the sectors are 160 m wide', () => {
    const kit = run(buildKit([item(10, 5, 'boulder'), item(500, 5, 'boulder')], createKitMat(), undefined))
    kit.lod(0, 0)
    expect(kit.sectors.map((s) => s.mesh.visible)).toEqual([true, false])
    kit.lod(500 + KIT_REACH_M + 1, 0)
    expect(kit.sectors.map((s) => s.mesh.visible)).toEqual([false, false])
    expect(KIT_SECTOR_M).toBe(160)
  })
  it('a boulder sits on its place and a stone chunk is 2 m long', () => {
    const kit = run(buildKit([{ ...item(0, 0, 'stone'), yaw: 0, sy: 0.3 }], createKitMat(), undefined))
    const pos = kit.sectors[0].mesh.geometry.getAttribute('position')
    let zmin = Infinity
    let zmax = -Infinity
    for (let i = 0; i < 18; i++) {
      zmin = Math.min(zmin, pos.getZ(i))
      zmax = Math.max(zmax, pos.getZ(i))
    }
    expect(zmax - zmin).toBeCloseTo(2.2, 0)
  })
  it('the material is flat shaded with a screen-door fade between the mesh and its twin', () => {
    const m = createKitMat() as THREE.MeshLambertMaterial
    expect(m.flatShading).toBe(true)
    expect(m.vertexColors).toBe(true)
    expect(m.map).toBeNull()
    const sh = { vertexShader: '#include <begin_vertex>', fragmentShader: '#include <clipping_planes_fragment>\n#include <lights_lambert_pars_fragment>', uniforms: {} } as never as THREE.WebGLProgramParametersWithUniforms
    m.onBeforeCompile(sh, {} as THREE.WebGLRenderer)
    expect(sh.vertexShader).toContain('aKit')
    expect(sh.fragmentShader).toContain('discard')
    expect(sh.fragmentShader).toContain('smoothstep(60.0 - 10.0, 60.0')
    expect(sh.fragmentShader).toContain('smoothstep(150.0 - 10.0, 150.0')
  })
  it('repaint recolours without respawning', () => {
    const kit = run(buildKit([item(10, 5, 'boulder')], createKitMat(), undefined))
    const col = kit.sectors[0].mesh.geometry.getAttribute('color') as THREE.BufferAttribute
    const before = Array.from(col.array.slice(0, 9))
    const look = { mixAt: () => ({ a: 'garrigue', b: null, t: 0, w: 1 }) } as never
    run(kit.repaint(look))
    expect(Array.from(col.array.slice(0, 9))).not.toEqual(before)
    expect(kit.sectors[0].mesh.geometry.getAttribute('position').count).toBe(20 * 3 / 3 * 3)
  })
})
