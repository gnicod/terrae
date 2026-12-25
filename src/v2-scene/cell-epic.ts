// World v2 Epic ground of a cell: grass tufts along the rider's road, rock outcrops on steep or rocky ground and crop
// strips on the farmland polygons. Placement is lib/world-v2/cell-epic.ts (pure); this lays it on the drawn ground, clear of roads,
// houses and water. The tufts share the trees' gust clock and the season's ground palette.
// Tufts in sectors (the distance rule sets the instance count), rocks one instanced mesh,
// strips one vertex-coloured mesh. Tiers: rocks where GEOMETRY.rocks, tufts where grassDensity > 0, strips from Low up.
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { GROUND_CODE, BUILDING_CODE } from '../shared/mvt-classes'
import { CROPS, pickOf } from '../shared/season'
import { cropOf } from '../shared/fields'
import type { DetailGeometry } from '../shared/detail'
import { rockAt } from '../shared/rock'
import { rockTintAt } from '../shared/rock-look'
import { stoneExposure } from './exposed-stone'
import { windy } from '../shared-scene/gouache'
import { grassMaterial, rockGeometry, tuftGeometry } from '../shared-scene/epic-scene'
import { waterBlocked, type WaterProbe } from '../v2/cell-placement'
import { boxDist, countFor } from '../v2/cell-cover'
import { rockCapFor } from '../shared/detail'
import { NO_COVER_BIOMES, rowOf } from '../v2/verge-kit'
import { vergeOff } from './verge-kit'
import { CELL_MAX_ROCKS, CELL_MAX_STRIPS, GRASS_SECTOR_M, MEADOW_SECTOR_M, GRASS_BLADES, GRASS_TRIS, MEADOW_TRIS, grassPriced, grassReach, keepRocks, ROCK_TRIS, rockSites, STRIP_REACH_M, STRIP_ROAD_M, STRIP_TRIS, stripCells, tuftSitesSteps, type RockSite, type StripCell, type Tuft } from '../v2/cell-epic'
import { hash01 } from '../v2/cell-flora'
import type { CellId } from '../v2/cells'
import type { DistanceField } from '../v2/distance-field'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { FieldPolygon } from '../shared/fields'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import type { BuildingsReuse } from './cell-buildings'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'
import type { RiderRun } from './cell-extras'
import { rasterProbe, tileAffine } from './cell-vegetation'

/** Crop strips from this tree density up (Low and above, scaled by tier density) */
export const STRIPS_FROM_DENSITY = 1.0

export interface EpicMats {
  grass: THREE.Material
  rock: THREE.Material
  strips: THREE.Material
  dispose(): void
}

/** The tree material owns the shared map. Lower tiers draw only rocks and strips. */
function meadowMaterial(atlas: THREE.Texture) {
  const grass = windy(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true, map: atlas, alphaTest: .36 }), .23, 'plant')
  const previous = grass.onBeforeCompile
  const key = grass.customProgramCacheKey()
  grass.onBeforeCompile = (sh, renderer) => {
    previous.call(grass, sh, renderer)
    // Let light through the blades. Keep the sky-facing normal on the reverse too.
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\nnormal *= faceDirection;')
  }
  grass.customProgramCacheKey = () => key + '-ribbon'
  return grass
}

export function createEpicMats(atlas: THREE.Texture | null = null): EpicMats {
  const grass = atlas ? meadowMaterial(atlas) : grassMaterial({ toon: (o) => new THREE.MeshLambertMaterial(o) })
  const rock = new THREE.MeshLambertMaterial({})
  const strips = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
  for (const m of [grass, rock, strips]) m.userData.shared = true
  return {
    grass,
    rock,
    strips,
    dispose() {
      grass.dispose()
      rock.dispose()
      strips.dispose()
    },
  }
}

/** Bent blades with shaded roots and paler sun-catching tips. The instance
 * colour still comes from the season and the local ground palette. */
