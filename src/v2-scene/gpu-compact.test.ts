import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { setEngineDebug } from '../engine/debug'
import { compactIndex, resetUpNormals, upNormals } from './gpu-compact'

function grid(verts: number, u32 = true): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3))
  const idx = [0, 1, 2, verts - 3, verts - 2, verts - 1]
  g.setIndex(new THREE.BufferAttribute(u32 ? Uint32Array.from(idx) : Uint16Array.from(idx), 1))
  return g
}

afterEach(() => {
  setEngineDebug(null)
  resetUpNormals()
})

describe('GPU compaction (P3)', () => {
  it('re-types a small 32-bit index with the same values', () => {
    const g = grid(40000)
    const before = Array.from(g.index!.array)
    expect(compactIndex(g)).toBe(true)
    expect(g.index!.array).toBeInstanceOf(Uint16Array)
    expect(Array.from(g.index!.array)).toEqual(before)
    expect(g.index!.count).toBe(6)
  })
  it('keeps 32 bits at 65537 vertices, and the exact limit of 65536 shrinks', () => {
    expect(compactIndex(grid(65537))).toBe(false)
    const g = grid(65536)
    expect(compactIndex(g)).toBe(true)
    expect(g.index!.array[5]).toBe(65535)
  })
  it('leaves a 16-bit or a missing index alone', () => {
    expect(compactIndex(grid(100, false))).toBe(false)
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3))
    expect(compactIndex(g)).toBe(false)
  })
  it('shares one up-normal attribute and grows it for a bigger caller', () => {
    const a = upNormals(300)
    expect(upNormals(150)).toBe(a)
    for (let i = 0; i < 300; i += 3) expect([a.array[i], a.array[i + 1], a.array[i + 2]]).toEqual([0, 1, 0])
    const b = upNormals(3000)
    expect(b).not.toBe(a)
    expect(b.array.length).toBeGreaterThanOrEqual(3000)
    expect(Array.from(b.array.slice(0, 6))).toEqual([0, 1, 0, 0, 1, 0])
  })
  it('does nothing with gpuOff', () => {
    setEngineDebug({ gpuOff: true })
    const g = grid(100)
    expect(compactIndex(g)).toBe(false)
    expect(upNormals(30)).not.toBe(upNormals(30))
  })
})
