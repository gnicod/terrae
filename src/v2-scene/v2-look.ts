// World v2 look (J13d phase 2): v1's light model on v2's scene.
//
// v2 drew with three's plain linear fog from 9 to 120 km, no haze, no shadows, no cloud shade and no grade: next to v1 its frames
// read flat and grey (the founder: "v1 is still way better than v2 visually, light"). This puts v1's pieces on it, unchanged:
//   - the height-aware distance fog and valley haze (gouache.ts patchFogChunks) at the tier's fog distances (DETAIL_LEVELS)
//   - the haze uniform and the cloud shade (cloud-shadow.ts) on every lit material of the cells and the far rings, adopted when a
//     cell goes live (before its first frame, so no shader compiles twice)
//   - the sun's shadow map at the tier's size and reach, the tier's casters (Low: the rider only, as in v1), the rider always
//   - v1's post pass (post.ts: haze layers, bloom, rays at a low sun, ACES, the warm/cool split-tone grade) at the tier's quality,
//     stepped down by v1's QualityGovernor when the frame time stays over budget
// The draw budgets read the scene pass only (the shadow pass and the post passes are counted apart: shadowCalls, postCalls), so the
// ledger and the J13b bars see what they saw before.
import { withFarShade } from './weather-v2'
import * as THREE from 'three'
import { FX, patchFogChunks } from '../shared-scene/gouache'
import { withCloudShadow } from '../shared-scene/cloud-shadow'
import type { DetailLevel } from '../shared/detail'
import { gradeLit, patchAirFog } from './gouache-air'
import { dietOff } from '../v2/diet'

/** The kinds of mesh that cast a sun shadow on tiers with casters 'all' (the rest of a cell only receives) */
export const CASTER_KINDS_BEFORE: ReadonlySet<string> = new Set(['buildings', 'trees', 'road furniture', 'extras', 'traffic', 'rails', 'turbine blades'])
/**
 * S2: only the houses and the full-geometry trees (and the rider, always) cast. Kit, lines, smudges, life, extras, traffic, rails,
 * blades, road furniture and every far set only receive: a bench or a fence post that loses its shadow is not read at the rider's
 * speed, a tree or a house that loses one is. ?w3ddiet=off gives the old set back (CASTER_KINDS_BEFORE)
 */
export const CASTER_KINDS: ReadonlySet<string> = new Set(['buildings', 'trees'])

const adopted = new WeakSet<THREE.Material>()

const isLit = (m: THREE.Material) => (m as THREE.MeshLambertMaterial).isMeshLambertMaterial === true
  || (m as THREE.MeshStandardMaterial).isMeshStandardMaterial === true
  || (m as THREE.MeshPhongMaterial).isMeshPhongMaterial === true
  || (m as THREE.MeshToonMaterial).isMeshToonMaterial === true

/** Bind the haze uniform (the patched fog chunk reads it) on a material, keeping what its onBeforeCompile already does */
function withHaze<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.hFog = FX.hFog
  }
  m.customProgramCacheKey = () => prevKey + '|hz'
  return m
}

/**
 * One material into the v1 look: the haze on everything fogged, the cloud shade on lit ground materials (`cloud`: the cells and
 * the far rings, as v1 puts it on its terrain, roads, houses and trees). Once per material (cells share their builder's
 * materials); a material that already drew is recompiled once
 */
export function adoptMaterial(m: THREE.Material, compiled = false, cloud = true): boolean {
  if (adopted.has(m)) return false
  adopted.add(m)
  // Own shaders (the water, the ghosts, the route's glow) bind the haze themselves or draw no fog
  if ((m as THREE.ShaderMaterial).isShaderMaterial) return false
  if ((m as THREE.MeshBasicMaterial).fog === false) return false
  withHaze(m)
  if (cloud && isLit(m)) {
    withCloudShadow(m)
    // S6: the far rings' shade fades into a soft wash with the far haze
    if (m.userData.farWeather === true) withFarShade(m)
  }
  // S1: the part's shadow colour and key tint on every lit Lambert of the cells and the far rings the wrap ramp did not already grade
  if (cloud && (m as THREE.MeshLambertMaterial).isMeshLambertMaterial) gradeLit(m as THREE.MeshLambertMaterial, m.userData.gradeRim === true)
  if (compiled) m.needsUpdate = true
  return true
}

/** The kind label of a mesh: its own userData.kind or the nearest ancestor's */
function kindOf(o: THREE.Object3D): string {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) {
    const k = p.userData?.kind
    if (typeof k === 'string' && k) return k
  }
  return ''
}

export interface LookShadows {
  /** Shadows drawn at all (the post quality is not 'off', as in v1) */
  on: boolean
  casters: DetailLevel['shadowCasters']
}

/**
 * Whether a mesh casts the sun's shadow at the tier's casters. 'all': the kinds of CASTER_KINDS, the full-geometry trees only (the
 * far mesh of a tree is its decimated copy, drawn where the shadow box does not reach: the cross-fade between them is one tree,
 * and the shadow pass would draw every tree of the cell twice); the rider's own parts on every tier
 */