export function meadowGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], normals: number[] = [], colors: number[] = [], indices: number[] = []
  const uv: number[] = []
  for (let i = 0; i < GRASS_BLADES; i++) {
    const angle = 2.4 * i, dx = Math.cos(angle), dz = Math.sin(angle)
    const spread = (i + 1) / GRASS_BLADES
    const h = .54 - .26 * spread + .065 * Math.sin(i * 5)
    const blade = (t: number, width: number) => {
      uv.push(.75, .75)
      const r = spread * (.13 + .24 * t * t)
      pos.push(dx * r - dz * width + .082 * t * t, h * t, dz * r + dx * width)
      const lean = .21 + .53 * spread * t
      normals.push(dx * lean, Math.sqrt(1 - lean * lean), dz * lean)
      colors.push(.35 + 1.32 * t, .45 + .85 * t, .48 + .36 * t)
    }
    const a = i * 5
    blade(0, -.022); blade(0, .022)
    blade(.56, -.015); blade(.56, .015)
    blade(1, 0)
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, a + 2, a + 3, a + 4)
  }
  for (let i = 0; i < 3; i++) {
    const a = pos.length / 3, angle = i * 2.094
    const dx = Math.cos(angle), dz = Math.sin(angle)
    for (const t of [0, 1]) for (const side of [-1, 1]) {
      const r = .09 + .095 * t
      pos.push(r * dx - side * .47 * dz, t * (.38 + .055 * i) - .08, r * dz + side * .47 * dx)
      normals.push(dx * .6, .8, dz * .6)
      colors.push(.28 + 1.2 * t, .38 + .92 * t, .39 + .55 * t)
      uv.push(.25 + side * .245, .505 + .49 * t)
    }
    indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  geo.setIndex(indices)
  return geo
}

export interface EpicArgs {
  data: CellData
  cell: CellId
  ctx: BuildCtx
  runs: ReadonlyArray<RiderRun>
  field: DistanceField | null
  sampler: TerrainSampler
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  geometry: DetailGeometry
  mats: EpicMats
  /** The terrain mesh's arrays (rocks stand on its triangles) */
  terrain: { position: ArrayLike<number>; index: ArrayLike<number> } | null
  /** Distance to the rider's route within maxR (Infinity beyond) */
  routeDist?: (x: number, z: number, maxR: number) => number
  ground?: { look: GroundLookHandle; data: GroundData }
}

export interface CellEpicInfo {
  tufts: number
  rocks: number
  strips: number
  /** Priced triangles: the tufts' window plus rocks and strips */
  tris: number
  laid: number
  calls: number
  ms: number
}

export interface CellEpic {
  group: THREE.Group
  info: CellEpicInfo
  repaint(look: GroundLookHandle): Steps<void>
  /** Camera moved: the tufts each sector draws. Returns the instances drawn */
  lod(camX: number, camZ: number): number
}

interface Sector {
  mesh: THREE.InstancedMesh
  items: Tuft[]
  ranks: Float32Array
  box: [number, number, number, number]
  share: number
}

const WHITE = new THREE.Color('#ffffff')
const SNOW = new THREE.Color('#eef1f6')
const ROCK_BASE = new THREE.Color('#8d8a83')
const ROCK_DARK = new THREE.Color('#6f6b63')
const ROCK_LIGHT = new THREE.Color('#a59f92')

