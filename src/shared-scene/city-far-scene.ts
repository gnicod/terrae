// The distant cities on the far ground (lib/world3d/city-far.ts for the data and the blocks):
// one InstancedMesh of open-bottomed boxes (10 triangles each) per far-layer build, so one draw
// call on any tier. Each block stands on the ground that is drawn there (the far layer's own
// triangles, or a live chunk's terrain), its walls and roofs in the region's house colours (flat
// light roofs on tall blocks), and rises out of the ground with the camera distance (from 0.9 km
// on free ground; where the corridor's real houses stand, only as they are culled), the Earth's
// curve taken off like the far ground's. Never by our road, never on water.

import * as THREE from 'three'
import { EARTH_R_REFRACTED_M } from '../shared/horizon'
import { CITY_FADE_FREE, FLAT_ROOF_FROM_M, cellBlocks, cityCells, cityFadeOverHouses, type BuiltGrid, type CityTier } from '../shared/city-far'
import { pause, type Steps } from '../shared/steps'
import type { LocalProjection } from '../shared/projection'

type Rgb = [number, number, number]
type Toon = (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial

/** What a block may do at a point: nothing (by a road, on water), stand on free ground, or stand where the corridor's houses are until they are culled */
export const CITY_SKIP = 0
export const CITY_FREE = 1
export const CITY_BEHIND_HOUSES = 2

export interface CityFarCtx {
  grid: BuiltGrid
  tier: CityTier
  proj: Pick<LocalProjection, 'toLocal' | 'toLngLat'>
  /** The far layer's box (world metres) */
  bounds: { x0: number; z0: number; x1: number; z1: number }
  /** Where the rider is (the nearest blocks are kept when there are too many) */
  rider: { x: number; z: number }
  /** What may stand at a point, for a block of radius r */
  kindAt(x: number, z: number, r: number): number
  /** The drawn ground's height at a point, null where no block may stand (water, the sea, no ground) */
  groundAt(x: number, z: number): number | null
  /** 1 where that ground is the far layer's (the Earth's curve taken off in its shader), 0 on a chunk's terrain */
  curveAt(x: number, z: number): number
  /** The region's wall and roof colours (linear RGB) at a point */
  colours(x: number, z: number, y: number): { walls: Rgb[]; roofs: Rgb[] }
  /** Camera distance where the corridor's houses are culled */
  houseCullM: number
  /** LV4: the place's [rank, exaggeration weight, skirt share] (0..1 each) at a point (R2 blocks have a 1.5 m skirt: 0); present with far cities on (writes the aRank instance attribute) */
  rankAt?(x: number, z: number): [number, number, number]
  /** LV4: a block's height (m) at a point from its own (the dense centres climb); absent: as the data says */
  heightOf?(x: number, z: number, h: number): number
}

export interface CityFarResult {
  mesh: THREE.InstancedMesh | null
  /** Blocks drawn, and dropped over the tier's cap */
  count: number
  dropped: number
  ms: number
}

/** What the far layer needs from the scene to draw the cities (WorldEnv.city) */
export interface CityEnv {
  /** The built-up grid once it came (null before, and on any failure) */
  grid(): BuiltGrid | null
  mat: THREE.Material
  tier: CityTier
  houseCullM: number
  /** A live chunk's complete-houses reach (ChunkContent.houseReachM) */
  houseReach(k: number): number | undefined
  colours(x: number, z: number, y: number): { walls: Rgb[]; roofs: Rgb[] }
}

/** The rise uniform: 0..1, eased up when the cities come after the world was shown */
export interface CityRise {
  value: number
}

/**
 * The blocks' material: the toon ground shading, the instance colour on the walls and the roof
 * colour (aRoof) on the top face, the rise with camera distance (aFade: from, to) and the Earth's curve (aFade.z)
 */
export function cityMaterial(toon: Toon, rise: CityRise): THREE.MeshLambertMaterial {
  const m = toon({ color: '#ffffff' })
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uCityRise = rise
    sh.vertexShader = 'attribute vec3 aRoof;\nattribute vec3 aFade;\nuniform float uCityRise;\nvarying vec3 vCityRoof;\nvarying float vCityTop;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec4 cityC = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vec2 cityD = cityC.xz - cameraPosition.xz;
  float cityGrow = smoothstep(aFade.x, aFade.y, length(cityD)) * uCityRise;
  float citySy = max(length(instanceMatrix[1].xyz), 0.001);
  transformed.y = transformed.y * cityGrow - aFade.z * dot(cityD, cityD) / ${(2 * EARTH_R_REFRACTED_M).toFixed(1)} / citySy;
}
#endif
vCityRoof = aRoof;
vCityTop = step(0.5, objectNormal.y);`,
    )
    sh.fragmentShader = 'varying vec3 vCityRoof;\nvarying float vCityTop;\n' + sh.fragmentShader.replace(
      '#include <color_fragment>',
      '#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vCityRoof, vCityTop);',
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|city-far`
  return m
}

/** A unit box (x, z in -0.5..0.5, y 0..1) with no bottom: 5 faces, 10 triangles, flat normals */
export function cityBoxGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(1, 1, 1)
  box.translate(0, 0.5, 0)
  // BoxGeometry groups: +x, -x, +y, -y, +z, -z (6 indices each side × 1 segment); drop -y
  const idx = box.getIndex()!
  const keep: number[] = []
  for (let f = 0; f < 6; f++) {
    if (f === 3) continue
    for (let k = 0; k < 6; k++) keep.push(idx.getX(f * 6 + k))
  }
  box.setIndex(keep)
  box.clearGroups()
  box.deleteAttribute('uv')
  return box
}

