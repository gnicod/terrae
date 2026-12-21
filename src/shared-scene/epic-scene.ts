// The Epic tier's extra ground (lib/world3d/detail.ts, founder 2026-10-08): grass tufts near the
// road (instanced blades, swayed by GRASS_UNIFORMS: the wind hook Lucía drives), rock outcrops on
// steep and rocky ground, and strata on cliff faces in the terrain shader. Nothing here runs below Epic.
import * as THREE from 'three'
import type { RockClass } from '../shared/rock'
import { rideModel } from './ride-model'
import { GROUND_CODE } from '../shared/mvt-classes'
import type { BuildCtx } from './scene-extras'
import { seeded } from './gouache'

/** The grass sway: time in seconds and the wind (x, z, strength 0..1); world-scene or the weather drives them */
export const GRASS_UNIFORMS = { grassTime: { value: 0 }, grassWind: { value: new THREE.Vector3(0.7, 0.3, 0.5) } }

/** Grass: this far either side of our road, one tuft per this many m² (times grassDensity), cells along the road */
const GRASS_REACH_M = 30
const GRASS_M2 = 4
const GRASS_CELL_M = 200
const GRASS_FAR_M = 260

/** One tuft: three crossed blades, each a tapered quad (6 triangles), 0.75 m tall before the instance scale */
export function tuftGeometry(): THREE.BufferGeometry {
  const P: number[] = []
  const N: number[] = []
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI + 0.3
    const cx = Math.cos(a) * 0.09
    const cz = Math.sin(a) * 0.09
    const tx = Math.cos(a) * 0.02
    const tz = Math.sin(a) * 0.02
    const lean = 0.06 * (k - 1)
    const v = [[-cx, 0, -cz], [cx, 0, cz], [tx + lean, 0.75, tz], [-cx, 0, -cz], [tx + lean, 0.75, tz], [-tx + lean, 0.75, -tz]]
    for (const p of v) {
      P.push(p[0], p[1], p[2])
      N.push(0, 1, 0)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  // Grass is lit from above (as the meadow it stands in), not by its blades' facing
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3))
  return g
}

/** The grass material: double-sided, the blades' tips swayed by the wind (more at the tip) */
export function grassMaterial(ctx: Pick<BuildCtx, 'toon'>): THREE.MeshLambertMaterial {
  const m = ctx.toon({ side: THREE.DoubleSide })
  m.flatShading = false
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, GRASS_UNIFORMS)
    sh.vertexShader = 'uniform float grassTime;\nuniform vec3 grassWind;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
#ifdef USE_INSTANCING
{ vec2 gp = instanceMatrix[3].xz; float tip = position.y * 1.33; float ph = grassTime * 2.1 + gp.x * 0.37 + gp.y * 0.29;
  float sway = (sin(ph) * 0.6 + sin(ph * 2.3 + 1.7) * 0.4) * grassWind.z * tip * tip;
  transformed.xz += grassWind.xy * sway * 0.12; }
#endif`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|grass`
  return m
}

