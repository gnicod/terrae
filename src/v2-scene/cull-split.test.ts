import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { CULL_LAYER, cullBuckets, splitForCulling } from './cull-split'
import { meshTris } from './tri-count'

/** A flat n x n grid of quads over [0, size] in x and z, indexed */
function grid(n: number, size: number): THREE.BufferGeometry {
  const p: number[] = []
  const idx: number[] = []
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) p.push((i / n) * size, 0, (j / n) * size)
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const a = j * (n + 1) + i
      idx.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2)
    }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Array(p.length).fill(0.5), 3))
  g.setIndex(idx)
  g.computeBoundingSphere()
  return g
}

describe('cull split', () => {
  it('buckets every triangle once, by quadrant', () => {
    const g = grid(40, 1000)
    const b = cullBuckets(g.getAttribute('position').array, g.getIndex()!.array, 2)
    expect(b.length).toBe(4)
    expect(b.reduce((a, l) => a + l.length, 0)).toBe(40 * 40 * 2)
    for (const l of b) expect(l.length).toBe(20 * 20 * 2)
  })

  it('adds parts that share the attributes, with spheres of their own, and moves the full mesh off the camera layer', () => {
    const g = grid(40, 1000)
    const group = new THREE.Group()
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    mesh.userData.terrain = true
    group.add(mesh)
    const parts = splitForCulling(mesh)
    expect(parts.length).toBe(4)
    expect(group.children.length).toBe(5)
    expect(mesh.layers.isEnabled(CULL_LAYER)).toBe(true)
    expect(mesh.layers.isEnabled(0)).toBe(false)
    for (const m of parts) {
      expect(m.geometry.getAttribute('color')).toBe(g.getAttribute('color'))
      expect(m.userData.cullPart).toBe(true)
      expect(m.userData.terrain).toBe(true)
      // A quadrant of a 1000 m square: radius ~ 354 m, well under the full square's ~707 m
      expect(m.geometry.boundingSphere!.radius).toBeLessThan(360)
      expect(m.geometry.boundingSphere!.radius).toBeGreaterThan(350)
    }
    // The triangle count reads the full mesh once, not the parts
    expect(meshTris(group)).toBe(40 * 40 * 2)
  })

  it('leaves a small or non-indexed mesh alone', () => {
    const group = new THREE.Group()
    const small = new THREE.Mesh(grid(4, 100), new THREE.MeshBasicMaterial())
    group.add(small)
    expect(splitForCulling(small)).toEqual([])
    expect(small.layers.isEnabled(0)).toBe(true)
    const flat = new THREE.Mesh(grid(40, 1000).toNonIndexed(), new THREE.MeshBasicMaterial())
    group.add(flat)
    expect(splitForCulling(flat)).toEqual([])
  })
})
