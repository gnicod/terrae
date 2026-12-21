import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'
import type { LocalProjection } from '../shared/projection'
import { SKYLINE_FROM_M, skylineScale, skylineShown, type SkylineKind, type SkylineLandmark } from '../shared/skyline'
import summits from './ride-summits.json'
import { expandRideModel } from './ride-model'

type Toon = (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial

const at = (g: THREE.BufferGeometry, x: number, y: number, z: number) => g.translate(x, y, z)

/** Unit-height shapes (1 = the landmark's real height), base at y = 0 */
function shape(kind: SkylineKind): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = []
  if (kind === 'mole') {
    // Turin's square pavilion, convex dome, lantern and spire.
    parts.push(at(new THREE.BoxGeometry(.259, .268, .259), 0, .134, 0))
    parts.push(at(new THREE.CylinderGeometry(.156, .19, .135, 4).rotateY(Math.PI / 4), 0, .3355, 0))
    parts.push(at(new THREE.CylinderGeometry(.058, .156, .127, 4).rotateY(Math.PI / 4), 0, .4665, 0))
    parts.push(at(new THREE.BoxGeometry(.076, .114, .076), 0, .587, 0))
    parts.push(at(new THREE.CylinderGeometry(.006, .042, .356, 6), 0, .822, 0))
  } else if (kind === 'mast') {
    parts.push(at(new THREE.CylinderGeometry(0.025, 0.06, 0.9, 5, 1), 0, 0.45, 0))
    parts.push(at(new THREE.CylinderGeometry(0.09, 0.09, 0.07, 6, 1), 0, 0.55, 0))
    parts.push(at(new THREE.CylinderGeometry(0.004, 0.006, 0.12, 4, 1), 0, 0.96, 0))
  } else if (kind === 'observatory') {
    parts.push(at(new THREE.BoxGeometry(0.7, 0.3, 0.4), 0, 0.15, 0))
    parts.push(at(new THREE.CylinderGeometry(0.06, 0.08, 0.5, 6, 1), 0.18, 0.45, 0))
    parts.push(at(new THREE.SphereGeometry(0.16, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), -0.15, 0.3, 0))
    parts.push(at(new THREE.CylinderGeometry(0.004, 0.008, 0.3, 4, 1), 0.18, 0.85, 0))
  } else {
    parts.push(at(new THREE.CylinderGeometry(0.11, 0.3, 0.3, 4, 1), 0, 0.15, 0))
    parts.push(at(new THREE.CylinderGeometry(0.012, 0.11, 0.66, 4, 1), 0, 0.63, 0))
    parts.push(at(new THREE.CylinderGeometry(0.003, 0.006, 0.05, 4, 1), 0, 0.985, 0))
  }
  const g = mergeGeometries(parts.map((p) => p.toNonIndexed()))
  for (const p of parts) p.dispose()
  g.computeVertexNormals()
  return g
}

export interface Skyline {
  group: THREE.Group
  /**
   * Place, curve and scale them for the camera (every frame). The opening's aerial view asks for
   * them from nearer (`nearM`) and bigger (`boost`) so the iconic summit reads from up there
   */
  update(camera: THREE.Camera, boost?: number, nearM?: number): void
  dispose(): void
}

export function makeSkyline(
  list: SkylineLandmark[],
  proj: Pick<LocalProjection, 'toLocal'>,
  baseAlt: number,
  toon: Toon,
  demAt: (x: number, z: number) => number | null,
): Skyline {
  const group = new THREE.Group()
  group.name = 'skyline'
  const meshes: Array<{ mesh: THREE.InstancedMesh; items: Array<{ l: SkylineLandmark; x: number; z: number; y: number | null }> }> = []
  // The same mesh spans the horizon and the final bend. No LOD swap or
  // second silhouette when the rider enters a streamed cell.
  const detailed = list.flatMap(l => {
    if (!l.model) return []
    const [x, z] = proj.toLocal(l.lng, l.lat)
    const mesh = new THREE.Mesh(expandRideModel(l.model, summits[l.model]), toon({ vertexColors: true }))
    mesh.name = l.id
    mesh.visible = false
    group.add(mesh)
    return [{ mesh, x, z, y: l.altM - baseAlt }]
  })
  const generic = list.filter(l => !l.model)
  const kinds = new Set(generic.map(l => l.kind))
  const mat = toon({ color: '#ffffff' })
  for (const kind of kinds) {
    const of = generic.filter((l) => l.kind === kind)
    if (!of.length) continue
    const mesh = new THREE.InstancedMesh(shape(kind), mat, of.length)
    mesh.frustumCulled = false
    mesh.castShadow = false
    mesh.receiveShadow = false
    const items = of.map((l, i) => {
      const [x, z] = proj.toLocal(l.lng, l.lat)
      mesh.setColorAt(i, new THREE.Color(l.colour))
      return { l, x, z, y: null as number | null }
    })
    group.add(mesh)
    meshes.push({ mesh, items })
  }
  const M = new THREE.Matrix4()
  const P = new THREE.Vector3()
  const S = new THREE.Vector3()
  const Q = new THREE.Quaternion()
  const camPos = new THREE.Vector3()
  return {
    group,
    update(camera, boost = 1, nearM = SKYLINE_FROM_M) {
      camera.getWorldPosition(camPos)
      for (const site of detailed) {
        const { mesh, x, z } = site
        const d = Math.hypot(x - camPos.x, z - camPos.z)
        mesh.visible = skylineShown(d, 0)
        if (!mesh.visible) continue
        // A finer tile can arrive even when resting at the summit.
        const h = demAt(x, z)
        if (h !== null && Number.isFinite(h)) site.y = h
        mesh.position.set(x, site.y - d * d / (2 * EARTH_R_REFRACTED_M), z)
        mesh.scale.setScalar(skylineScale(d) * boost)
      }
      for (const { mesh, items } of meshes) {
        let visible = false
        items.forEach((it, i) => {
          // The summit's height from the horizon DEM once it has the spot, else the list's altitude
          if (it.y === null) {
            const h = demAt(it.x, it.z)
            if (h !== null) it.y = h
          }
          const d = Math.hypot(it.x - camPos.x, it.z - camPos.z)
          if (!skylineShown(d, nearM)) {
            M.makeScale(0, 0, 0)
          } else {
            visible = true
            const s = it.l.heightM * skylineScale(d) * boost
            const base = (it.y ?? it.l.altM - baseAlt) - (d * d) / (2 * EARTH_R_REFRACTED_M)
            // A mast stays at least ~2 px wide (a hair-thin line vanishes at a few km)
            const w = it.l.kind === 'mast' ? Math.max(s, d * 0.0175) : s
            M.compose(P.set(it.x, base, it.z), Q, S.set(w, s, w))
          }
          mesh.setMatrixAt(i, M)
        })
        mesh.visible = visible
        if (visible) mesh.instanceMatrix.needsUpdate = true
      }
    },
    dispose() {
      for (const { mesh } of detailed) {
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
      for (const { mesh } of meshes) {
        mesh.geometry.dispose()
        mesh.dispose()
      }
      mat.dispose()
    },
  }
}