/** Grass tufts in cells along our road (grass, meadow and farm ground only, clear of roads and houses) */
export function buildGrass(ctx: BuildCtx): { tufts: number } {
  const { track, field, groundY, data, range } = ctx
  const rnd = seeded(ctx.seed + 9173)
  const geo = ctx.own(tuftGeometry())
  const mat = ctx.own(grassMaterial(ctx))
  const per = GRASS_M2 / Math.max(0.1, ctx.geo.grassDensity)
  const m4 = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const up = new THREE.Vector3(0, 1, 0)
  const pos = new THREE.Vector3()
  const scl = new THREE.Vector3()
  let tufts = 0
  const step = track.s[1] - track.s[0]
  const meshes: Array<{ mesh: THREE.InstancedMesh; spots: Array<[number, number]> }> = []
  for (let c0 = range.s0; c0 < range.s1; c0 += GRASS_CELL_M) {
    const c1 = Math.min(range.s1, c0 + GRASS_CELL_M)
    const want = Math.round(((c1 - c0) * 2 * GRASS_REACH_M) / per)
    const mats: THREE.Matrix4[] = []
    const spots: Array<[number, number]> = []
    for (let k = 0; k < want; k++) {
      const sAt = c0 + rnd() * (c1 - c0)
      const i = Math.min(track.n - 2, Math.max(0, Math.floor(sAt / step)))
      const dx = track.x[i + 1] - track.x[i]
      const dz = track.z[i + 1] - track.z[i]
      const L = Math.hypot(dx, dz) || 1
      const off = (rnd() < 0.5 ? -1 : 1) * (4.2 + rnd() * GRASS_REACH_M)
      const x = track.x[i] - (dz / L) * off
      const z = track.z[i] + (dx / L) * off
      if (!ctx.owns(x, z) || field.at(x, z) < 4) continue
      const g = data.groundAt(x, z)
      if (g !== GROUND_CODE.grass && g !== GROUND_CODE.farmland && g !== GROUND_CODE.none) continue
      // Untagged ground in town or by the sea is pavement or beach, not a meadow
      if ((g === GROUND_CODE.none && ctx.noMeadow?.(x, z)) || ctx.paved?.(x, z)) continue
      if (ctx.nearRoad(x, z) || ctx.blocked?.(x, z, 0.5, 1)) continue
      if (ctx.footprints.some((f) => Math.abs(f.x - x) < f.r && Math.abs(f.z - z) < f.r)) continue
      const s = 0.7 + rnd() * 0.9
      pos.set(x, groundY(x, z) - 0.03, z)
      q.setFromAxisAngle(up, rnd() * Math.PI * 2)
      scl.set(s, s * (0.8 + rnd() * 0.5), s)
      mats.push(m4.compose(pos, q, scl).clone())
      spots.push([x, z])
    }
    if (!mats.length) continue
    const mesh = new THREE.InstancedMesh(geo, mat, mats.length)
    mats.forEach((mm, j) => mesh.setMatrixAt(j, mm))
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    mesh.userData.kind = 'grass'
    ctx.scene.add(mesh)
    const c = mesh.boundingSphere!.center
    ctx.chunks.push({ obj: mesh, cx: c.x, cz: c.z, far: GRASS_FAR_M * ctx.geo.drawDistance / 2.4 + GRASS_REACH_M })
    meshes.push({ mesh, spots })
    tufts += mats.length
  }
  // Colours by the season's tufts and grass at each spot (again on every season change)
  const col = new THREE.Color()
  ctx.onRepaint(() => {
    for (const { mesh, spots } of meshes) {
      spots.forEach(([x, z], j) => {
        const look = ctx.lookAt(x, z)
        const pal = look.tufts.length ? look.tufts : [look.grass.low]
        col.set(pal[(j * 7) % pal.length]).lerp(new THREE.Color(look.grass.high), ((j * 13) % 10) / 20)
        mesh.setColorAt(j, col)
      })
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
  })
  return { tufts }
}

/** One outcrop: a jittered, flattened icosahedron (80 triangles) */
export function rockGeometry(seed: number, bedrock?: RockClass | null): THREE.BufferGeometry {
  if (bedrock?.endsWith('-volcanic') || bedrock === 'pyroclastic') return rideModel('basalt')
  if (bedrock === 'carbonate' || bedrock === 'metamorphic' || bedrock === 'ice') return rideModel('scree')
  const g = new THREE.IcosahedronGeometry(1, 1)
  const r = seeded(seed)
  const p = g.attributes.position as THREE.BufferAttribute
  // Same jitter for shared corners: by the corner's position
  const key = (x: number, y: number, z: number) => `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`
  const jit = new Map<string, number>()
  for (let i = 0; i < p.count; i++) {
    const k = key(p.getX(i), p.getY(i), p.getZ(i))
    if (!jit.has(k)) jit.set(k, 0.75 + r() * 0.5)
    const j = jit.get(k)!
    p.setXYZ(i, p.getX(i) * j * 1.2, p.getY(i) * j * 0.65, p.getZ(i) * j)
  }
  g.computeVertexNormals()
  return g
}

/** Rock outcrops on steep (slope over ~45°), rocky triangles, or warm Mediterranean coastal boulders near the sea */
export function buildRocks(
  ctx: BuildCtx,
  terrain: { positions: Float32Array | number[]; indices: Uint32Array | number[] },
  seaShore: { dist(x: number, z: number, maxD: number): number } | null = null,
  seaLevel = 0,
): { rocks: number } {
  const { field, data } = ctx
  if (!ctx.geo.rocks && !seaShore) return { rocks: 0 }
  const rnd = seeded(ctx.seed + 4421)
  const P = terrain.positions
  const I = terrain.indices
  const CAP = ctx.geo.rocks ? Math.round(1400 * ctx.share * 3) : 140
  const mats: THREE.Matrix4[] = []
  const tones: number[] = []
  const coastalFlags: boolean[] = []
  const a = new THREE.Vector3()
  const b = new THREE.Vector3()
  const c = new THREE.Vector3()
  const n = new THREE.Vector3()
  const q = new THREE.Quaternion()
  const e = new THREE.Euler()
  for (let t = 0; t < I.length && mats.length < CAP; t += 3) {
    a.set(P[3 * I[t]], P[3 * I[t] + 1], P[3 * I[t] + 2])
    b.set(P[3 * I[t + 1]], P[3 * I[t + 1] + 1], P[3 * I[t + 1] + 2])
    c.set(P[3 * I[t + 2]], P[3 * I[t + 2] + 1], P[3 * I[t + 2] + 2])
    const cx = (a.x + b.x + c.x) / 3
    const cz = (a.z + b.z + c.z) / 3
    const d = field.at(cx, cz)
    if (d < 12 || d > 750 || !ctx.owns(cx, cz)) continue
    const cyAvg = (a.y + b.y + c.y) / 3
    const shoreD = seaShore ? seaShore.dist(cx, cz, 22) : Infinity
    const ground = data.groundAt(cx, cz)
    const coastal = seaShore !== null && shoreD < 18 && cyAvg >= seaLevel - 0.5 && cyAvg <= seaLevel + 7.5 && ground !== GROUND_CODE.water
    if (!ctx.geo.rocks && !coastal) continue
    n.subVectors(b, a).cross(c.clone().sub(a)).normalize()
    // Steepness over 12 m as well (the fine terrain's 4 m relief makes every bank look steep)
    const g = ctx.groundY
    const ny12 = 1 / Math.hypot((g(cx + 6, cz) - g(cx - 6, cz)) / 12, 1, (g(cx, cz + 6) - g(cx, cz - 6)) / 12)
    const ny = Math.max(Math.abs(n.y), ny12)
    const rocky = ground === GROUND_CODE.rock
    const p = rocky ? 0.35 : coastal ? 0.42 : ny < 0.7 ? 0.55 * (1 - ny / 0.7) : 0
    if (p <= 0 || rnd() > p || ctx.nearRoad(cx, cz)) continue
    // Small near the road, the big ones farther out (no 6 m boulder leaning over the verge)
    const s = coastal ? (1.1 + rnd() * 2.4) : Math.min((rocky ? 1.2 : 1.8) + rnd() * (rocky ? 2.5 : 5), 1.2 + d * 0.08)
    // Keep rocks clear of carriageways, bridges, piers, and buildings
    if (ctx.blocked?.(cx, cz, s * 1.7, s * 1.6)) continue
    if (ctx.footprints.some((f) => Math.abs(f.x - cx) < f.r + s && Math.abs(f.z - cz) < f.r + s)) continue
    const cy = cyAvg - s * 0.25
    e.set((rnd() - 0.5) * 0.5, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.5)
    q.setFromEuler(e)
    mats.push(new THREE.Matrix4().compose(new THREE.Vector3(cx, cy, cz), q, new THREE.Vector3(s, s * (0.7 + rnd() * 0.6), s * (0.8 + rnd() * 0.5))))
    tones.push(rnd())
    coastalFlags.push(coastal)
  }
  if (!mats.length) return { rocks: 0 }
  const site = mats[0].elements
  const geo = ctx.own(rockGeometry(ctx.seed, ctx.bedrockAt?.(site[12], site[14])))
  const mat = ctx.own(ctx.toon({}))
  const mesh = new THREE.InstancedMesh(geo, mat, mats.length)
  const col = new THREE.Color()
  mats.forEach((m, j) => {
    mesh.setMatrixAt(j, m)
    if (coastalFlags[j]) {
      col.set('#baa990').lerp(new THREE.Color(tones[j] < 0.5 ? '#a2927b' : '#cfc2aa'), Math.abs(tones[j] - 0.5) * 2)
    } else {
      col.set('#8d8a83').lerp(new THREE.Color(tones[j] < 0.5 ? '#6f6b63' : '#a59f92'), Math.abs(tones[j] - 0.5) * 2)
    }
    mesh.setColorAt(j, col)
  })
  mesh.instanceMatrix.needsUpdate = true
  mesh.computeBoundingSphere()
  mesh.userData.kind = 'rocks'
  mesh.userData.caster = true
  ctx.scene.add(mesh)
  const cc = mesh.boundingSphere!.center
  ctx.chunks.push({ obj: mesh, cx: cc.x, cz: cc.z, far: 2600 * ctx.geo.drawDistance })
  return { rocks: mats.length }
}

/**
 * Strata on cliff faces (terrain shader): steep faces take horizontal bands of lighter and darker
 * rock, gently wavy, so a cliff reads as layered stone. Needs paintedGround's world position (vPaintW)
 */
export function strataGround<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    if (!sh.fragmentShader.includes('vPaintW')) return
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
{ vec3 sn = normalize(cross(dFdx(vPaintW), dFdy(vPaintW)));
  float steep = 1.0 - smoothstep(0.5, 0.78, abs(sn.y));
  float band = fract(vPaintW.y / 6.5 + 0.18 * sin(vPaintW.x * 0.011 + vPaintW.z * 0.013));
  float fine = fract(vPaintW.y / 1.7 + 0.1 * sin(vPaintW.z * 0.03));
  float tone = mix(0.84, 1.1, smoothstep(0.18, 0.24, band) * (1.0 - smoothstep(0.66, 0.72, band))) * mix(0.95, 1.03, step(0.5, fine));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * tone * vec3(1.0, 0.97, 0.93), steep); }`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|strata`
  return m
}
