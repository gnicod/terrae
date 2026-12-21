import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { citySeatOf, reseatCities, type FarNearGround } from './far-city-seat'

// Three blocks 10 m high on far ground at 100 m (base 98.5, a 1.5 m sink), at x = 500, 1500 and 30000 (out of reach)
function mesh(): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3)
  const M = new THREE.Matrix4()
  const Q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.4)
  ;[500, 1500, 30000].forEach((x, i) => m.setMatrixAt(i, M.compose(new THREE.Vector3(x, 98.5, 0), Q, new THREE.Vector3(20, 11.5, 12))))
  m.geometry.setAttribute('aFade', new THREE.InstancedBufferAttribute(new Float32Array([0, 1, 1, 0, 1, 1, 0, 1, 1]), 3))
  return m
}

// Cells 1000 m wide along x; `live` maps a cell to its flat drawn height
function near(live: Map<number, number>): FarNearGround & { bump(): void } {
  let ep = 0
  const surfaces = new Map<number, { heightAt(x: number, z: number): number }>()
  return {
    epoch: () => ep,
    cellAt: (x) => Math.floor(x / 1000),
    surface: (c) => {
      const h = live.get(c)
      if (h === undefined) return null
      let s = surfaces.get(c)
      if (!s || s.heightAt(0, 0) !== h) surfaces.set(c, (s = { heightAt: () => h }))
      return s
    },
    bump: () => { ep++ },
  }
}

const seatOf = (m: THREE.InstancedMesh, i: number) => {
  const a = m.instanceMatrix.array
  return { base: a[16 * i + 13], top: a[16 * i + 13] + a[16 * i + 5], curve: (m.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute).getZ(i) }
}

describe('far city seat', () => {
  it('lifts the blocks of a live cell drawn above their far ground, keeps their height, drops the curve; gives the seat back when the cell goes', () => {
    const m = mesh()
    const live = new Map([[0, 108]])
    const g = near(live)
    const s = citySeatOf(m, g, { x: 0, z: 0 })
    expect(s.idx.length).toBe(2)
    expect(reseatCities(s, m, g)).toBe(true)
    const a = seatOf(m, 0)
    expect(a.top).toBeCloseTo(118, 4)
    expect(a.base).toBeCloseTo(98.5, 4)
    expect(a.curve).toBe(0)
    expect(seatOf(m, 1)).toEqual({ base: 98.5, top: 110, curve: 1 })
    expect(s.lifted).toBe(1)
    // Quiet frame: same epoch, nothing done
    expect(reseatCities(s, m, g)).toBe(false)
    // The cell goes: the block's own seat back
    live.delete(0)
    g.bump()
    expect(reseatCities(s, m, g)).toBe(true)
    expect(seatOf(m, 0)).toEqual({ base: 98.5, top: 110, curve: 1 })
    expect(s.lifted).toBe(0)
  })

  it('leaves a block on its far ground when the near ground is lower, and only touches the cells that changed', () => {
    const m = mesh()
    const live = new Map([[0, 90]])
    const g = near(live)
    const s = citySeatOf(m, g, { x: 0, z: 0 })
    reseatCities(s, m, g)
    expect(seatOf(m, 0)).toEqual({ base: 98.5, top: 110, curve: 1 })
    // Cell 1 comes live higher: only its block moves, its footprint reaches down to the lowest corner
    live.set(1, 120)
    g.bump()
    m.instanceMatrix.array[13] = -1
    reseatCities(s, m, g)
    expect(m.instanceMatrix.array[13]).toBe(-1)
    expect(seatOf(m, 1).top).toBeCloseTo(130, 4)
    expect(seatOf(m, 1).base).toBeCloseTo(98.5, 4)
  })

  it('stops a pass at its budget and finishes it on the next calls without a new epoch', () => {
    const m = mesh()
    const g = near(new Map([[0, 108], [1, 120]]))
    const s = citySeatOf(m, g, { x: 0, z: 0 })
    expect(reseatCities(s, m, g, 0)).toBe(true)
    expect(s.pending).toBe(true)
    expect(s.lifted).toBe(1)
    expect(reseatCities(s, m, g, 0)).toBe(true)
    expect(s.pending).toBe(false)
    expect(s.lifted).toBe(2)
    expect(reseatCities(s, m, g, 0)).toBe(false)
  })
})
