import { churchSightlines } from '../shared/churches'
import { onTenerife } from '../shared/atmosphere'
// World v2 life of a cell (job J11): herds with the region's fauna, circling flocks, chimney smoke, birds on the ridges and
// walkers on the village verges, built from the same parts as the v1 life (LIFE_KIT of world3d/life-scene.ts) into ONE
// animated mesh per R0 cell (one draw call, the animation in the vertex shader, the season mask hides what is out of season).
//
// Placement is cell-native: herds and flocks sample the cell (not a route corridor), on grass and farmland the OSM raster
// and WorldCover call open, clear of roads (the J9 clearance index and the distance field), houses (the standing footprints),
// water (the J8 registry) and steep ground. Smoke and perched birds come from the houses the buildings step kept.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import { stepLabel, type Steps } from '../shared/steps'
import { WORLDCOVER, WC_SHRUB_CODE, WC_BARE_CODE } from '../shared/landcover'
import { GROUND_CODE, BUILDING_CODE } from '../shared/mvt-classes'
import { deerHabitat } from '../shared-scene/deer-habitat'
import { FAUNA_REGIONS, HERD, faunaFor, herdGroundOk, type Animal } from '../shared/fauna'
import { ALL_SEASONS, LIFE_CAPS, VERGE_MIN_M, herdFor, herdMask, smokeMask, type Herd, type Summit } from '../shared/life'
import { countryOf } from '../shared/zones'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { routeSamplesIn, spectatorMask, spectatorStations, townHallOf } from '../v2/route-sites'
import type { DetailGeometry } from '../shared/detail'
import type { CellId } from '../v2/cells'
import type { DistanceField } from '../v2/distance-field'
import { hash01, rng } from '../v2/cell-flora'
import { STRIP_HALF_M } from '../v2/cell-terrain'
import { bankSites, roadsideGroves, trackSites, type GroveSite } from '../shared-scene/roadside-groves'
import { waterBlocked, type RoadLine, type WaterProbe } from '../v2/cell-placement'
import type { TerrainSampler } from '../v2/terrain-sampler'
import type { MeadowSite } from '../shared-scene/meadow'
import { plantVerge } from '../shared-scene/live-verge'
import { stoneExposure } from './exposed-stone'
import { rockAt } from '../shared/rock'
import { LIFE_KIT } from '../shared-scene/life-scene'
import type { CellData } from './cell-data'
import type { BuildCtx } from './cell-stream'
import type { BuildingsReuse } from './cell-buildings'
import type { GroundData } from './ground-sources'
import type { GroundLookHandle } from './ground-look'
import { rasterProbe, tileAffine } from './cell-vegetation'

const { LifeCells, place, yawOf, tpl, at, box, C, STILL, PERSON, SHOULDER_R, SHIRTS, TROUSERS, SKINS, COW, COW_NECK, SHEEP, SHEEP_NECK, WILD, COATS, DEFAULT_COATS, flightHabitat, addSoaringBird, BIRD, PERCH, PUFF, FLAGS, addFlag, addTerrace, addLaundry } = LIFE_KIT
void tpl
void at
void box

const UP = new THREE.Vector3(0, 1, 0)
const Z3 = new THREE.Vector3()

import type { SceneryWorker } from '../shared/scenery-mesh'

export interface LifeArgs {
  worker?: SceneryWorker
  data: CellData
  cell: CellId
  ctx: BuildCtx
  field: DistanceField | null
  sampler: TerrainSampler
  lines?: readonly RoadLine[]
  groveCap?: number
  rivers?: Parameters<typeof bankSites>[0]
  water: WaterProbe | null
  reuse: BuildingsReuse | null
  geometry: DetailGeometry
  /** Share of the caps this cell may use (the dense-cell rule, J11b); 1 without it */
  scale?: number
  material: THREE.Material
  ground?: { look: GroundLookHandle; data: GroundData }
  /** The rider's route: spectators line the last stretch of each climb, terraces stand by its village streets (P5) */
  route?: { track: Track; summits: readonly Summit[] }
}

export interface CellLifeInfo {
  gardenWalls: number
  floweringHedges: number
  regionalModels: number
  vergePlants: number
  herds: number
  animals: number
  flocks: number
  birds: number
  smokes: number
  perched: number
  walkers: number
  /** P5: people waving on the last stretch of the climbs, flags on churches and town halls, café terraces, laundry lines */
  spectators: number
  flags: number
  terraces: number
  laundry: number
  /** Living things in all (animals, flock birds, smokes, perched birds, walkers) */
  total: number
  tris: number
  calls: number
  ms: number
}

const EMPTY: CellLifeInfo = { gardenWalls: 0, floweringHedges: 0, regionalModels: 0, vergePlants: 0, herds: 0, animals: 0, flocks: 0, birds: 0, smokes: 0, perched: 0, walkers: 0, spectators: 0, flags: 0, terraces: 0, laundry: 0, total: 0, tris: 0, calls: 0, ms: 0 }
/** A cell's share of the Low caps: the Low caps are per 5 km chunk of route, a cell is 1.7 km square */
const SHARE = 0.45

export const lifeDirectorOff = (): boolean => engineDebug().life2Off

