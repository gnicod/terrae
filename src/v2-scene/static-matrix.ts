// P2: static matrices. three.js walks the whole scene every frame: an object with matrixAutoUpdate composes its local matrix
// and flags its world matrix, and a flagged object makes every descendant multiply its world matrix again (the `force`
// argument of updateMatrixWorld). The scene root is flagged every frame, so every cell mesh was multiplied every frame
// although nothing in a cell moves (cells carry their world coordinates in their vertices). This freezes what never moves:
// the scene root, and each cell's groups and meshes once the cell is built. A frozen object recomputes its world matrix only
// when something sets `matrixWorldNeedsUpdate` (a move calls updateMatrix(), which does). It changes no pixel: the matrices
// are the same, they are just not rebuilt 60 times a second. Kill switch: ?w3dstatic=off or ?w3dperf=off.
import * as THREE from 'three'

/** The scene root never moves: a frozen root stops flagging the whole scene dirty each frame. Its matrix stays the identity */
export function freezeRoot(scene: THREE.Object3D): void {
  scene.updateMatrix()
  scene.matrixAutoUpdate = false
}

/**
 * Freeze a built cell: the group itself and everything under it. Objects that were already frozen only get their world
 * matrix flagged once (their local matrix may have been set directly, so it is not recomposed). Returns how many objects
 * went from auto to frozen. A later move of the group (the opening's rise) must call updateMatrix().
 */
export function freezeCell(group: THREE.Object3D): number {
  let n = 0
  group.traverse((o) => {
    if (o.matrixAutoUpdate) {
      o.updateMatrix()
      o.matrixAutoUpdate = false
      n++
    } else {
      o.matrixWorldNeedsUpdate = true
    }
  })
  return n
}