export function castsShadow(kind: string, ud: Record<string, unknown>, sh: LookShadows, rider: boolean): boolean {
  if (!sh.on) return false
  if (rider) return true
  if (sh.casters !== 'all' || !(dietOff() ? CASTER_KINDS_BEFORE : CASTER_KINDS).has(kind)) return false
  return !(kind === 'trees' && ud.lod === 'far')
}

export interface AdoptOptions {
  /** The cloud shade on its lit materials (ground layers: cells, far rings) */
  cloud: boolean
  /** Its meshes take part in the sun's shadow (false: the far rings, beyond any shadow reach) */
  shadows: boolean
  /** Its materials may have drawn already (recompile once) */
  compiled: boolean
}

/**
 * Adopt a subtree (a cell going live, the far rings, the rider): its materials into the look, its meshes receiving the sun's
 * shadow and the tier's casters casting. `riderPart` marks the rider's meshes (they cast on every tier, never on themselves).
 * Returns the materials adopted
 */
export function adoptTree(root: THREE.Object3D, sh: LookShadows, riderPart: (o: THREE.Object3D) => boolean, o: AdoptOptions): number {
  let n = 0
  root.traverse((ob) => {
    const mesh = ob as THREE.Mesh
    if (!mesh.isMesh && !(ob as THREE.Points).isPoints && !(ob as THREE.Line).isLine) return
    const ms = mesh.material
    for (const m of Array.isArray(ms) ? ms : ms ? [ms] : []) if (adoptMaterial(m, o.compiled, o.cloud)) n++
    if (!mesh.isMesh || !o.shadows || ob.userData.noShadow === true) return
    const rider = riderPart(ob)
    mesh.receiveShadow = sh.on
    mesh.castShadow = castsShadow(kindOf(ob), ob.userData, sh, rider)
  })
  return n
}

/** The patched fog chunks (v1's height fog and valley haze); before any material compiles */
export function installLookFog(): void {
  patchFogChunks()
  // PF3: the fog's mix in four painted steps (?w3dair=off keeps the continuous fog)
  patchAirFog()
}

/** Shadow-map texel at a tier (metres): the box is 2 x reach wide */
export const shadowTexel = (d: Pick<DetailLevel, 'shadowMap' | 'shadowReachM'>): number => (2 * d.shadowReachM) / d.shadowMap

/** The depth the sun's box spans (near 1 .. far 900) */
const SHADOW_RANGE_M = 899

/**
 * The sun's shadow camera at a tier: v1's box of +-reach about the rider (L2: the rider moves it in whole texels, sky-rig). The
 * depth bias is set in metres (0.3 m of the 899 m the box spans: v1's -0.0008 was 0.72 m, which let kerbs, walls and the feet of
 * trunks float clear of their shadows) and the normal bias is 1.2 texels (acne on the flat-shaded facets at a low sun, without
 * lifting a 0.3 m trunk off its shadow)
 */
export function shadowBox(sun: THREE.DirectionalLight, d: Pick<DetailLevel, 'shadowMap' | 'shadowReachM'>, enhanced = false): void {
  sun.shadow.mapSize.set(d.shadowMap, d.shadowMap)
  const r = d.shadowReachM
  Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: 1, far: 900 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.radius = enhanced ? 2.3 : 1
  sun.shadow.bias = (enhanced ? -.15 : -.3) / SHADOW_RANGE_M
  sun.shadow.normalBias = 1.2 * shadowTexel(d)
  // A new map size needs a new map
  if (sun.shadow.map && sun.shadow.map.width !== d.shadowMap) {
    sun.shadow.map.dispose()
    sun.shadow.map = null
  }
}

/**
 * Dev hook (data-casters): which meshes cast the sun's shadow now, by kind, and how many tree instances within `reach` metres of the
 * rider stand in a casting mesh. Read by the render tool to count the shadows of a frame
 */
export function casterStats(root: THREE.Object3D, x: number, z: number, reach: number): string {
  const by: Record<string, number> = {}
  let near = 0
  const v = new THREE.Vector3()
  root.traverse((ob) => {
    const m = ob as THREE.Mesh
    if (!m.isMesh || !m.castShadow || !m.visible) return
    const k = kindOf(ob) || 'other'
    by[k] = (by[k] ?? 0) + 1
    const im = ob as THREE.InstancedMesh
    if (k === 'trees' && im.isInstancedMesh && ob.userData.lod === 'near') {
      const a = im.instanceMatrix.array as Float32Array
      for (let i = 0; i < im.count; i++) {
        v.set(a[i * 16 + 12], 0, a[i * 16 + 14])
        if (Math.hypot(v.x - x, v.z - z) <= reach) near++
      }
    }
  })
  return Object.entries(by).map(([k, n]) => `${k}:${n}`).join(' ') + ` near-trees:${near}`
}
