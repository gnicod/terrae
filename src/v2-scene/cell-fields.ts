// World v2 fields of a cell (job J11): vine rows and orchard trees from the OSM landuse polygons of the cell's tile.
//
// The crop colours of farmland are already on the ground (J10: the terrain paint reads the EUCROPMAP / zone grids), so
// farmland adds no geometry here: it would double what the ground shows. Vineyards become 6 m vine segments (a leafy tent
// over the wire and a post) on 2.5 m rows, orchards a 6 m grid of small round trees; both laid in the field's own frame
// (lib/world3d/fields.ts), clear of every road (the J9 clearance index and the distance field), of houses and of water,
// and tinted per season from the biome look (vines and orchard palettes). One instanced mesh per kind per cell.
import * as THREE from 'three'
import { roadsideVines, vineAllowance, vinePose } from '../shared-scene/vine-row'
import { rideModel } from '../shared-scene/ride-model'
import { stepLabel, type Steps } from '../shared/steps'
import { rowItems, type FieldPolygon } from '../shared/fields'
import { pickOf } from '../shared/season'
import { tintWhiteOnly, windy } from '../shared-scene/gouache'
import { sweepClearanceSteps } from '../shared-scene/clearance-sweep'
import type { CellId } from '../v2/cells'
import type { DistanceField } from '../v2/distance-field'
import { waterBlocked, type WaterProbe } from '../v2/cell-placement'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import type { BuildingsReuse } from './cell-buildings'
import type { GroundLookHandle } from './ground-look'
import { hash01 } from '../v2/cell-flora'

/** Instances per cell (a cell is 1.7 km square: a vineyard slope fills this fast) */
export const VINES_PER_CELL = 220
export const ORCHARD_PER_CELL = 90
/** Fields farther than this from the nearest road are left to the ground paint (the eye is on the road) */
const REACH_M = 420

export interface FieldsArgs {
  /** Share of the per-cell caps this cell may use (the dense-cell rule, J11b); 1 without it */
  scale?: number
  data: CellData
  cell: CellId
  ctx: BuildCtx
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  look?: GroundLookHandle
  mats: FieldMats
}

export interface FieldMats {
  vine: THREE.Material
  tree: THREE.Material
  dispose(): void
}

export function createFieldMats(): FieldMats {
  const vine = windy(tintWhiteOnly(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide })), 0.03, 'plant')
  const tree = windy(tintWhiteOnly(new THREE.MeshLambertMaterial({ vertexColors: true })), 0.0012, 'plant')
  vine.userData.shared = true
  tree.userData.shared = true
  return {
    vine,
    tree,
    dispose() {
      vine.dispose()
      tree.dispose()
    },
  }
}

export interface CellFieldsInfo {
  vines: number
  orchards: number
  /** Polygons of the cell's tile that were laid (vineyards and orchards in reach) */
  polygons: number
  tris: number
  calls: number
  clearance: number
  ms: number
}

export interface CellFields {
  group: THREE.Group
  info: CellFieldsInfo
  /** Season / grids changed: re-tint the instances */
  repaint(look: GroundLookHandle): Steps<void>
}

const T = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz))

/** Parts merged into one non-indexed geometry with a vertex colour each (white = takes the instance tint) */
function merged(parts: Array<[THREE.BufferGeometry, THREE.Matrix4, string]>): THREE.BufferGeometry {
  const pos: number[] = []
  const col: number[] = []
  const v = new THREE.Vector3()
  const c = new THREE.Color()
  for (const [g0, m, hex] of parts) {
    const g = g0.index ? g0.toNonIndexed() : g0
    const p = g.getAttribute('position')
    c.set(hex)
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m)
      pos.push(v.x, v.y, v.z)
      col.push(c.r, c.g, c.b)
    }
    g0.dispose()
    if (g !== g0) g.dispose()
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3))
  out.computeVertexNormals()
  return out
}

function orchardGeometry(): THREE.BufferGeometry {
  return merged([
    [new THREE.CylinderGeometry(0.12, 0.16, 1.3, 4), T(0, 0.65, 0), '#7a5a40'],
    [new THREE.IcosahedronGeometry(1.5, 0), T(0, 2.1, 0, 1, 0.85, 1), '#ffffff'],
  ])
}

interface Site {
  x: number
  z: number
  y: number
  yaw: number
  tilt: number
  s: number
  k: number
}

