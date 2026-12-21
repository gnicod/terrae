import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { freezeCell, freezeRoot } from './static-matrix'

function build() {
  const scene = new THREE.Scene()
  const cell = new THREE.Group()
  const inner = new THREE.Group()
  inner.position.set(3, 0, -2)
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
  mesh.position.set(1, 2, 3)
  mesh.rotation.y = 0.5
  inner.add(mesh)
  cell.add(inner)
  scene.add(cell)
  return { scene, cell, inner, mesh }
}

describe('static matrices (P2)', () => {
  it('gives the same world matrices as the auto path', () => {
    const a = build()
    const b = build()
    freezeRoot(b.scene)
    freezeCell(b.cell)
    a.scene.updateMatrixWorld()
    b.scene.updateMatrixWorld()
    expect(Array.from(b.mesh.matrixWorld.elements)).toEqual(Array.from(a.mesh.matrixWorld.elements))
    expect(Array.from(b.inner.matrixWorld.elements)).toEqual(Array.from(a.inner.matrixWorld.elements))
  })

  it('stops recomputing: a frozen mesh keeps its matrixWorld object untouched on later frames', () => {
    const { scene, cell, mesh } = build()
    freezeRoot(scene)
    freezeCell(cell)
    scene.updateMatrixWorld()
    const before = Array.from(mesh.matrixWorld.elements)
    // a poisoned world matrix survives a walk (nothing flags it), a recompute would overwrite it
    mesh.matrixWorld.elements[12] = 999
    scene.updateMatrixWorld()
    expect(mesh.matrixWorld.elements[12]).toBe(999)
    expect(before[12]).not.toBe(999)
    // the auto path rebuilds it every frame
    const auto = build()
    auto.scene.updateMatrixWorld()
    auto.mesh.matrixWorld.elements[12] = 999
    auto.scene.updateMatrixWorld()
    expect(auto.mesh.matrixWorld.elements[12]).not.toBe(999)
  })

  it('a move that calls updateMatrix reaches the whole frozen subtree (the opening rise)', () => {
    const { scene, cell, mesh } = build()
    freezeRoot(scene)
    freezeCell(cell)
    scene.updateMatrixWorld()
    const y0 = new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).y
    cell.position.y = 10
    cell.updateMatrix()
    scene.updateMatrixWorld()
    expect(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).y).toBeCloseTo(y0 + 10, 6)
  })

  it('keeps a directly set local matrix of an already frozen object', () => {
    const { scene, cell, mesh } = build()
    mesh.matrixAutoUpdate = false
    mesh.matrix.makeTranslation(7, 8, 9)
    freezeRoot(scene)
    expect(freezeCell(cell)).toBe(2)
    scene.updateMatrixWorld()
    expect(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).toArray()).toEqual([10, 8, 7])
  })

  it('a child added later under a frozen cell is still computed (it stays auto)', () => {
    const { scene, cell } = build()
    freezeRoot(scene)
    freezeCell(cell)
    scene.updateMatrixWorld()
    const late = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    late.position.set(5, 5, 5)
    cell.add(late)
    scene.updateMatrixWorld()
    expect(new THREE.Vector3().setFromMatrixPosition(late.matrixWorld).toArray()).toEqual([5, 5, 5])
  })
})
