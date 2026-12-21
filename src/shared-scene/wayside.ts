import * as THREE from 'three'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { withCloudShadow } from './cloud-shadow'
import { makeToon } from './gouache'
import { expandRideModel } from './ride-model'
import kit from './ride-wayside.json'
import type { Season } from '../shared/season'
import type { MeadowSite } from './meadow'

export type WaysideModel = keyof typeof kit
const regionalLimits = {
  'milk-shelter': 1, 'stone-stile': 1, 'vine-rack': 2, fishery: 1, 'trail-cairn': 1,
  'stock-tank': 1, protea: 2, 'log-stack': 1, 'rice-dryer': 1,
}
const limit = { ...regionalLimits, copse: 7, barley: 8, tractor: 1, 'rest-stop': 1, 'garden-gate': 2,
  calvaire: 1, lavadero: 1, trattoria: 1, linge: 1, fontaine: 1, cafe: 1, boulangerie: 1, voiture: 1, hare: 1, visitor: 1 }

// Use these as street furniture only at checked residential sites. Keep
// the market stall sparse and vary the palette between regions.
export function streetScene(seed: number, region: string): WaysideModel {
  const k = (seed >>> 10) % 12
  const france = ['franche-comte', 'provence', 'jura', 'brittany', 'normandy', 'pyrenees'].includes(region)
  const south = ['spain-med', 'castile', 'lombardy', 'basque', 'catalunya', 'dolomites', 'tuscany'].includes(region)
  if (k === 8 && france) return 'calvaire'
  if (k === 9 && (south || france)) return 'linge'
  if (k === 7 && ['spain-med', 'castile', 'basque', 'catalunya', 'asturias'].includes(region)) return 'lavadero'
  if (k === 7 && ['lombardy', 'dolomites', 'tuscany'].includes(region)) return 'trattoria'
  if (k === 0 && france) return 'boulangerie'
  if (k === 1 || k === 2 && south) return 'cafe'
  if ((k === 3 || k === 4) && (france || south || region === 'alps')) return 'fontaine'
  if (k === 5 || k === 6) return 'voiture'
  return 'garden-gate'
}
// These vignettes are place-specific details, never POIs or navigation targets.
export function ruralScene(region: string, cover: 'farm' | 'wood' | 'grass' | 'rock' | 'scrub', alt: number): WaysideModel | null {
  if (cover === 'wood') return ['jura-pastures', 'carpathian-forest', 'honshu-cedar', 'pacific-rainforest', 'nordic-fjord'].includes(region)
    ? 'log-stack' : null
  if (region === 'cape-fynbos' && (cover === 'grass' || cover === 'scrub')) return 'protea'
  if (region === 'red-centre' && (cover === 'farm' || cover === 'grass' || cover === 'scrub')) return 'stock-tank'
  if (cover === 'rock' || cover === 'scrub') {
    if (region === 'andean-puna' || (alt > 1150 && ['pyrenees', 'alpine-chalet', 'alpine-valley'].includes(region))) return 'trail-cairn'
    return null
  }
  if (cover === 'farm') {
    if (region === 'rioja-vines') return 'vine-rack'
    if (region === 'honshu-cedar' || region === 'sunda-terraces') return 'rice-dryer'
    if (region === 'jura-pastures') return 'milk-shelter'
  }
  if (['british-isles', 'dinaric-karst', 'apulian-olive'].includes(region)) return 'stone-stile'
  return null
}

const kinds = Object.keys(limit) as WaysideModel[]