export function* buildCellEpic(a: EpicArgs): Steps<CellEpic> {
  const t00 = performance.now()
  const { data, cell, ctx, runs, field, sampler, water, reuse, geometry } = a
  const { bounds } = ctx
  const group = new THREE.Group()
  group.name = 'epic'
  const info: CellEpicInfo = { tufts: 0, rocks: 0, strips: 0, tris: 0, laid: 0, calls: 0, ms: 0 }
  const enhanced = geometry.enhancedVegetation === true
  const sectors: Sector[] = []
  const uv = tileAffine(cell, ctx)
  const osmCode = rasterProbe(data, uv)
  const wcAt = a.ground ? (x: number, z: number) => a.ground!.data.landcoverAt(x, z) : () => 0
  const owns = (x: number, z: number) => {
    const [u, v] = uv(x, z)
    return u >= 0 && u < 1 && v >= 0 && v < 1 && x >= bounds.minX && x < bounds.maxX && z >= bounds.minZ && z < bounds.maxZ
  }
  const edge = (x: number, z: number) => (field ? field.at(x, z) : Infinity)
  const rc = reuse?.cc.rc ?? null
  const standing = reuse?.standing ?? null
  const groundY = (x: number, z: number) => sampler.heightAt(x, z)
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
  const inWater = (x: number, z: number) => !!water && waterBlocked(water, { cx: x, cz: z, w: 1, d: 1, ux: 1, uz: 0 } as never)
  let mark = performance.now()
  const slice = function* (): Steps<void> {
    if (performance.now() - mark > 4) {
      yield
      mark = performance.now()
    }
  }
  const M = new THREE.Matrix4()
  const Q = new THREE.Quaternion()
  const E = new THREE.Euler()
  const UPV = new THREE.Vector3(0, 1, 0)
  const V = new THREE.Vector3()
  const S3 = new THREE.Vector3()
  const C = new THREE.Color()

  // ---- grass tufts: grass, meadow and farm ground along the rider's road, clear of roads and houses
  if (geometry.grassDensity > 0 && runs.length) {
    stepLabel.now = 'epic grass'
    const grassGround = (x: number, z: number): boolean => {
      if (!owns(x, z)) return false
      const osm = osmCode(x, z)
      if (osm === GROUND_CODE.water || osm === BUILDING_CODE || osm === GROUND_CODE.rock || osm === GROUND_CODE.ice) return false
      const gap = edge(x, z)
      if (gap < (enhanced ? 1.05 : 1.2)) return false
      const wc = wcAt(x, z)
      if (enhanced && (osm === GROUND_CODE.wood || (osm === 0 && wc === 10))) {
        if (gap > 5 || wc === 50) return false
      } else if (enhanced && osm === GROUND_CODE.residential) {
        if (wc !== 30 || gap < 1.8) return false
      } else if (osm === 0) {
        if (!(wc === 0 || wc === 30 || wc === 40)) return false
      } else if (osm !== GROUND_CODE.grass && osm !== GROUND_CODE.farmland) return false
      const y = groundY(x, z)
      if (!Number.isFinite(y) || y > 2800) return false
      if ((y >= 1600 || wcAt(x, z) === 60) && stoneExposure(osm, wcAt(x, z), y, 1, ...ctx.proj.toLngLat(x, z)) > .5) return false
      if (rc && rc.hitR(x, y - 0.3, y + 1, z, 0.5) !== null) return false
      return offHouse(x, z, 0.8) && !inWater(x, z)
    }
    const tufts = yield* tuftSitesSteps(
      runs.map((r) => ({ track: r.track, half: r.half })),
      { density: geometry.grassDensity, enhanced, seed: Math.imul(cell.x, 2654435761) ^ Math.imul(cell.y, 40503) ^ 0x9173, ok: grassGround },
    )
    info.tufts = tufts.length
    if (tufts.length) {
      const geo = enhanced ? meadowGeometry() : tuftGeometry()
      const sectorM = enhanced ? MEADOW_SECTOR_M : GRASS_SECTOR_M
      geo.name = 'epic grass'
      const by = new Map<string, Tuft[]>()
      for (const t of tufts) {
        const key = `${Math.floor(t.x / sectorM)}:${Math.floor(t.z / sectorM)}`
        let l = by.get(key)
        if (!l) by.set(key, (l = []))
        l.push(t)
      }
      for (const list of by.values()) {
        yield* slice()
        // Rank by the stable number: the distance rule keeps the first share
        list.sort((p, q) => p.k - q.k)
        const mesh = new THREE.InstancedMesh(geo, a.mats.grass, list.length)
        mesh.userData.kind = 'epic grass'
        mesh.userData.caster = false
        let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
        list.forEach((t, i) => {
          M.compose(V.set(t.x, groundY(t.x, t.z) - 0.03, t.z), Q.setFromAxisAngle(UPV, t.yaw), S3.set(t.sx, t.sy, t.sx))
          mesh.setMatrixAt(i, M)
          mesh.setColorAt(i, WHITE)
          x0 = Math.min(x0, t.x)
          x1 = Math.max(x1, t.x)
          z0 = Math.min(z0, t.z)
          z1 = Math.max(z1, t.z)
        })
        mesh.instanceMatrix.needsUpdate = true
        mesh.computeBoundingSphere()
        mesh.count = 0
        mesh.visible = false
        group.add(mesh)
        sectors.push({ mesh, items: list, ranks: Float32Array.from(list, (t) => t.k), box: [x0, x1, z0, z1], share: 1 })
        info.calls++
      }
      info.laid += tufts.length * (enhanced ? MEADOW_TRIS : GRASS_TRIS)
      info.tris += grassPriced(tufts.length, runs.reduce((s, r) => s + r.track.total, 0), enhanced)
    }
  }

  // ---- rock outcrops: steep or rocky terrain triangles near the route, one instanced mesh
  let rocks: RockSite[] = []
  let rockMesh: THREE.InstancedMesh | null = null
  /** F1: the outcrops take the biome row's rock (today's grey where there is none), a +-12 % value spread */
  const paintRocks = (look: GroundLookHandle | undefined) => {
    if (!rockMesh) return
    rocks.forEach((r, i) => {
      const m = look ? look.mixAt(r.x, r.z) : null
      const id = m ? (m.b && r.rank < m.t ? m.b : m.a) : null
      const [lng, lat] = ctx.proj.toLngLat(r.x, r.z)
      const palette = rockTintAt(lng, lat, r.y, rockAt(lng, lat))
      if (palette) C.set(palette.rock).multiplyScalar(.54 + .25 * r.tone)
      else if (id && id !== 'temperate') C.set(rowOf(id).rock).multiplyScalar(0.88 + r.tone * 0.24)
      else C.copy(ROCK_BASE).lerp(r.tone < 0.5 ? ROCK_DARK : ROCK_LIGHT, Math.abs(r.tone - 0.5) * 2)
      rockMesh!.setColorAt(i, C)
    })
    if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true
  }
  if (geometry.rocks && a.terrain) {
    stepLabel.now = 'epic rocks'
    const rockSeed = (Math.imul(cell.x, 40503) ^ Math.imul(cell.y, 2654435761) ^ 0x4421) | 0
    const route = a.routeDist
    const found: RockSite[] = []
    const P = a.terrain.position
    const I = a.terrain.index
    const pr = {
      routeDist: (x: number, z: number) => (route ? route(x, z, 700) : edge(x, z)),
      owns,
      rocky: (x: number, z: number) => {
        const osm = osmCode(x, z)
        return osm === GROUND_CODE.rock || (osm === 0 && wcAt(x, z) === 60)
      },
      groundY,
      blocked: (x: number, z: number, y: number, r: number, h: number) => edge(x, z) < r + 2.5 || (!!rc && rc.hitR(x, y - 0.3, y + h, z, r) !== null) || !offHouse(x, z, r + 1) || inWater(x, z),
    }
    for (let t = 0; t < I.length; t += 3 * 400) {
      rockSites(P, I, t, Math.min(I.length, t + 3 * 400), pr, rockSeed, found)
      yield* slice()
    }
    // F1: Epic 160, High and Ultra a share that fits the ledger (rockCapFor)
    rocks = keepRocks(found, vergeOff() ? Math.min(CELL_MAX_ROCKS, geometry.strata ? CELL_MAX_ROCKS : 0) : Math.min(CELL_MAX_ROCKS, rockCapFor(geometry)))
    info.rocks = rocks.length
    if (rocks.length) {
      const bedrock = rockAt(...ctx.proj.toLngLat(rocks[0].x, rocks[0].z))
      const mesh = new THREE.InstancedMesh(rockGeometry(0x5eed ^ cell.x * 31 ^ cell.y, bedrock), a.mats.rock, rocks.length)
      rocks.forEach((r, i) => {
        M.compose(V.set(r.x, r.y, r.z), Q.setFromEuler(E.set(r.ex, r.ey, r.ez)), S3.set(r.s, r.s * r.sy, r.s * r.sz))
        mesh.setMatrixAt(i, M)
      })
      rockMesh = mesh
      paintRocks(a.ground?.look)
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.userData.kind = 'epic rocks'
      mesh.userData.caster = true
      mesh.computeBoundingSphere()
      group.add(mesh)
      info.calls++
      info.laid += rocks.length * ROCK_TRIS
      info.tris += rocks.length * ROCK_TRIS
    }
  }

  // ---- crop strips on the farmland polygons within reach of a road (High and up), one vertex-coloured mesh
  interface Strip { cell: StripCell; crop: number; v0: number }
  const strips: Strip[] = []
  let stripColour: THREE.BufferAttribute | null = null
  let stripYs: Float32Array | null = null
  if (geometry.treeDensity >= STRIPS_FROM_DENSITY && data.mvtOk) {
    stepLabel.now = 'epic strips'
    const polys = [...data.mvt.fields]
      .filter((f: FieldPolygon) => f.kind === 'farmland')
      .map((f) => {
        let d = Infinity
        for (let k = 0; k < f.ring.length; k += Math.max(1, Math.floor(f.ring.length / 12))) d = Math.min(d, edge(f.ring[k][0], f.ring[k][1]))
        return { f, d }
      })
      .filter((e) => e.d < STRIP_REACH_M)
      .sort((p, q) => p.d - q.d)
    const ok = (x: number, z: number) => edge(x, z) >= STRIP_ROAD_M && Number.isFinite(groundY(x, z)) && offHouse(x, z, 1) && !inWater(x, z)
    const look0 = a.ground?.look
    const zoneAt = (x: number, z: number) => {
      if (!look0) return 'generic' as const
      const [lng, lat] = ctx.proj.toLngLat(x, z)
      return look0.env.zoneAt(lng, lat, groundY(x, z))
    }
    const stripCap = Math.max(12, Math.round(CELL_MAX_STRIPS * Math.min(1, geometry.treeDensity / 1.8)))
    for (const { f } of polys) {
      if (strips.length >= stripCap) break
      yield* slice()
      const c0 = f.ring[0]
      if (!owns(c0[0], c0[1])) continue
      const crop = CROPS.indexOf(cropOf(zoneAt(c0[0], c0[1]), hash01(c0[0] * 11, c0[1] * 3)))
      for (const c of stripCells(f, ok)) {
        if (strips.length >= stripCap) break
        if (owns(c.cx, c.cz)) strips.push({ cell: c, crop, v0: 0 })
      }
    }
    info.strips = strips.length
    if (strips.length) {
      // Each cell a 2 x 2 patch following the drawn ground (8 triangles), 12 cm above it
      const n = strips.length * STRIP_TRIS * 3
      const pos = new Float32Array(n * 3)
      let o = 0
      const pt = (u: number, v: number, c: StripCell): [number, number] => {
        const [p0, p1, p2, p3] = c.corners
        const a0 = p0[0] + (p1[0] - p0[0]) * u
        const b0 = p0[1] + (p1[1] - p0[1]) * u
        const a1 = p3[0] + (p2[0] - p3[0]) * u
        const b1 = p3[1] + (p2[1] - p3[1]) * u
        return [a0 + (a1 - a0) * v, b0 + (b1 - b0) * v]
      }
      stripYs = new Float32Array(strips.length)
      strips.forEach((s, si) => {
        s.v0 = o / 3
        const g: Array<[number, number, number]> = []
        for (let j = 0; j <= 2; j++) for (let i = 0; i <= 2; i++) {
          const [x, z] = pt(i / 2, j / 2, s.cell)
          g.push([x, groundY(x, z) + 0.12, z])
        }
        stripYs![si] = g[4][1]
        const quad = (i: number, j: number) => {
          const a0 = g[j * 3 + i], b0 = g[j * 3 + i + 1], c0 = g[(j + 1) * 3 + i + 1], d0 = g[(j + 1) * 3 + i]
          // Faced up
          const ny = (b0[2] - a0[2]) * (c0[0] - a0[0]) - (b0[0] - a0[0]) * (c0[2] - a0[2])
          const tri = ny >= 0 ? [a0, b0, c0, a0, c0, d0] : [a0, c0, b0, a0, d0, c0]
          for (const q of tri) {
            pos[o++] = q[0]
            pos[o++] = q[1]
            pos[o++] = q[2]
          }
        }
        quad(0, 0)
        quad(1, 0)
        quad(0, 1)
        quad(1, 1)
      })
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      stripColour = new THREE.BufferAttribute(new Float32Array(pos.length), 3)
      g.setAttribute('color', stripColour)
      g.computeVertexNormals()
      g.computeBoundingSphere()
      const mesh = new THREE.Mesh(g, a.mats.strips)
      mesh.userData.kind = 'epic strips'
      mesh.userData.caster = false
      group.add(mesh)
      info.calls++
      info.laid += strips.length * STRIP_TRIS
      info.tris += strips.length * STRIP_TRIS
    }
  }

  const stripPaint = (look: GroundLookHandle) => {
    if (!stripColour) return
    const arr = stripColour.array as Float32Array
    strips.forEach((s, si) => {
      const { cx, cz } = s.cell
      const lk = look.lookAt(cx, cz)
      let k: THREE.Color
      if (stripYs![si] > lk.snowLineM) k = SNOW
      else {
        const real = look.groundLookAt(cx, cz).crop?.(cx, cz)
        k = real ? real[s.cell.slot] : C.set(lk.crops[CROPS[s.crop % CROPS.length]][s.cell.slot])
      }
      for (let v = 0; v < STRIP_TRIS * 3; v++) {
        const i = 3 * (s.v0 + v)
        arr[i] = k.r
        arr[i + 1] = k.g
        arr[i + 2] = k.b
      }
    })
    stripColour.needsUpdate = true
  }
  function* tuftPaint(look: GroundLookHandle): Steps<void> {
    const high = new THREE.Color()
    for (const sec of sectors) {
      if (enhanced) {
        const x = (sec.box[0] + sec.box[2]) / 2, z = (sec.box[1] + sec.box[3]) / 2
        const biome = look.mixAt(x, z)
        sec.share = NO_COVER_BIOMES.has(biome.a) && biome.t < .5 ? 0 : (look.lookAt(x, z).tuftShare ?? 1)
      }
      for (let i = 0; i < sec.items.length; i++) {
        if (i % 64 === 0) yield* slice()
        const t = sec.items[i]
        const lk = look.lookAt(t.x, t.z)
        const pal = lk.tufts.length ? lk.tufts : [lk.grass.low]
        if (!enhanced) {
          sec.mesh.setColorAt(i, C.set(pickOf(pal, t.k)).lerp(high.set(lk.grass.high), ((i * 13) % 10) / 20))
          continue
        }
        // Colour and distance rank must be independent as the sector thins.
        const hue = (t.k * 37) % 1
        sec.mesh.setColorAt(i, C.set(pickOf(pal, hue)).lerp(high.set(lk.grass.low), .42 + .36 * hue))
      }
      if (sec.mesh.instanceColor) sec.mesh.instanceColor.needsUpdate = true
    }
  }
  const first = a.ground?.look
  if (first) {
    yield* tuftPaint(first)
    stripPaint(first)
  }
  info.ms = performance.now() - t00
  let camX = Infinity
  let camZ = Infinity
  const apply = (sec: Sector): number => {
    const d = boxDist(sec.box[0], sec.box[1], sec.box[2], sec.box[3], camX, camZ)
    const n = countFor(sec.ranks, sec.share * grassReach(d, enhanced))
    sec.mesh.count = n
    sec.mesh.visible = n > 0
    return n
  }
  return {
    group,
    info,
    *repaint(look) {
      yield* tuftPaint(look)
      paintRocks(look)
      yield
      stripPaint(look)
      for (const sec of sectors) apply(sec)
    },
    lod(x, z) {
      camX = x
      camZ = z
      let n = 0
      for (const sec of sectors) n += apply(sec)
      return n
    },
  }
}