export function* buildCellFields(a: FieldsArgs): Steps<CellFields> {
  const t00 = performance.now()
  const { data, ctx, field, sampler, water, reuse } = a
  const { bounds } = ctx
  const vinesCap = Math.round(VINES_PER_CELL * (a.scale ?? 1))
  const orchardCap = Math.round(ORCHARD_PER_CELL * (a.scale ?? 1))
  const rc = reuse?.cc.rc ?? null
  const standing = reuse?.standing ?? null
  const group = new THREE.Group()
  group.name = 'fields'
  const info: CellFieldsInfo = { vines: 0, orchards: 0, polygons: 0, tris: 0, calls: 0, clearance: 0, ms: 0 }
  const polys = [...data.mvt.fields].filter((f: FieldPolygon) => f.kind !== 'farmland')
  const edge = (x: number, z: number) => (field ? field.at(x, z) : Infinity)
  const vines: Site[] = []
  const orchards: Site[] = []
  let mark = performance.now()
  let i = 0
  // The nearest fields to the road first (the ring's vertices are sampled against the distance field)
  const ranked = polys
    .map((f) => {
      let d = Infinity
      for (let k = 0; k < f.ring.length; k += Math.max(1, Math.floor(f.ring.length / 12))) d = Math.min(d, edge(f.ring[k][0], f.ring[k][1]))
      return { f, d }
    })
    .filter((e) => e.d < REACH_M)
    .sort((p, q) => p.d - q.d)
  stepLabel.now = 'fields lay'
  const owns = (x: number, z: number) => x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ
  const offHouse = (x: number, z: number, pad: number) => {
    if (!standing) return true
    for (const h of standing.near({ cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 } as never, pad)) {
      const dx = x - h.cx
      const dz = z - h.cz
      const lx = Math.abs(dx * h.ux + dz * h.uz) - h.w / 2
      const lz = Math.abs(-dx * h.uz + dz * h.ux) - h.d / 2
      if (Math.max(lx, lz) < pad) return false
    }
    return true
  }
  const perVineyard = vineAllowance(ranked, vinesCap)
  for (const { f } of ranked) {
    if (vines.length >= vinesCap && orchards.length >= orchardCap) break
    const isVine = f.kind === 'vineyard'
    if (isVine ? vines.length >= vinesCap : orchards.length >= orchardCap) continue
    const want = isVine ? Math.min(perVineyard, vinesCap - vines.length) : orchardCap - orchards.length
    const seed = Math.round(f.ring[0][0] * 11 + f.ring[0][1] * 3)
    let laid = 0
    for (const it of isVine ? roadsideVines(f, edge, want) : rowItems(f, 6, 6, want * 2)) {
      if (++i % 40 === 0 && performance.now() - mark > 4) {
        yield
        mark = performance.now()
      }
      if (!owns(it.x, it.z)) continue
      if (laid >= want) break
      const y = sampler.heightAt(it.x, it.z)
      if (!Number.isFinite(y)) continue
      const r = isVine ? 3.6 : 2.5
      if (edge(it.x, it.z) < (isVine ? 7.5 : 6)) continue
      if (rc && rc.hitR(it.x, y - 0.3, y + 3.5, it.z, r) !== null) continue
      if (!offHouse(it.x, it.z, r)) continue
      const pose = isVine ? vinePose(it.x, it.z, it.yaw, (x, z) => sampler.heightAt(x, z)) : null
      if (isVine && !pose) continue
      if (water && waterBlocked(water, { cx: it.x, cz: it.z, w: 2 * r, d: 2 * r, ux: 1, uz: 0 } as never)) continue
      const k = hash01(seed, it.x * 0.13 + it.z * 0.07)
      const s = pose ? pose.scale : 0.85 + hash01(it.x, it.z) * 0.3
      ;(isVine ? vines : orchards).push({ x: it.x, z: it.z, y: pose?.y ?? y - 0.05, tilt: pose?.tilt ?? 0, yaw: isVine ? it.yaw : hash01(it.z, it.x) * 6.28, s, k })
      laid++
    }
    if (laid) info.polygons++
  }
  info.vines = vines.length
  info.orchards = orchards.length

  const look0 = a.look
  const tint = (k: number, kind: 'vines' | 'orchard', x: number, z: number, out: THREE.Color) => {
    const lk = look0 ? look0.lookAt(x, z) : null
    const list = lk ? lk[kind] : null
    out.set(list && list.length ? pickOf(list, k) : kind === 'vines' ? '#6a9040' : '#5a8a3a')
  }
  const meshes: Array<{ mesh: THREE.InstancedMesh; sites: Site[]; kind: 'vines' | 'orchard' }> = []
  const make = (sites: Site[], geo: THREE.BufferGeometry, mat: THREE.Material, kind: 'vines' | 'orchard') => {
    if (!sites.length) {
      geo.dispose()
      return
    }
    const mesh = new THREE.InstancedMesh(geo, mat, sites.length)
    const M = new THREE.Matrix4()
    const Q = new THREE.Quaternion()
    const rotation = new THREE.Euler()
    const C = new THREE.Color()
    for (let n = 0; n < sites.length; n++) {
      const s = sites[n]
      M.compose(new THREE.Vector3(s.x, s.y, s.z), Q.setFromEuler(rotation.set(0, s.yaw, s.tilt)), kind === 'vines' ? new THREE.Vector3(s.s, 1, 1) : new THREE.Vector3(s.s, s.s, s.s))
      mesh.setMatrixAt(n, M)
      tint(s.k, kind, s.x, s.z, C)
      mesh.setColorAt(n, C)
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.userData.kind = kind === 'vines' ? 'vines' : 'orchard'
    mesh.userData.caster = false
    mesh.computeBoundingSphere()
    group.add(mesh)
    meshes.push({ mesh, sites, kind })
    info.tris += (geo.getAttribute('position').count / 3) * sites.length
    info.calls++
  }
  stepLabel.now = 'fields build'
  if (vines.length) make(vines, rideModel('vine-bay'), a.mats.vine, 'vines')
  yield
  make(orchards, orchardGeometry(), a.mats.tree, 'orchard')
  info.tris = Math.round(info.tris)

  if (rc && meshes.length) {
    stepLabel.now = 'fields sweep'
    const res = yield* sweepClearanceSteps(group, rc)
    info.clearance = res.count
  }
  info.ms = performance.now() - t00
  return {
    group,
    info,
    *repaint(look) {
      const C = new THREE.Color()
      let t = performance.now()
      for (const { mesh, sites, kind } of meshes) {
        for (let n = 0; n < sites.length; n++) {
          const lk = look.lookAt(sites[n].x, sites[n].z)
          const list = lk[kind]
          C.set(list && list.length ? pickOf(list, sites[n].k) : '#6a9040')
          mesh.setColorAt(n, C)
          if (n % 64 === 0 && performance.now() - t > 4) {
            yield
            t = performance.now()
          }
        }
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      }
    },
  }
}