// One shared program, with the same geometry attributes at every distance.
// Keep inactive batches in the opening warm-up. Never upload an empty batch.
export function createWayside(parent: THREE.Object3D) {
  const mat = withCloudShadow(makeToon()({ vertexColors: true, side: THREE.DoubleSide }))
  const prev = mat.onBeforeCompile
  const key = mat.customProgramCacheKey()
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r)
    sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      float retreat = smoothstep(77.,107.,distance(cameraPosition,instanceMatrix[3].xyz));
      transformed.y -= 2.6 * retreat;`)
  }
  mat.customProgramCacheKey = () => key + '-wayside'
  const batches = kinds.map(kind => {
    const mesh = new THREE.InstancedMesh(expandRideModel(kind, kit[kind]), mat, limit[kind])
    mesh.name = kind
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.count = 0
    parent.add(mesh)
    return { kind, mesh }
  })
  const matrix = new THREE.Matrix4()
  let cafe: MeadowSite | undefined
  let tractor: MeadowSite | undefined, hare: MeadowSite | undefined
  return {
    refill(sites: MeadowSite[]) {
      cafe = tractor = hare = undefined
      // Avoid drawing duplicate furnishings where two roads share a stop.
      const accepted: MeadowSite[] = []
      let remaining = 5900
      for (const { kind, mesh } of batches) {
        mesh.count = 0
        if (kind === 'visitor' && cafe && remaining >= kit.visitor.f.length / 4) {
          const stop = cafe
          const yaw = stop.yaw ?? 0
          // The entire approach is checked on the ground during placement.
          // Also reject competing furnishings along the strip at refill.
          if (!accepted.some(q => q !== stop &&
            Math.hypot(q.x - stop.x - Math.cos(yaw) * 4.4, q.z - stop.z + Math.sin(yaw) * 4.4) < 5)) mesh.count = 1
          continue
        }
        for (const p of sites) {
          if (p.model !== kind) continue
          const cost = kit[kind].f.length / 4
          if (cost > remaining) break
          if (kind !== 'barley') {
            if (accepted.some(q => (q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 15)) continue
            accepted.push(p)
          }
          remaining -= cost
          if ((kind === 'cafe' || kind === 'trattoria') && p.travel === 6) cafe = p
          if (kind === 'tractor') tractor = p
          if (kind === 'hare') hare = p
          matrix.makeRotationY(p.yaw ?? 0).setPosition(p.x, p.y, p.z)
          mesh.setMatrixAt(mesh.count++, matrix)
          if (mesh.count === limit[kind]) break
        }
        if (mesh.count) mesh.instanceMatrix.needsUpdate = true
      }
    },
    show(season: Season, fair: boolean, enabled: boolean, time = 0) {
      for (const { kind, mesh } of batches) {
        mesh.visible = enabled && mesh.count > 0 && (
          (Object.hasOwn(regionalLimits, kind) && kind !== 'vine-rack' && kind !== 'rice-dryer') || kind === 'garden-gate' || kind === 'copse' ||
          kind === 'calvaire' || kind === 'lavadero' || kind === 'voiture' || kind === 'fontaine' ||
          (season !== 'winter' && (!['rest-stop', 'boulangerie', 'cafe', 'trattoria', 'linge', 'visitor'].includes(kind) || fair)))
        if (kind === 'visitor' && mesh.visible && cafe) {
          const yaw = cafe.yaw ?? 0
          const phase = ((time + cafe.x) % 29 + 29) % 29
          const ease = (start: number, span: number) => THREE.MathUtils.smoothstep(phase, start, start + span)
          const d = 6 - 3.2 * (ease(0, 3) - ease(18, 3))
          const turn = Math.PI * (1 - ease(16, 2) + ease(25, 2))
          matrix.makeRotationY(yaw + turn).setPosition(cafe.x + Math.cos(yaw) * d, cafe.y, cafe.z - Math.sin(yaw) * d)
          mesh.setMatrixAt(0, matrix)
          mesh.instanceMatrix.needsUpdate = true
        }
        if (kind === 'hare' && mesh.visible && hare?.travel) {
          const yaw = hare.yaw ?? 0
          const t = time * .64 + hare.z
          const d = Math.sin(t) * hare.travel
          const hop = Math.abs(Math.sin(3.55 * d)) * .19 * Math.abs(Math.cos(t))
          const turn = Math.atan2(.12 * Math.sin(t), Math.cos(t))
          matrix.makeRotationY(yaw + turn).setPosition(hare.x + Math.cos(yaw) * d, hare.y + hop, hare.z - Math.sin(yaw) * d)
          mesh.setMatrixAt(0, matrix)
          mesh.instanceMatrix.needsUpdate = true
        }
        if (kind === 'tractor' && mesh.visible && tractor?.travel) {
          const yaw = tractor.yaw ?? 0
          const d = Math.sin(time * .31 + tractor.x * .12) * tractor.travel
          matrix.makeRotationY(yaw).setPosition(tractor.x + Math.cos(yaw) * d, tractor.y, tractor.z - Math.sin(yaw) * d)
          mesh.setMatrixAt(0, matrix)
          mesh.instanceMatrix.needsUpdate = true
        }
      }
    },
    dispose() {
      for (const { mesh } of batches) {
        mesh.removeFromParent()
        mesh.geometry.dispose()
        mesh.dispose()
      }
      mat.dispose()
    },
  }
}

// A crop row is accepted plant by plant. A roadside ditch, courtyard,
// crossing or field edge cuts the rows short without moving other sites.
export function barleyRows(sites: MeadowSite[], x: number, z: number, yaw: number,
  height: (x: number, z: number) => number | null) {
  const dx = Math.cos(yaw), dz = -Math.sin(yaw)
  for (let row = 0; row < 2; row++) {
    for (let j = -2; j <= 2; j++) {
      const px = x + dx * j * 2.04 - dz * row * 2.68
      const pz = z + dz * j * 2.04 + dx * row * 2.68
      const y = height(px, pz)
      if (y !== null) sites.push({ x: px, y, z: pz, yaw, model: 'barley', petals: '' })
    }
  }
}

function countryDetail(region: string, alt: number, k: number): WaysideModel | null {
  switch (region) {
    case 'jura': return (k >>> 16) % 2 ? 'milk-shelter' : 'log-stack'
    case 'dales': return 'stone-stile'
    case 'catalunya': case 'atlantic': return alt < 36 ? 'fishery' : region === 'catalunya' ? 'vine-rack' : 'stone-stile'
    case 'provence': case 'tuscany': return 'vine-rack'
    case 'outback': return 'stock-tank'
    case 'japan': case 'bali': return alt < 850 ? 'rice-dryer' : 'log-stack'
    case 'norway': return alt < 30 ? 'fishery' : alt < 800 ? 'log-stack' : 'trail-cairn'
    case 'peru': case 'canaries': return 'trail-cairn'
    case 'alps': case 'pyrenees': case 'dolomites': case 'rockies': return alt > 1420 ? 'trail-cairn' : 'log-stack'
    default: return null
  }
}

/** Fixed sampling in road metres, independent of tile bounds and traversal
 * direction. Both the crop beds and the wheel contacts sample the ground. */
export function countrySites(sites: MeadowSite[], track: Track, start: number, end: number,
  owns: (x: number, z: number) => boolean, village: (x: number, z: number) => boolean,
  height: (x: number, z: number, s: number, offset: number) => number | null,
  arable: boolean, region = '') {
  for (let s = Math.ceil(start / 40) * 40; s < end; s += 40) {
    if (s < 16 || s > track.total - 16) continue
    const p = trackAt(track, s)
    if (!owns(p.x, p.z)) continue
    const alt = p.y + track.baseAlt
    const high = alt > 1960
    const dry = region === 'outback' || region === 'canaries'
    if (alt > 4850 || (high && !['alps', 'dolomites', 'pyrenees', 'peru', 'canaries', 'rockies'].includes(region))) continue
    const [tx, tz] = tangentAt(track, s)
    const k = Math.imul(Math.round(s / 40) + 531, 0x45d9f3b) >>> 0
    const side = k & 1 ? 1 : -1
    const yaw = Math.atan2(-tz, tx) + (side > 0 ? Math.PI : 0)
    const town = village(p.x, p.z)
    const signature = !town && ((k >>> 9) % 5 === 1 || ((high || dry) && (k >>> 11) % 8 === 1))
      ? countryDetail(region, alt, k) : null
    if ((high || dry) && !signature) continue
    const field = !signature && !town && arable && p.y + track.baseAlt < 1150 && (k >>> 10) % 8 === 1 && s % 200 === 120
    const d = side * (field ? 14.5 : 6.85 + (k >>> 13) % 4 * .54)
    const x = p.x - tz * d, z = p.z + tx * d
    const ground = (u: number, v: number) => height(u, v, s + (u - x) * tx + (v - z) * tz, d - (u - x) * tz + (v - z) * tx)
    const y = ground(x, z)
    if (y === null || Math.abs(y - p.y) > 2.5) continue
    const model = signature ?? (town ? streetScene(k, region) : field ? 'tractor' : s > 220 && (k >>> 5) % 7 === 0 ? 'rest-stop' : 'copse')
    const travel = field || model === 'cafe' || model === 'trattoria' || (model === 'copse' && (k >>> 8) % 7 === 0) ? fieldRun(x, z, y, yaw, ground) : 0
    sites.push({ x, y, z, petals: '', yaw, model: model === 'copse' && travel > 0 ? 'hare' : model, travel })
    if (field) barleyRows(sites, x + tz * side * 4.1, z - tx * side * 4.1, yaw, ground)
  }
}

/** Check the whole working strip. Keep the tractor parked on uneven land. */
export function fieldRun(x: number, z: number, y: number, yaw: number,
  height: (x: number, z: number) => number | null): number {
  const dx = Math.cos(yaw), dz = -Math.sin(yaw)
  for (let d = 1; d <= 6; d++) {
    for (const sign of [-1, 1]) {
      const h = height(x + dx * d * sign, z + dz * d * sign)
      if (h === null || Math.abs(h - y) > .09) return d > 3 ? d - 1 : 0
    }
  }
  return 6
}