const flatRoof = (w: Rgb): Rgb => [w[0] * 0.45 + 0.24, w[1] * 0.45 + 0.235, w[2] * 0.45 + 0.225]

/** The blocks for one far-layer build, in slices */
export function* buildCityBlocks(ctx: CityFarCtx, mat: THREE.Material): Steps<CityFarResult> {
  const t0 = performance.now()
  let work = 0
  const { grid, tier, proj, bounds } = ctx
  // The far layer's box in degrees
  const corners = [proj.toLngLat(bounds.x0, bounds.z0), proj.toLngLat(bounds.x1, bounds.z0), proj.toLngLat(bounds.x0, bounds.z1), proj.toLngLat(bounds.x1, bounds.z1)]
  const box = {
    west: Math.min(...corners.map((c) => c[0])),
    east: Math.max(...corners.map((c) => c[0])),
    south: Math.min(...corners.map((c) => c[1])),
    north: Math.max(...corners.map((c) => c[1])),
  }
  let s = performance.now()
  const cells = cityCells(grid, tier, box)
  work += performance.now() - s
  yield
  const sideM = grid.res * Math.max(1, tier.agg)
  // Per block: x, base y, z, w, height, d, rot, kind, wall rgb, roof rgb, distance², curve
  const B: number[] = []
  const STRIDE = 16
  s = performance.now()
  for (let i = 0; i < cells.length; i++) {
    if (pause(i, 300)) {
      work += performance.now() - s
      yield
      s = performance.now()
    }
    const c = cells[i]
    const [cx, cz] = proj.toLocal(c.lng, c.lat)
    if (cx < bounds.x0 || cx > bounds.x1 || cz < bounds.z0 || cz > bounds.z1) continue
    for (const b of cellBlocks(c, sideM, tier)) {
      const x = cx + b.ox
      const z = cz + b.oz
      const r = 0.5 * Math.hypot(b.w, b.d)
      const kind = ctx.kindAt(x, z, r)
      if (kind === CITY_SKIP) continue
      const y = ctx.groundAt(x, z)
      if (y === null) continue
      let lo = y
      let ok = true
      for (const [ax, az] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
        const g = ctx.groundAt(x + ax * b.w, z + az * b.d)
        if (g === null) {
          ok = false
          break
        }
        lo = Math.min(lo, g)
      }
      if (!ok) continue
      const base = lo - 1.5
      const bh = ctx.heightOf ? ctx.heightOf(x, z, b.h) : b.h
      const st = ctx.colours(x, z, y)
      const wall = st.walls[Math.floor(b.pick * st.walls.length) % st.walls.length]
      const roof = bh >= FLAT_ROOF_FROM_M ? flatRoof(wall) : st.roofs[Math.floor(b.pick * 7919) % st.roofs.length]
      const k = 0.92 + 0.16 * ((b.pick * 13) % 1)
      const dx = x - ctx.rider.x
      const dz = z - ctx.rider.z
      B.push(x, base, z, b.w, y + b.h - base, b.d, b.rot, kind, wall[0] * k, wall[1] * k, wall[2] * k, roof[0] * k, roof[1] * k, roof[2] * k, dx * dx + dz * dz, ctx.curveAt(x, z))
    }
  }
  work += performance.now() - s
  yield
  let n = B.length / STRIDE
  let order: number[] = Array.from({ length: n }, (_, i) => i)
  let dropped = 0
  if (n > tier.maxBlocks) {
    order.sort((a, b) => B[a * STRIDE + 14] - B[b * STRIDE + 14])
    dropped = n - tier.maxBlocks
    order = order.slice(0, tier.maxBlocks)
    n = order.length
  }
  if (!n) return { mesh: null, count: 0, dropped, ms: work }
  s = performance.now()
  const geo = cityBoxGeometry()
  const roofs = new Float32Array(n * 3)
  const fades = new Float32Array(n * 3)
  const ranks = ctx.rankAt ? new Float32Array(n * 3) : null
  const mesh = new THREE.InstancedMesh(geo, mat, n)
  const M = new THREE.Matrix4()
  const P = new THREE.Vector3()
  const S = new THREE.Vector3()
  const Q = new THREE.Quaternion()
  const Y = new THREE.Vector3(0, 1, 0)
  const C = new THREE.Color()
  const late = cityFadeOverHouses(ctx.houseCullM)
  order.forEach((bi, i) => {
    const o = bi * STRIDE
    M.compose(P.set(B[o], B[o + 1], B[o + 2]), Q.setFromAxisAngle(Y, B[o + 6]), S.set(B[o + 3], B[o + 4], B[o + 5]))
    mesh.setMatrixAt(i, M)
    mesh.setColorAt(i, C.setRGB(B[o + 8], B[o + 9], B[o + 10]))
    roofs.set([B[o + 11], B[o + 12], B[o + 13]], i * 3)
    const f = B[o + 7] === CITY_BEHIND_HOUSES ? late : CITY_FADE_FREE
    fades[i * 3] = f[0]
    fades[i * 3 + 1] = f[1]
    fades[i * 3 + 2] = B[o + 15]
    if (ranks && ctx.rankAt) ranks.set(ctx.rankAt(B[o], B[o + 2]), i * 3)
  })
  if (ranks) geo.setAttribute('aRank', new THREE.InstancedBufferAttribute(ranks, 3))
  geo.setAttribute('aRoof', new THREE.InstancedBufferAttribute(roofs, 3))
  geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(fades, 3))
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.name = 'distant cities'
  mesh.userData.kind = 'city-far'
  mesh.castShadow = false
  mesh.receiveShadow = false
  work += performance.now() - s
  mesh.userData.city = { count: n, dropped, ms: Math.round(work), wallMs: Math.round(performance.now() - t0) }
  return { mesh, count: n, dropped, ms: work }
}
