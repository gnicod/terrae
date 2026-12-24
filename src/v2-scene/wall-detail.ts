import * as THREE from 'three'
import type { WallBay } from './road-walls'

/** One owned vertex-coloured geometry per kind. Local metres, x = -2..2,
 * crest at y = 1, centred on z = 0. The terrain hides the buried toe. */
export type WallModel = (kind: 'bank' | 'field') => THREE.BufferGeometry

const LIMIT = 32
const LEAN_LIMIT = 24

/** Match both wall meshes in sky-lit shadow without adding light at night. */
export const WALL_LIGHT = `
{
  float wallLight = dot(outgoingLight, vec3(.2126, .7152, .0722));
  float wallInk = max(.01, dot(diffuseColor.rgb, vec3(.2126, .7152, .0722)));
  float wallShade = 1. - smoothstep(.30, .95, wallLight / wallInk);
  outgoingLight = mix(outgoingLight, diffuseColor.rgb * (wallLight / wallInk) * 1.48, .82 * wallShade);
}`

/** A bounded near layer over the continuous, clearance-checked wall. Shear
 * the courses up the grade while keeping the end joints upright. */
export function createWallDetail(scene: THREE.Scene, model: WallModel) {
  const cells = new Map<string, WallBay[]>()
  const material = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true })
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', WALL_LIGHT + '\n#include <opaque_fragment>')
  }
  material.customProgramCacheKey = () => 'wall-stone'
  const layers = (['bank', 'field'] as const).map(kind => {
    const mesh = new THREE.InstancedMesh(model(kind), material, LIMIT)
    mesh.userData.kind = 'road furniture'
    mesh.userData.lookGround = true
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.count = 0
    mesh.visible = false
    scene.add(mesh)
    return mesh
  })
  const matrix = new THREE.Matrix4()
  const tint = new THREE.Color()
  const nearby: WallBay[] = []
  let lastX = Infinity, lastZ = Infinity, lastRich = false
  return {
    set(key: string, bays?: WallBay[]) {
      if (bays?.length) cells.set(key, bays)
      else if (!cells.delete(key)) return
      lastX = Infinity
    },
    update(x: number, z: number, rich: boolean) {
      if (rich === lastRich && (x - lastX) ** 2 + (z - lastZ) ** 2 < 1) return
      lastX = x
      lastZ = z
      lastRich = rich
      const range = rich ? 58 : 46
      const d2 = (b: WallBay) => (b.x - x) ** 2 + (b.z - z) ** 2
      nearby.length = 0
      for (const bays of cells.values()) for (const b of bays) if (d2(b) < range * range) nearby.push(b)
      const limit = rich ? LIMIT : LEAN_LIMIT
      if (nearby.length > limit) nearby.sort((a, b) => d2(a) - d2(b))
      // When both sides of a bend are crowded, retract the last few
      // stones at the actual budget boundary instead of popping them out.
      const reach = nearby.length > limit ? Math.sqrt(d2(nearby[limit])) : range
      for (const mesh of layers) mesh.count = 0
      for (let i = 0; i < Math.min(limit, nearby.length); i++) {
        const b = nearby[i]
        const mesh = layers[b.field ? 1 : 0]
        // Retract the relief into the underlying panel before dropping it.
        const k = THREE.MathUtils.smoothstep(reach - Math.sqrt(d2(b)), 0, Math.min(12, reach * .4))
        const width = (.42 + .54 * k) / Math.hypot(b.dx, b.dz)
        const h = Math.min(1.65, b.height * .89)
        matrix.set(
          b.dx / 4, 0, -b.dz * width, b.x,
          b.dy / 4, h, 0, b.y - h - .18 * (1 - k),
          b.dz / 4, 0, b.dx * width, b.z,
          0, 0, 0, 1,
        )
        mesh.setMatrixAt(mesh.count, matrix)
        mesh.setColorAt(mesh.count, tint.setRGB(...b.stone))
        mesh.count++
      }
      for (const mesh of layers) {
        mesh.visible = mesh.count > 0
        if (!mesh.visible) continue
        mesh.instanceMatrix.needsUpdate = true
        mesh.instanceColor!.needsUpdate = true
        mesh.computeBoundingSphere()
      }
    },
    dispose() {
      cells.clear()
      for (const mesh of layers) {
        mesh.removeFromParent()
        mesh.geometry.dispose()
        mesh.dispose()
      }
      material.dispose()
    },
  }
}