// Spread a fixed number of candidates over the other streets. A dense city
// tile has thousands of them, so sample the lines directly without making tracks.
export function* sideRoadSites(lines: readonly RoadLine[], seed: number, tries: number): IterableIterator<GroveSite> {
  const rand = rng(seed)
  for (let i = 0; i < tries && lines.length; i++) {
    const l = lines[Math.floor((i + rand()) * lines.length / tries)]
    const n = Math.min(l.sx.length, l.sz.length, l.profile.y.length)
    if (n < 2 || l.cls === 'motorway') continue
    const j = Math.floor(rand() * (n - 1))
    if (l.profile.kind[j] !== 'ground' || l.profile.kind[j + 1] !== 'ground') continue
    const dx = l.sx[j + 1] - l.sx[j]
    const dz = l.sz[j + 1] - l.sz[j]
    const len = Math.hypot(dx, dz)
    if (!(len > .1)) continue
    const t = rand()
    yield { x: l.sx[j] + dx * t, z: l.sz[j] + dz * t, y: l.profile.y[j] * (1 - t) + l.profile.y[j + 1] * t,
      tx: dx / len, tz: dz / len, half: STRIP_HALF_M[l.cls] }
  }
}

export function* buildCellLife(a: LifeArgs): Steps<{ meshes: THREE.Mesh[]; info: CellLifeInfo; meadow: MeadowSite[] }> {
  const t00 = performance.now()
  const { data, cell, ctx, field, sampler, water, reuse, geometry } = a
  const { bounds } = ctx
  const richLife = !lifeDirectorOff()
  const ld = geometry.lifeDensity * (a.scale ?? 1)
  const caps = {
    herds: Math.max(1, Math.round(LIFE_CAPS.low.herds * (richLife ? 0.28 : 0.18) * ld)),
    flocks: Math.max(1, Math.round(LIFE_CAPS.low.flocks * SHARE * (richLife ? 0.85 : 0.5) * ld)),
    smokes: Math.round(LIFE_CAPS.low.smokes * SHARE * ld),
    perched: Math.round(LIFE_CAPS.low.perched * SHARE * (richLife ? 1.25 : 1) * ld),
    walkers: Math.round(LIFE_CAPS.low.walkers * SHARE * (richLife ? 1.35 : 1) * ld),
    spectators: Math.round(LIFE_CAPS.low.spectators * SHARE * ld),
    flags: Math.max(1, Math.round(LIFE_CAPS.low.flags * SHARE * ld)),
    terraces: Math.max(1, Math.round(LIFE_CAPS.low.terraces * SHARE * (richLife ? 1.5 : 1) * ld)),
    laundry: Math.round(LIFE_CAPS.low.laundry * SHARE * ld),
  }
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
  const slopeOk = (x: number, z: number, maxTilt: number) => {
    const e = 2
    const dx = (groundY(x + e, z) - groundY(x - e, z)) / (2 * e)
    const dz = (groundY(x, z + e) - groundY(x, z - e)) / (2 * e)
    return Math.hypot(dx, dz) <= maxTilt
  }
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
  const clearOfRoad = (x: number, z: number, y: number, r: number, m: number, height = 2) => edge(x, z) >= m && !(rc && rc.hitR(x, y - (height > 2 ? .7 : .3), y + height, z, r) !== null)
  const inWater = (x: number, z: number) => !!water && waterBlocked(water, { cx: x, cz: z, w: 2, d: 2, ux: 1, uz: 0 } as never)

  const cells = new LifeCells(100000, a.worker)
  const rnd = rng(Math.imul(cell.x, 2654435761) ^ Math.imul(cell.y, 40503) ^ 0x1f3a)
  const meadow: MeadowSite[] = []
  const stats: CellLifeInfo = { ...EMPTY }
  const P = new THREE.Vector3()
  let mark = performance.now()
  const slice = function* (): Steps<void> {
    if (performance.now() - mark > 1.5) {
      yield
      mark = performance.now()
    }
  }

  const person = (base: THREE.Vector3, fx: number, fz: number, mask: number, o: { wave?: number; walk?: { x: number; z: number; len: number; speed: number } } = {}) => {
    const yaw = yawOf(fx, fz)
    const M = place(base, yaw, 0.92 + rnd() * 0.16)
    const shirt = SHIRTS[Math.floor(rnd() * SHIRTS.length)]
    const legs = TROUSERS[Math.floor(rnd() * TROUSERS.length)]
    const skin = SKINS[Math.floor(rnd() * SKINS.length)]
    const ph = rnd() * 40
    const walk = o.walk
    const anim: [number, number, number, number] = walk ? [2, ph, walk.len, walk.speed] : STILL
    const axis = walk ? new THREE.Vector3(walk.x, 0, walk.z) : Z3
    cells.add(PERSON.legs, M, legs, anim, base, axis, mask)
    cells.add(PERSON.torso, M, shirt, anim, base, axis, mask)
    cells.add(PERSON.head, M, skin, anim, base, axis, mask)
    cells.add(PERSON.armL, M, shirt, anim, base, axis, mask)
    if (o.wave) cells.add(PERSON.armR, M, shirt, [1, ph, o.wave, 0], SHOULDER_R.clone().applyMatrix4(M), new THREE.Vector3(fx, 0, fz).normalize(), mask)
    else cells.add(PERSON.armR, M, shirt, anim, base, axis, mask)
  }
  /** The unit direction pointing away from the nearest road edge (the distance field's rise), null without a field or on a plateau */
  const awayFromRoad = (x: number, z: number): [number, number] | null => {
    if (!field) return null
    const gx = edge(x + 1.5, z) - edge(x - 1.5, z)
    const gz = edge(x, z + 1.5) - edge(x, z - 1.5)
    const l = Math.hypot(gx, gz)
    return l < 1e-6 ? null : [gx / l, gz / l]
  }

  // ---------- herds on the open ground ----------
  stepLabel.now = 'life herds'
  const routePts = richLife && a.route && a.route.track.n > 1 ? routeSamplesIn(a.route.track, bounds, 36) : []
  if (richLife && field && rc && (ld > 0 || a.groveCap)) {
    const landcover = (x: number, z: number) => {
      const code = osmCode(x, z)
      if (code && code !== GROUND_CODE.grass) return code
      const wc = wcAt(x, z)
      // The grove, meadow and verge passes also place plants independently
      // of the cover mesh. Give all three the same bare ground boundary.
      const y = groundY(x, z)
      if (Number.isFinite(y) && (wc === WORLDCOVER.bare || y >= 1600)
        && stoneExposure(code, wc, y, 1, ...ctx.proj.toLngLat(x, z)) > .5) return GROUND_CODE.rock
      if (code) return code
      if (wc === WORLDCOVER.shrub) return WC_SHRUB_CODE
      if (wc === WORLDCOVER.bare) return WC_BARE_CODE
      return wc === 30 ? GROUND_CODE.grass : wc === 40 ? GROUND_CODE.farmland : wc === 10 ? GROUND_CODE.wood : GROUND_CODE.none
    }
    const taken = new Set<number>()
    const keepLow = churchSightlines(data.mvtOk ? data.mvt.churches : [])
    const grove = {
      keepLow,
      owns, height: groundY,
      ground: (x: number, z: number) => {
        const c = landcover(x, z)
        if (!c && wcAt(x, z) === WORLDCOVER.built) return GROUND_CODE.residential
        if (c === GROUND_CODE.residential) {
          const wc = wcAt(x, z)
          if (wc === WORLDCOVER.water || wc === WORLDCOVER.snow) return GROUND_CODE.none
        }
        return c
      },
      zone: (x: number, z: number, y: number) => a.ground?.look.env.zoneAt(...ctx.proj.toLngLat(x, z), y) ?? 'generic',
      clear: (x: number, y: number, z: number) => {
        const key = Math.floor(x / 3) * 100000 + Math.floor(z / 3)
        if (taken.has(key) || edge(x, z) < 2.5 || rc.hitR(x, y - .4, y + 6.8, z, 2.1) !== null ||
          !offHouse(x, z, 2.1) || inWater(x, z) || !slopeOk(x, z, .43)) return false
        return true
      },
      place: (g: Parameters<typeof LIFE_KIT.addGrove>[1]) => {
        taken.add(Math.floor(g.x / 3) * 100000 + Math.floor(g.z / 3))
        if (g.model || g.wallSlope !== undefined) stats.regionalModels++
        if (g.wallSlope !== undefined) stats.gardenWalls++
        if (g.blossom) stats.floweringHedges++
        LIFE_KIT.addGrove(cells, g)
      },
    }
    const cap = a.groveCap ?? 0
    if (cap && a.rivers?.length) {
      stats.vergePlants = yield* roadsideGroves(bankSites(a.rivers), { ...grove, baseAlt: 0 }, Math.floor(cap * .28))
    }
    if (cap && routePts.length && a.route) {
      const t = a.route.track
      stats.vergePlants += yield* roadsideGroves(trackSites(t, routeSamplesIn(t, bounds, 21)), { ...grove, baseAlt: t.baseAlt }, Math.floor(cap * .76) - stats.vergePlants)
    }
    if (cap && a.lines) {
      const sites = sideRoadSites(a.lines, Math.imul(cell.x, 39373) ^ cell.y, 140)
      stats.vergePlants += yield* roadsideGroves(sites, { ...grove, baseAlt: 0 }, cap - stats.vergePlants)
    }
    if (routePts.length && a.route) stats.vergePlants += yield* plantVerge({
      toLngLat: (x, z) => ctx.proj.toLngLat(x, z),
      tenerife: (x, z) => onTenerife(...ctx.proj.toLngLat(x, z)),
      meadow, track: a.route.track, stations: routePts, owns, ground: landcover, height: groundY,
      zone: (x, z, y) => a.ground?.look.env.zoneAt(...ctx.proj.toLngLat(x, z), y) ?? 'generic',
      volcanic: (x, z) => !!rockAt(...ctx.proj.toLngLat(x, z))?.endsWith('volcanic'),
      clear: (x, y, z, h) => (h <= 2.5 || !keepLow?.(x, z)) && clearOfRoad(x, z, y, 1.85, 2.2, Math.max(h, 2)) && offHouse(x, z, 2)
        && !inWater(x, z) && slopeOk(x, z, .45),
      place: p => {
        if (p.shape.endsWith('-verge') || p.shape.endsWith('-far')) stats.regionalModels++
        LIFE_KIT.addVerge(cells, p)
      },
      limit: Math.min(210, Math.ceil(145 * ld)),
    })
  }
  const maxHerdTries = caps.herds * 45
  for (let tries = 0; tries < maxHerdTries && stats.herds < caps.herds; tries++) {
    yield* slice()
    let x: number
    let z: number
    // S12: first two-thirds of tries sample pastures 22-165 m off the rider's road so herds stand in the saddle view
    if (routePts.length && tries < maxHerdTries * 0.65) {
      const rs = routePts[Math.floor(rnd() * routePts.length)]
      const rp = trackAt(a.route!.track, rs)
      const [rtx, rtz] = tangentAt(a.route!.track, rs, 8)
      const side = rnd() < 0.5 ? -1 : 1
      const distOff = 22 + rnd() * 140
      const alongOff = (rnd() - 0.5) * 38
      x = rp.x - rtz * distOff * side + rtx * alongOff
      z = rp.z + rtx * distOff * side + rtz * alongOff
    } else {
      x = bounds.minX + rnd() * (bounds.maxX - bounds.minX)
      z = bounds.minZ + rnd() * (bounds.maxZ - bounds.minZ)
    }
    if (!owns(x, z)) continue
    const osm = osmCode(x, z)
    const wc = wcAt(x, z)
    if (osm === GROUND_CODE.wood || osm === GROUND_CODE.water || osm === GROUND_CODE.rock || osm === GROUND_CODE.ice || osm === GROUND_CODE.residential || osm === BUILDING_CODE || wc === 10 || wc === 50 || wc === 80 || wc === 70) continue
    const code = osm !== 0 ? osm : wc === 30 ? GROUND_CODE.grass : wc === 40 ? GROUND_CODE.farmland : wc === 60 ? GROUND_CODE.sand : GROUND_CODE.none
    if (code !== GROUND_CODE.grass && code !== GROUND_CODE.farmland && code !== GROUND_CODE.none && code !== GROUND_CODE.sand) continue
    const y = groundY(x, z)
    if (!Number.isFinite(y) || y > 2400) continue
    if (!clearOfRoad(x, z, y, 3, 16) || !offHouse(x, z, 8) || inWater(x, z) || !slopeOk(x, z, 0.35)) continue
    const groundR = code === GROUND_CODE.farmland ? rnd() : 0
    const [lng, lat] = ctx.proj.toLngLat(x, z)
    const zone = a.ground ? a.ground.look.env.zoneAt(lng, lat, y) : 'generic'
    const place0 = a.ground ? a.ground.look.env.placeAt(x, z, y) : null
    const fauna = place0 && place0.region && FAUNA_REGIONS.has(place0.region as never) ? faunaFor(place0.region as never, place0.biome as never, rnd(), place0 as never) : 'farm'
    if (fauna === null || (fauna === 'farm' && code !== GROUND_CODE.grass && code !== GROUND_CODE.farmland)) continue
    const animal: Animal | null = fauna === 'farm' ? herdFor(zone, y, rnd()) : fauna
    if (!animal || !herdGroundOk(animal, code, groundR)) continue
    const heading = rnd() * Math.PI * 2
    let placed = 0
    const wild = animal !== 'cow' && animal !== 'sheep' ? WILD[animal] : null
    const size = HERD[animal]
    const deer = !wild && code === GROUND_CODE.grass && edge(x, z) < 85 && deerHabitat(zone, y, x, z,
      (px, pz) => osmCode(px, pz) === GROUND_CODE.wood)
    const n = deer ? 2 : wild ? size.min + Math.floor(rnd() * (size.max - size.min + 1)) : animal === 'sheep' ? 5 + Math.floor(rnd() * 7) : 3 + Math.floor(rnd() * 5)
    const spread = wild ? size.spread : animal === 'sheep' ? 18 : 26
    const mask = wild ? ALL_SEASONS : herdMask(animal as Herd, zone)
    const coatSet = wild ? wild.coats : (COATS[zone] ?? DEFAULT_COATS)
    const coat = coatSet[Math.floor(rnd() * coatSet.length)].map(C)
    for (let k = 0; k < n * 3 && placed < n; k++) {
      const ax = x + (rnd() - 0.5) * spread
      const az = z + (rnd() - 0.5) * spread
      if (!owns(ax, az)) continue
      const c2 = osmCode(ax, az)
      if (c2 === GROUND_CODE.water || c2 === GROUND_CODE.wood || c2 === BUILDING_CODE || c2 === GROUND_CODE.rock) continue
      const ay = groundY(ax, az)
      if (!clearOfRoad(ax, az, ay, 1.5, 14) || !offHouse(ax, az, 4) || inWater(ax, az)) continue
      const yaw = heading + (rnd() - 0.5) * 1.4
      P.set(ax, ay - 0.05, az)
      const M = place(P, yaw, 0.9 + rnd() * 0.2)
      const ph = rnd() * 60
      const lateral = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion().setFromAxisAngle(UP, yaw))
      if (deer) {
        if (c2 !== GROUND_CODE.grass || !slopeOk(ax, az, .15)) continue
        LIFE_KIT.addDeer(cells, placed > 0, M, P, lateral, ph)
      } else if (wild) {
        const neck = wild.neck.clone().applyMatrix4(M)
        for (const part of wild.parts) {
          if (part.head) cells.add(part.t, M, coat[part.c], [4, ph, wild.nod, 0], neck, lateral, ALL_SEASONS)
          else cells.add(part.t, M, coat[part.c], STILL, P, Z3, ALL_SEASONS)
        }
      } else if (field && edge(ax, az) < 85 && clearOfRoad(ax, az, ay, 2, 14)) {
        LIFE_KIT.addLivestock(cells, animal as Herd, M, P, lateral, ph, mask, coat)
        if (animal === 'sheep') rnd()
      } else if (animal === 'cow') {
        cells.add(COW.body, M, coat[0], STILL, P, Z3, mask)
        cells.add(COW.patch, M, coat[1], STILL, P, Z3, mask)
        for (const l of COW.legs) cells.add(l, M, coat[0], STILL, P, Z3, mask)
        const neck = COW_NECK.clone().applyMatrix4(M)
        cells.add(COW.head, M, coat[2], [4, ph, -1.1, 0], neck, lateral, mask)
        cells.add(COW.muzzle, M, C('#cdbfb0'), [4, ph, -1.1, 0], neck, lateral, mask)
      } else {
        const wool = C(rnd() < 0.1 ? '#6a5f55' : '#ece6d6')
        const dark = C('#3a3330')
        cells.add(SHEEP.body, M, wool, STILL, P, Z3, mask)
        for (const l of SHEEP.legs) cells.add(l, M, dark, STILL, P, Z3, mask)
        cells.add(SHEEP.head, M, dark, [4, ph, -1.0, 0], SHEEP_NECK.clone().applyMatrix4(M), lateral, mask)
      }
      placed++
    }
    if (placed) {
      stats.herds++
      stats.animals += placed
    }
  }

  // ---------- flocks circling over the land (and white gulls / terns over coasts and lakes) ----------
  yield
  stepLabel.now = 'life flocks'
  for (let k = 0, tries = 0; stats.flocks < caps.flocks && tries < caps.flocks * 14; tries++, k++) {
    yield* slice()
    let cx: number
    let cz: number
    if (routePts.length && tries < caps.flocks * 9) {
      const rs = routePts[Math.floor(rnd() * routePts.length)]
      const rp = trackAt(a.route!.track, rs)
      const ang0 = rnd() * Math.PI * 2
      const rad0 = 35 + rnd() * 175
      cx = rp.x + Math.cos(ang0) * rad0
      cz = rp.z + Math.sin(ang0) * rad0
    } else {
      cx = bounds.minX + (0.15 + rnd() * 0.7) * (bounds.maxX - bounds.minX)
      cz = bounds.minZ + (0.15 + rnd() * 0.7) * (bounds.maxZ - bounds.minZ)
    }
    if (!owns(cx, cz)) continue
    const gy = groundY(cx, cz)
    if (!Number.isFinite(gy)) continue
    const nearWater = richLife && (inWater(cx, cz) || inWater(cx + 45, cz) || inWater(cx - 45, cz) || inWater(cx, cz + 45) || inWater(cx, cz - 45))
    const centre = new THREE.Vector3(cx, gy + (nearWater ? 18 + rnd() * 26 : 28 + rnd() * 40), cz)
    const kind = flightHabitat(centre, groundY, nearWater || osmCode(cx, cz) === GROUND_CODE.water, 0)
    const speed = (0.22 + rnd() * 0.22) * (rnd() < 0.5 ? -1 : 1)
    const n = nearWater ? 6 + Math.floor(rnd() * 6) : 5 + Math.floor(rnd() * 5)
    const visibleBirds = kind === 'raptor' ? 1 : kind === 'gull' ? 3 : n
    const bodyCol = nearWater ? C('#f1f3f6') : C(rnd() < 0.7 ? '#2f3238' : '#5a4a3e')
    const wingCol = nearWater ? C(rnd() < 0.65 ? '#e4e9f0' : '#cfd7e2') : bodyCol
    for (let b = 0; b < n; b++) {
      if (b % 3 === 2) yield* slice()
      const r = 10 + rnd() * 22
      const ang = rnd() * Math.PI * 2
      const pos = new THREE.Vector3(cx + Math.cos(ang) * r, centre.y + (rnd() - 0.5) * 6, cz + Math.sin(ang) * r)
      const rx = pos.x - cx
      const rz = pos.z - cz
      const sg = Math.sign(speed)
      const size = (nearWater ? 1.3 : 1.2) + rnd() * .5
      const ph = rnd() * 10
      if (kind) {
        if (b < visibleBirds) addSoaringBird(cells, kind, pos, centre, speed, ph)
        continue
      }
      const M = place(pos, yawOf(rz * sg, -rx * sg), size)
      cells.add(BIRD.body, M, bodyCol, [6, ph, speed, 0], centre, Z3, ALL_SEASONS)
      cells.add(BIRD.wingL, M, wingCol, [6, ph, speed, 0], centre, UP, ALL_SEASONS)
      cells.add(BIRD.wingR, M, wingCol, [6, ph, speed, 0], centre, UP, ALL_SEASONS)
    }
    stats.flocks++
    stats.birds += visibleBirds
    yield* slice()
  }

  // ---------- houses: chimney smoke, birds on the ridge ----------
  stepLabel.now = 'life houses'
  const houses = reuse?.houses ?? []
  let hn = 0
  for (const h of houses) {
    if (++hn % 20 === 0) yield* slice()
    const hr = rng(Math.round(h.rect.cx * 37 + h.rect.cz * 11) >>> 0)
    hr()
    if (h.chimney && stats.smokes < caps.smokes) {
      const mask = smokeMask(hr())
      if (mask) {
        const top = new THREE.Vector3(...h.chimney)
        const period = 6 + hr() * 2
        const ph = hr() * 50
        const grey = C(hr() < 0.5 ? '#ececee' : '#dedfe3')
        for (let k = 0; k < 4; k++) cells.add(PUFF, new THREE.Matrix4().makeTranslation(top.x, top.y, top.z), grey, [5, ph + (k * period) / 4, 6.5, period], top, Z3, mask)
        stats.smokes++
      }
    }
    if (h.ridge && h.d < 220 && stats.perched < caps.perched && hr() < 0.06) {
      const [p0, p1] = h.ridge
      const n = 2 + Math.floor(hr() * 2)
      const yaw = yawOf(p1[0] - p0[0], p1[2] - p0[2]) + (hr() < 0.5 ? Math.PI / 2 : -Math.PI / 2)
      for (let k = 0; k < n; k++) {
        const u = 0.15 + hr() * 0.7
        const pos = new THREE.Vector3(p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u + 0.02, p0[2] + (p1[2] - p0[2]) * u)
        const M = place(pos, yaw + (hr() - 0.5) * 0.8)
        const ink = C('#2b2d33')
        cells.add(PERCH.body, M, ink, STILL, pos, Z3, ALL_SEASONS)
        cells.add(PERCH.head, M, ink, STILL, pos, Z3, ALL_SEASONS)
      }
      stats.perched++
    }
    // Laundry lines behind the houses of the sunny zones, away from the road (never in winter)
    if ((h.zone === 'provence' || h.zone === 'spain-med') && h.d < 160 && stats.laundry < caps.laundry && hr() < 0.2) {
      const away = awayFromRoad(h.rect.cx, h.rect.cz)
      if (!away) continue
      const [ax, az] = away
      const back = Math.max(h.rect.w, h.rect.d) / 2 + 2.5
      const cx = h.rect.cx + ax * back
      const cz = h.rect.cz + az * back
      const lx = -az
      const lz = ax
      const ends = [[cx - lx * 2, cz - lz * 2], [cx + lx * 2, cz + lz * 2]]
      if (!owns(cx, cz) || ends.some(([x, z]) => !offHouse(x, z, 0.4) || inWater(x, z) || edge(x, z) < 2.5 || osmCode(x, z) === GROUND_CODE.water)) continue
      const y0 = Math.min(groundY(ends[0][0], ends[0][1]), groundY(ends[1][0], ends[1][1]))
      if (!Number.isFinite(y0)) continue
      addLaundry(cells, cx, cz, lx, lz, ax, az, y0, hr)
      stats.laundry++
    }
  }

  // ---------- walkers on the verges of village streets: from the houses that stand by a road ----------
  stepLabel.now = 'life walkers'
  const houseMaxD = richLife ? 22 : 14
  const houseWalkOdds = richLife ? 0.24 : 0.12
  for (const h of houses) {
    if (stats.walkers >= caps.walkers) break
    if (h.d > houseMaxD || hash01(h.rect.cx * 0.37, h.rect.cz * 0.11) > houseWalkOdds) continue
    yield* slice()
    // From the house toward the road along the distance field's fall until a metre off the edge
    let x = h.rect.cx
    let z = h.rect.cz
    let ok = false
    for (let k = 0; k < 40; k++) {
      const d = edge(x, z)
      if (d <= 1.2) {
        ok = true
        break
      }
      const e = 1.5
      const gx = edge(x + e, z) - edge(x - e, z)
      const gz = edge(x, z + e) - edge(x, z - e)
      const l = Math.hypot(gx, gz)
      if (l < 1e-6) break
      const step = Math.min(1.5, d - 1)
      x -= (gx / l) * step
      z -= (gz / l) * step
    }
    if (!ok || !owns(x, z)) continue
    const gx = edge(x + 1.5, z) - edge(x - 1.5, z)
    const gz = edge(x, z + 1.5) - edge(x, z - 1.5)
    const l = Math.hypot(gx, gz) || 1
    // Along the street: across the field's gradient
    const tx = -gz / l
    const tz = gx / l
    const len = 5 + rnd() * 4
    const pts: Array<[number, number]> = [[x, z], [x + (tx * len) / 2, z + (tz * len) / 2], [x + tx * len, z + tz * len]]
    if (!pts.every(([px, pz]) => owns(px, pz) && edge(px, pz) >= 0.7 && offHouse(px, pz, -0.3) && !inWater(px, pz))) continue
    const y0 = groundY(pts[0][0], pts[0][1])
    const y1 = groundY(pts[2][0], pts[2][1])
    if (!Number.isFinite(y0) || Math.abs(y1 - y0) > 0.4) continue
    person(new THREE.Vector3(x, (y0 + y1) / 2 - 0.03, z), tx, tz, ALL_SEASONS, { walk: { x: tx, z: tz, len, speed: 0.9 + rnd() * 0.5 } })
    stats.walkers++
  }

  // S12: waterfront promenade & town-boulevard strollers along the rider's route
  if (richLife && a.route && a.route.track.n > 1 && stats.walkers < caps.walkers) {
    const tr = a.route.track
    const walkSamples = routeSamplesIn(tr, bounds, 42)
    for (const s of walkSamples) {
      if (stats.walkers >= caps.walkers) break
      if (hash01(s * 0.19, cell.x * 7 + cell.y * 13) > 0.45) continue
      const p = trackAt(tr, s)
      const nearWaterfront = inWater(p.x + 36, p.z) || inWater(p.x - 36, p.z) || inWater(p.x, p.z + 36) || inWater(p.x, p.z - 36)
      const nearTown = osmCode(p.x, p.z) === GROUND_CODE.residential || houses.some((h) => Math.abs(h.rect.cx - p.x) < 75 && Math.abs(h.rect.cz - p.z) < 75)
      if (!nearWaterfront && !nearTown) continue
      yield* slice()
      const [tx, tz] = tangentAt(tr, s, 8)
      const side = hash01(s * 0.31, 9.7) < 0.5 ? -1 : 1
      const rx = -tz * side
      const rz = tx * side
      const off = VERGE_MIN_M + 1.1 + rnd() * 1.4
      const x = p.x + rx * off
      const z = p.z + rz * off
      const len = 7 + rnd() * 6
      const dir = rnd() < 0.5 ? 1 : -1
      const wx = tx * dir
      const wz = tz * dir
      const pts: Array<[number, number]> = [[x, z], [x + (wx * len) / 2, z + (wz * len) / 2], [x + wx * len, z + wz * len]]
      const y0 = groundY(pts[0][0], pts[0][1])
      const y1 = groundY(pts[2][0], pts[2][1])
      if (!Number.isFinite(y0) || !Number.isFinite(y1) || Math.abs(y1 - y0) > 0.45) continue
      if (!pts.every(([px, pz]) => owns(px, pz) && clearOfRoad(px, pz, y0, 0.5, 1.4) && offHouse(px, pz, 0.6) && !inWater(px, pz))) continue
      const speed = 1.0 + rnd() * 0.45
      person(new THREE.Vector3(x, (y0 + y1) / 2 - 0.03, z), wx, wz, ALL_SEASONS, { walk: { x: wx, z: wz, len, speed } })
      stats.walkers++
      if (stats.walkers < caps.walkers && nearWaterfront && rnd() < 0.45) {
        const x2 = x + rx * 0.85
        const z2 = z + rz * 0.85
        const y2 = groundY(x2, z2)
        if (owns(x2, z2) && Number.isFinite(y2) && Math.abs(y2 - y0) < 0.25 && clearOfRoad(x2, z2, y2, 0.5, 1.8) && offHouse(x2, z2, 0.6) && !inWater(x2, z2)) {
          person(new THREE.Vector3(x2, y2 - 0.03, z2), wx, wz, ALL_SEASONS, { walk: { x: wx, z: wz, len, speed } })
          stats.walkers++
        }
      }
    }
  }

  // ---------- flags on the churches and on the town hall (the biggest building by a place's point) ----------
  stepLabel.now = 'life flags'
  {
    const flagAt = (rect: { cx: number; cz: number; w: number; d: number; ux: number; uz: number }) => {
      if (stats.flags >= caps.flags) return
      const away = awayFromRoad(rect.cx, rect.cz)
      if (!away) return
      // Out of the building toward the road until clear of its walls
      let x = rect.cx
      let z = rect.cz
      for (let k = 0; k < 80; k++) {
        const lu = (x - rect.cx) * rect.ux + (z - rect.cz) * rect.uz
        const lv = -(x - rect.cx) * rect.uz + (z - rect.cz) * rect.ux
        if (Math.abs(lu) > rect.w / 2 + 1.8 || Math.abs(lv) > rect.d / 2 + 1.8) break
        x -= away[0] * 0.5
        z -= away[1] * 0.5
      }
      const y = groundY(x, z)
      if (!owns(x, z) || !Number.isFinite(y) || !offHouse(x, z, 0.8) || inWater(x, z) || !clearOfRoad(x, z, y, 1, 2.2)) return
      const [lng, lat] = ctx.proj.toLngLat(x, z)
      const stripes = FLAGS[countryOf(lng, lat)]
      if (!stripes) return
      addFlag(cells, new THREE.Vector3(x, y, z), stripes)
      stats.flags++
    }
    for (const ch of reuse?.churches ?? []) {
      flagAt(ch.rect)
      if (ch.dials) LIFE_KIT.townClock(cells, ch.dials)
    }
    for (const pl of data.mvtOk ? data.mvt.places : []) {
      if (pl.cls === 'hamlet' || edge(pl.x, pl.z) > 500 || !owns(pl.x, pl.z)) continue
      const hall = townHallOf(houses, pl)
      if (hall) flagAt(hall.rect)
    }
  }

  // ---------- the rider's route: spectators on the last stretch of each climb, terraces by the village streets ----------
  const route = a.route
  if (route && route.track.n > 1) {
    stepLabel.now = 'life spectators'
    const t = route.track
    const reach = 1600
    for (const top of route.summits) {
      if (stats.spectators >= caps.spectators) break
      const tp = trackAt(t, top.s)
      if (tp.x < bounds.minX - reach || tp.x > bounds.maxX + reach || tp.z < bounds.minZ - reach || tp.z > bounds.maxZ + reach) continue
      yield* slice()
      for (const st of spectatorStations(top, top.s - 1500, top.s + 1, 0)) {
        if (stats.spectators >= caps.spectators) break
        const p = trackAt(t, st.s)
        if (p.x < bounds.minX - 12 || p.x >= bounds.maxX + 12 || p.z < bounds.minZ - 12 || p.z >= bounds.maxZ + 12) continue
        const [tx, tz] = tangentAt(t, st.s, 8)
        const side = st.side
        // A group straddling a cell join: each cell builds the people it owns
        for (let k = 0; k < st.n && stats.spectators < caps.spectators; k++) {
          const off = VERGE_MIN_M + 0.2 + rnd() * 1.8
          const along = (rnd() - 0.5) * 6
          const x = p.x - tz * off * side + tx * along
          const z = p.z + tx * off * side + tz * along
          if (!owns(x, z)) continue
          const y = groundY(x, z)
          const code = osmCode(x, z)
          if (!Number.isFinite(y) || code === GROUND_CODE.water || code === BUILDING_CODE || inWater(x, z) || !clearOfRoad(x, z, y, 0.5, 0.6) || !offHouse(x, z, 0.5) || !slopeOk(x, z, 0.6)) continue
          // Facing the road, a little turned toward the riders coming up
          const fx = tz * side - tx * 0.4
          const fz = -tx * side - tz * 0.4
          person(new THREE.Vector3(x, y - 0.03, z), fx, fz, spectatorMask(rnd()), { wave: rnd() < 0.6 ? 2.0 + rnd() * 0.7 : 0 })
          stats.spectators++
        }
      }
    }

    // Terraces: a few tables with parasols beside a village street (houses around it), never in winter
    stepLabel.now = 'life terraces'
    const near = houses.filter((h) => h.d < 40)
    if (near.length >= 4) {
      const inVillage = (x: number, z: number) => {
        let n = 0
        for (const h of near) if (Math.abs(h.rect.cx - x) < 60 && Math.abs(h.rect.cz - z) < 60 && ++n >= 4) return true
        return false
      }
      const samples = routeSamplesIn(t, bounds, 8).filter((s) => {
        const p = trackAt(t, s)
        return inVillage(p.x, p.z)
      })
      const want = Math.min(ld >= 1.5 ? 2 : 1, Math.floor(samples.length / 30) + 1)
      let done = 0
      for (let tries = 0; tries < 14 && done < want && stats.terraces < caps.terraces && samples.length; tries++) {
        const s = samples[Math.floor(rnd() * samples.length)]
        const side = rnd() < 0.5 ? -1 : 1
        const p = trackAt(t, s)
        const [tx, tz] = tangentAt(t, s, 8)
        const rx = -tz * side
        const rz = tx * side
        const off = 6.4 + rnd() * 1.6
        const spots = [-2.5, 0, 2.5].map((u) => [p.x + rx * off + tx * u, p.z + rz * off + tz * u])
        const ys = spots.map(([x, z]) => groundY(x, z))
        const ok = owns(spots[1][0], spots[1][1]) && spots.every(([x, z], i) => Number.isFinite(ys[i]) && offHouse(x, z, 1) && !inWater(x, z) && clearOfRoad(x, z, ys[i], 0.8, 2.4) && slopeOk(x, z, 0.12) && osmCode(x, z) !== GROUND_CODE.water)
        if (!ok) continue
        addTerrace(cells, spots.map(([x, z], i) => new THREE.Vector3(x, ys[i], z)), tx, tz, rnd)
        done++
        stats.terraces++
      }
    }
  }


  stepLabel.now = 'life build'
  const meshes = yield* cells.meshesSteps(a.material)
  for (const mesh of meshes) mesh.matrixAutoUpdate = false
  stats.tris = Math.round(cells.tris)
  stats.calls = meshes.length
  stats.total = stats.vergePlants + stats.animals + stats.birds + stats.smokes + stats.perched + stats.walkers + stats.spectators + stats.flags + stats.terraces + stats.laundry
  stats.ms = performance.now() - t00
  return { meshes, info: stats, meadow }
}
