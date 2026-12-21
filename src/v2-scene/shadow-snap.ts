// World v2 shadow camera snap (L2): the sun's shadow box follows the rider, and a box that slides by less than a shadow-map texel
// still re-samples every edge a little differently each frame, so the shadows crawl. Snapping the box's centre to the texel grid
// of the light's own axes makes the same box for every rider position inside one texel: the edges stay put as the rider moves.
import * as THREE from 'three'

const UP = new THREE.Vector3(0, 1, 0)
const AX = new THREE.Vector3()
const AY = new THREE.Vector3()

/**
 * The point the shadow box is centred on for a rider at `rider`: the rider moved along the light's right and up axes to the
 * nearest multiple of one texel (box width / map size). `sunDir` is the unit vector to the sun. Writes and returns `out`
 */
export function snapShadowCentre(rider: THREE.Vector3, sunDir: THREE.Vector3, reachM: number, mapSize: number, out = new THREE.Vector3()): THREE.Vector3 {
  const texel = (2 * reachM) / mapSize
  // The light looks from sun to rider along -sunDir: its right axis is up x back, its up axis back x right (three's lookAt)
  AX.crossVectors(UP, sunDir)
  if (AX.lengthSq() < 1e-8) AX.set(1, 0, 0)
  AX.normalize()
  AY.crossVectors(sunDir, AX).normalize()
  const a = rider.dot(AX)
  const b = rider.dot(AY)
  const sa = Math.round(a / texel) * texel
  const sb = Math.round(b / texel) * texel
  return out.copy(rider).addScaledVector(AX, sa - a).addScaledVector(AY, sb - b)
}
