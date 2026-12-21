import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { runSync as drain } from '../shared/steps'
import { followMorph, GEOMORPH_S, morphAttributes, morphOffsetAt, morphWeight, outgoingTerrain, startMorph, withGeomorph } from './geomorph'
import { TerrainSampler } from '../v2/terrain-sampler'

const BOUNDS = { minX: 0, maxX: 100, minZ: 0, maxZ: 100 }

/** A flat square of two triangles at height y, colour c, normal straight up */
function square(y: number, c: number): THREE.Group {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, y, 0, 100, y, 0, 100, y, 100, 0, y, 100]), 3))
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3))
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(12).fill(c), 3))
  g.setIndex([0, 2, 1, 0, 3, 2])
  const group = new THREE.Group()
  group.userData.terrainMesh = new THREE.Mesh(g)
  return group
}

describe('geomorph', () => {
  it('eases from 1 to 0 over GEOMORPH_S with a smoothstep', () => {
    expect(morphWeight(10, 10)).toBe(1)
    expect(morphWeight(10 + GEOMORPH_S / 2, 10)).toBeCloseTo(0.5)
    expect(morphWeight(10 + GEOMORPH_S, 10)).toBe(0)
    expect(morphWeight(5, 10)).toBe(1)
  })

  it('samples the outgoing surface, pins the border, and starts at the swap', () => {
    // The new cell: a border vertex and two inner ones, 10 m under the R1 square
    const own = square(0, 0.2).userData.terrainMesh.geometry as THREE.BufferGeometry
    const xz = new Float32Array([0, 0, 100, 0, 100, 100, 0, 100])
    const out = drain(outgoingTerrain(square(10, 0.8), BOUNDS))!
    const m = drain(morphAttributes(own, xz, 1, out))
    expect(m.sampled).toBe(3)
    expect(Array.from(m.dy)).toEqual([0, 10, 10, 10])
    expect(m.maxDy).toBe(10)
    const c = own.getAttribute('aMorphC').array as Float32Array
    expect(c[0]).toBeCloseTo(0.2)
    expect(c[3]).toBeCloseTo(0.8)
    // Not swapped yet: the drawn ground is the R1 surface
    const smp = new TerrainSampler(xz, () => 0, [0, 2, 1, 0, 3, 2], BOUNDS, () => NaN)
    drain(smp.index())
    expect(morphOffsetAt(m, smp, 99, 99, 0)).toBeGreaterThan(9)
    startMorph(m, 100)
    expect((m.attr.array as Float32Array)[3]).toBe(100)
    expect(morphOffsetAt(m, smp, 99, 99, 100)).toBeGreaterThan(9)
    expect(morphOffsetAt(m, smp, 99, 99, 100 + GEOMORPH_S)).toBe(0)
  })

  it('a road mesh keeps its own colours and normals under the ease (never black at the swap)', () => {
    const own = square(0, 0.2).userData.terrainMesh.geometry as THREE.BufferGeometry
    const xz = new Float32Array([0, 0, 100, 0, 100, 100, 0, 100])
    const out = drain(outgoingTerrain(square(10, 0.8), BOUNDS))!
    const m = drain(morphAttributes(own, xz, 1, out))
    const smp = new TerrainSampler(xz, () => 0, [0, 2, 1, 0, 3, 2], BOUNDS, () => NaN)
    drain(smp.index())
    const road = square(0, 0.35).userData.terrainMesh.geometry as THREE.BufferGeometry
    drain(followMorph(road, m, smp))
    expect(Array.from(road.getAttribute('aMorphC').array)).toEqual(Array.from(road.getAttribute('color').array))
    expect(Array.from(road.getAttribute('aMorphN').array)).toEqual(Array.from(road.getAttribute('normal').array))
    expect((road.getAttribute('aMorph').array as Float32Array)[2]).toBeCloseTo(10)
  })

  it('with nothing to replace, the attributes are bound and never move', () => {
    const own = square(0, 0.2).userData.terrainMesh.geometry as THREE.BufferGeometry
    const m = drain(morphAttributes(own, new Float32Array([0, 0, 100, 0, 100, 100, 0, 100]), 0, null))
    expect(m.sampled).toBe(0)
    expect(morphWeight(0, m.start)).toBe(0)
    expect(own.getAttribute('aMorph')).toBeDefined()
  })

  it('patches the vertex shader and keys its program apart', () => {
    const mat = withGeomorph(new THREE.MeshLambertMaterial({ vertexColors: true }))
    expect(mat.customProgramCacheKey()).toContain('|morph')
    const sh = { vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: '', uniforms: {} as Record<string, THREE.IUniform> } as unknown as THREE.WebGLProgramParametersWithUniforms
    mat.onBeforeCompile(sh, {} as THREE.WebGLRenderer)
    expect(sh.vertexShader).toContain('transformed.y += aMorph.x * gpW')
    expect(sh.vertexShader).toContain('objectNormal = normalize(mix(objectNormal, aMorphN, gpW))')
    expect(sh.vertexShader).toContain('mix(vColor.rgb, aMorphC, gpW)')
    expect(sh.uniforms.uMorphClock).toBeDefined()
  })
})
