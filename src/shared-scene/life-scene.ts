import { churchSightlines, type Dial } from '../shared/churches'
import { onTenerife } from '../shared/atmosphere'
// The living world: ambient cyclists on our road and cars on the side roads (moved on the CPU,
// a handful of instances, 4 draw calls), and everything that lives in place (herds grazing,
// circling flocks and birds on the ridges, chimney smoke, flags, walkers, café terraces,
// spectators near the summits, laundry lines). Those are merged per 800 m cell into one mesh
// with one material whose vertex shader animates each part (lib/world3d/life.ts has the
// rules): one draw call per visible cell, no per-frame CPU work, and culled cells cost nothing.
// Season bits per vertex hide what is out of season (no terraces in winter, more smoke).

import type { RouteIndex } from '../shared/route-index'
import * as THREE from 'three'
import flights from './soaring-birds.json'
import { capFor, type BuildCtx } from './scene-extras'
import { lifeMesh, type SceneryWorker, type LifePart } from '../shared/scenery-mesh'
import { pause, runSync, wait, type Steps } from '../shared/steps'
import type { Rect } from '../shared/buildings'
import type { BuiltRun } from '../shared/towns'
import { countryOf, type Country, type HouseZone } from '../shared/zones'
import { tangentAt, trackAt } from '../shared/route-track'
import { BUILDING_CODE, GROUND_CODE } from '../shared/mvt-classes'
import { deerHabitat } from './deer-habitat'
import { FAUNA_REGIONS, faunaFor, herdGroundOk, HERD, type Animal } from '../shared/fauna'
import type { SideRoad } from '../shared/side-roads'
import {
  ALL_SEASONS, LIFE_CAPS, NO_WINTER, SEASON_BIT, SPECTATOR_RUN_M, VERGE_MIN_M, climbSummits, herdFor, herdMask, smokeMask, spectatorOdds, type Herd,
} from '../shared/life'
import {
  carRun, type CarRun,
} from '../shared/ambient'
import { bankSites, roadsideGroves, trackSites, type Grove } from './roadside-groves'
import { cullVerge, vergeRange, type VergeRange } from './verge-range'
import type { MeadowSite } from './meadow'
import { plantVerge, type VergePlant } from './live-verge'
import { models } from './ride-model'
import vergeModels from './ride-verge-models.json'
import { LIFE_UNIFORMS, WIND_UNIFORMS, WIND_DIR, seeded } from './gouache'
import type { Chunk } from './world-chunk'

const UP = new THREE.Vector3(0, 1, 0)
const C = (h: string) => new THREE.Color(h)

// ---------- the animated material ----------

/**
 * aAnim = (kind, phase, a, b), aPivot, aAxis, aMask (season bits). Kinds: 0 still, 1 wave (an arm
 * swings up about aAxis by up to a rad), 2 walk to and fro along aAxis over a m at b m/s, 3 flag
 * (amplitude a, speed b), 4 graze (the head dips about aAxis by a rad), 5 smoke puff (rises a m
 * over b s), 6 flock bird (circles the pivot at a rad/s; aAxis.y = wing beat), 7 laundry (swing a, speed b)
 */
const LIFE_HEAD = `attribute vec4 aAnim;
attribute vec3 aPivot;
attribute vec3 aAxis;
attribute float aMask;
uniform float lifeTime;
uniform float dialSeconds;
uniform vec2 lifeWind;
uniform float lifeForce;
uniform float lifeSeason;
vec3 lifeRot(vec3 v, vec3 k, float a) { float c = cos(a); float s = sin(a); return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }
`
const LIFE_MAIN = `{
  float kind = aAnim.x;
  float lt = lifeTime + aAnim.y;
  vec3 rel = transformed - aPivot;
  if (kind > 0.5 && kind < 1.5) {
    transformed = aPivot + lifeRot(rel, aAxis, (0.55 + 0.45 * sin(lt * 6.0)) * aAnim.z);
  } else if (kind > 1.5 && kind < 2.5) {
    float wl = aAnim.z;
    float wu = mod(lt * aAnim.w, 2.0 * wl);
    float wd = wu < wl ? wu : 2.0 * wl - wu;
    if (wu >= wl) rel -= 2.0 * dot(rel, aAxis) * aAxis;
    transformed = aPivot + rel + aAxis * wd + vec3(0.0, abs(sin(lt * aAnim.w * 3.4)) * 0.035, 0.0);
  } else if (kind > 2.5 && kind < 3.5) {
    float fd = length(rel.xz);
    transformed += aAxis * sin(fd * 2.6 - lt * aAnim.w) * aAnim.z * fd;
  } else if (kind > 3.5 && kind < 4.5) {
    float gz = smoothstep(0.15, 0.6, sin(lt * 0.45) * 0.5 + 0.5);
    if (aAnim.w > .5) {
      vec3 eye = cameraPosition - (modelMatrix * vec4(aPivot, 1.)).xyz;
      float alert = 1. - smoothstep(13., 36., length(eye));
      gz *= 1. - alert;
      float turn = dot(eye, aAxis) / max(length(eye), 1.);
      rel = lifeRot(rel, vec3(0.,1.,0.), alert * (.37 * turn + .047 * sin(lt * 4.7)));
    }
    transformed = aPivot + lifeRot(rel, aAxis, gz * aAnim.z + sin(lt * 4.0) * 0.06 * gz);
  } else if (kind > 4.5 && kind < 5.5) {
    float pk = fract(lt / aAnim.w);
    float ps = sin(pk * 3.14159) * (0.5 + pk * 1.6);
    vec2 drift = lifeWind * pk * pk * (1.25 + 2.75 * lifeForce);
    drift += vec2(sin(lt * 1.7 + aPivot.x),cos(lt * 1.3 + aPivot.z)) * (.44 * pk);
    transformed = aPivot + rel * ps + vec3(drift.x, pk * aAnim.z, drift.y);
  } else if (kind > 5.5 && kind < 6.5) {
    if (aAnim.w > .5) {
      // aAxis is this bird's offset from the flight centre. The outer
      // wing lifts as the silhouette leans towards the centre of its turn.
      vec2 radial = normalize(aAxis.xz);
      float across = dot(rel.xz - aAxis.xz, radial);
      float spread = max(abs(across) - .16, 0.);
      float glide = smoothstep(.44, .9, sin(lt * (aAnim.w > 1.5 ? .66 : 1.27)));
      float roll = atan(length(aAxis.xz) * aAnim.z * aAnim.z / 9.81);
      float beat = .59 * glide * sin(lt * (aAnim.w > 1.5 ? 15.7 : 20.5) - spread * .88);
      float angle = roll + sign(across) * beat;
      rel.y += 2.4 * sin(lt * .32) + across*sin(roll) + sign(across)*spread*(sin(angle)-sin(roll));
      rel.xz += radial * (across*(cos(roll)-1.) + sign(across)*spread*(cos(angle)-cos(roll)));
    } else {
      float flap = smoothstep(.1, .7, sin(lt * 1.17));
      rel.y += 1.65 * sin(lt * .56) + sin(lt * 13.0) * .22 * flap * aAxis.y;
    }
    transformed = aPivot + lifeRot(rel, vec3(0.0, 1.0, 0.0), lt * aAnim.z);
  } else if (kind > 8.5) {
    transformed = aPivot + lifeRot(rel, aAxis, -dialSeconds * aAnim.z);
  } else if (kind > 7.5 && kind < 8.5) {
    float sway = sin(lt * 1.65 + aPivot.x * .31 + aPivot.z * .15) * min(lifeForce, 2.) * .16;
    if (aAnim.z > .5) sway = .006 * min(lifeForce, 2.) * sin(lt * 1.3 - dot(aPivot.xz, lifeWind) * .056);
    transformed.xz += lifeWind * sway * max(rel.y, 0.);
  } else if (kind > 6.5 && kind < 7.5) {
    transformed += aAxis * sin(lt * aAnim.w) * aAnim.z * max(-rel.y, 0.0);
  }
  if (mod(floor(aMask / lifeSeason + 0.001), 2.0) < 0.5) transformed = aPivot;
}`

function lifeMaterial(toon: BuildCtx['toon']): THREE.MeshLambertMaterial {
  const m = toon({ vertexColors: true, side: THREE.DoubleSide })
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.dialSeconds = LIFE_UNIFORMS.dialSeconds
    sh.uniforms.lifeWind = WIND_UNIFORMS.windDir
    sh.uniforms.lifeForce = WIND_UNIFORMS.windK
    sh.uniforms.lifeTime = LIFE_UNIFORMS.lifeTime
    sh.uniforms.lifeSeason = LIFE_UNIFORMS.lifeSeason
    sh.vertexShader = LIFE_HEAD + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + LIFE_MAIN)
  }
  m.customProgramCacheKey = () => prevKey + '-life'
  return m
}

// ---------- part templates and the per-cell buffers ----------

/** A part's triangles (non-indexed positions) */
type Tpl = Float32Array

function tpl(g: THREE.BufferGeometry, m?: THREE.Matrix4): Tpl {
  const n = g.index ? g.toNonIndexed() : g
  if (m) n.applyMatrix4(m)
  const out = Float32Array.from(n.attributes.position.array as ArrayLike<number>)
  if (n !== g) n.dispose()
  g.dispose()
  return out
}
const at = (x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rz = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rz), new THREE.Vector3(sx, sy, sz))
const rotM = (x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz))
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => tpl(new THREE.BoxGeometry(w, h, d), at(x, y, z))
function cat(...parts: Tpl[]): Tpl {
  let n = 0
  for (const p of parts) n += p.length
  const out = new Float32Array(n)
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}
function prismLimb(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r0: number, r1: number, sides = 5): Tpl {
  const a = new THREE.Vector3(ax, ay, az)
  const d = new THREE.Vector3(bx - ax, by - ay, bz - az)
  const len = d.length()
  return tpl(
    new THREE.CylinderGeometry(r1, r0, len, sides),
    new THREE.Matrix4().compose(a.addScaledVector(d, 0.5), new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()), new THREE.Vector3(1, 1, 1)),
  )
}

type Anim = [number, number, number, number]
const STILL: Anim = [0, 0, 0, 0]

interface CellBuf {
  verge: VergeRange[]
  p: number[]
  c: number[]
  a: number[]
  pv: number[]
  ax: number[]
  mk: number[]
}

class LifeCells {
  readonly cells = new Map<string, CellBuf>()
  tris = 0
  private readonly size: number
  private readonly v = new THREE.Vector3()
  private readonly batches = new Map<string, { parts: LifePart[]; count: number; verge: VergeRange[] }>()
  private readonly worker?: SceneryWorker
  constructor(size: number, worker?: SceneryWorker) {
    this.worker = worker
    this.size = size
  }
  /** One part: a template under matrix m, one colour, its animation, pivot, axis and season mask */
  add(t: Tpl, m: THREE.Matrix4, col: THREE.Color, anim: Anim, pivot: THREE.Vector3, axis: THREE.Vector3, mask: number, nearby = false) {
    const k = `${Math.floor(pivot.x / this.size)}:${Math.floor(pivot.z / this.size)}`
    if (this.worker?.lifeMesh) {
      // Snapshot mutable transforms, keeping shared templates by reference.
      let batch = this.batches.get(k)
      if (!batch) this.batches.set(k, (batch = { parts: [], count: 0, verge: [] }))
      batch.parts.push({ template: t, matrix: m.elements.slice(), attrs: [col.r, col.g, col.b, ...anim,
        pivot.x, pivot.y, pivot.z, axis.x, axis.y, axis.z, mask] })
      if (nearby) vergeRange(batch.verge, pivot.x, pivot.z, batch.count, batch.count + t.length / 3)
      batch.count += t.length / 3
      this.tris += t.length / 9
      return
    }
    let b = this.cells.get(k)
    if (!b) this.cells.set(k, (b = { p: [], c: [], a: [], pv: [], ax: [], mk: [], verge: [] }))
    if (nearby) vergeRange(b.verge, pivot.x, pivot.z, b.mk.length, b.mk.length + t.length / 3)
    for (let i = 0; i < t.length; i += 3) {
      this.v.set(t[i], t[i + 1], t[i + 2]).applyMatrix4(m)
      b.p.push(this.v.x, this.v.y, this.v.z)
      b.c.push(col.r, col.g, col.b)
      b.a.push(anim[0], anim[1], anim[2], anim[3])
      b.pv.push(pivot.x, pivot.y, pivot.z)
      b.ax.push(axis.x, axis.y, axis.z)
      b.mk.push(mask)
    }
    this.tris += t.length / 9
  }
  /** Both live worlds use one animated draw per cell. */
  *meshesSteps(mat: THREE.Material, own?: BuildCtx['own']): Steps<THREE.Mesh[]> {
    const out: THREE.Mesh[] = []
    for (const b of this.batches.values()) {
      if (!b.count) continue
      yield
      const result = b.count >= 900 ? yield* wait(this.worker?.lifeMesh?.(b.parts)) : null
      const data = result ?? lifeMesh(b.parts)
      const g = new THREE.BufferGeometry()
      own?.(g)
      g.setAttribute('position', new THREE.BufferAttribute(data.position, 3))
      g.setAttribute('normal', new THREE.BufferAttribute(data.normal, 3))
      g.setAttribute('color', new THREE.BufferAttribute(data.color, 3))
      g.setAttribute('aAnim', new THREE.BufferAttribute(data.anim, 4))
      g.setAttribute('aPivot', new THREE.BufferAttribute(data.pivot, 3))
      g.setAttribute('aAxis', new THREE.BufferAttribute(data.axis, 3))
      g.setAttribute('aMask', new THREE.BufferAttribute(data.mask, 1))
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(data.cx, data.cy, data.cz), data.radius + 45)
      const mesh = new THREE.Mesh(g, mat)
      mesh.userData.kind = 'life'
      cullVerge(mesh, b.verge)
      out.push(mesh)
    }
    for (const b of this.cells.values()) {
      if (!b.p.length) continue
      yield
      const g = new THREE.BufferGeometry()
      own?.(g)
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3))
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3))
      g.setAttribute('aAnim', new THREE.Float32BufferAttribute(b.a, 4))
      g.setAttribute('aPivot', new THREE.Float32BufferAttribute(b.pv, 3))
      g.setAttribute('aAxis', new THREE.Float32BufferAttribute(b.ax, 3))
      g.setAttribute('aMask', new THREE.Uint8BufferAttribute(b.mk, 1))
      g.computeVertexNormals()
      g.computeBoundingSphere()
      g.boundingSphere!.radius += 45
      const mesh = new THREE.Mesh(g, mat)
      mesh.userData.kind = 'life'
      cullVerge(mesh, b.verge)
      out.push(mesh)
    }
    return out
  }
  *buildSteps(ctx: BuildCtx, mat: THREE.Material, far: number, out: Chunk[]): Steps<void> {
    const meshes = yield* this.meshesSteps(mat, ctx.own)
    for (const mesh of meshes) {
      const g = mesh.geometry
      ctx.scene.add(mesh)
      const c = g.boundingSphere!.center
      const chunk: Chunk = { obj: mesh, cx: c.x, cz: c.z, far }
      ctx.chunks.push(chunk)
      out.push(chunk)
    }
  }
}

/** A part matrix: world position, yaw (local +x turned to the heading), then the part's own local matrix */
function place(pos: THREE.Vector3, yaw: number, scale = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(UP, yaw), new THREE.Vector3(scale, scale, scale))
}
/** Yaw that turns local +x to face (fx, fz) */
const yawOf = (fx: number, fz: number) => Math.atan2(-fz, fx)

// The near verge and pasture reuse Blender triangles within the existing
// cell draw. Cache per-colour templates once and preserve each neck joint.
const lifeModels = { ...models, ...vergeModels, ...flights }
type LivingModel = keyof typeof flights | 'fell-wall-far' | keyof typeof vergeModels | VergePlant['shape'] | 'montbeliarde' | 'sheep' | 'roe' | 'fawn'
interface Piece { t: Tpl; ink: string; head: boolean; colour: THREE.Color }
const pieces = new Map<LivingModel, Piece[]>()
function template(name: LivingModel) {
  const cached = pieces.get(name)
  if (cached) return cached
  const mesh = lifeModels[name]
  const neck = 'parts' in mesh ? mesh.parts.find(p => p[0] === 'head') : undefined
  const groups = new Map<number, number[]>()
  for (let i = 0; i < mesh.f.length; i += 4) {
    const n = mesh.f[i]
    const head = neck && n >= Number(neck[1]) && n < Number(neck[2])
    const key = mesh.f[i + 3] * 2 + (head ? 1 : 0)
    let vertices = groups.get(key)
    if (!vertices) groups.set(key, vertices = [])
    for (let k = 0; k < 3; k++) {
      const j = mesh.f[i + k] * 3
      vertices.push(mesh.p[j], mesh.p[j + 1], mesh.p[j + 2])
    }
  }
  const parts = Array.from(groups, ([key, p]) => {
    const ink = mesh.c[key >> 1]
    return { t: Float32Array.from(p), head: !!(key & 1), ink, colour: C('#' + ink) }
  })
  pieces.set(name, parts)
  return parts
}

// The near verge already carries the detailed Blender plants. Silhouettes
// between patches share the same draw and cost 24–36 triangles each.
const rootStem = tpl(new THREE.CylinderGeometry(.075, .15, 2.85, 4, 1, true), at(0, 1.02, 0, 1, 1, 1, -.06))
const bough = (x: number, y: number, z: number, w: number, h: number, d: number) =>
  tpl(new THREE.OctahedronGeometry(1), at(x, y, z, w, h, d))
const crowns = {
  cypress: [bough(0, 1.9, 0, .72, 1.46, .74), bough(.04, 3.1, 0, .68, 1.64, .62), bough(.1, 4, .06, .48, 1.94, .46)],
  fir: [bough(0, 1.94, 0, 1.47, 1, 1.38), bough(.08, 2.72, 0, 1.18, 1.23, 1.24), bough(.07, 3.76, 0, .96, 1.94, .91)],
  olive: [bough(.53, 2.05, .43, .96, .88, .92), bough(-.5, 2.23, .14, 1, .95, .95), bough(.3, 2.57, -.52, 1.06, .83, .91)],
  deciduous: [bough(.45, 2.8, .45, 1.04, 1.27, .93), bough(-.4, 3.23, .12, 1.08, 1.43, 1.22), bough(.19, 3.97, -.35, 1.2, 1.48, 1.2)],
  shingle: [bough(-.44, .07, .19, .68, .47, .54), bough(.57, .08, .31, .48, .37, .49), bough(.19, .14, -.41, .83, .67, .72)],
  scrub: [bough(.45, .24, .33, .85, .58, .77), bough(-.43, .32, .12, .87, .73, .8), bough(.2, .54, -.38, .92, .86, .86)],
}
const stemInk = C('#73523c')
const gardenLeaves = [
  bough(-.5, .15, .12, .68, .47, .54),
  bough(.54, .19, -.19, .69, .62, .5),
  bough(-.03, .31, .06, .71, .58, .54),
]
const blossoms = cat(
  tpl(new THREE.TetrahedronGeometry(.15), at(-.52, .6, .13, 1.15, .74, 1)),
  tpl(new THREE.TetrahedronGeometry(.14), at(.52, .8, -.19, 1.35, .76, 1)),
)
const wallFoot = bough(-.57, .08, .38, .68, .43, .48)

const minuteNeedle = box(.087, .86, .018, 0, .38, 0)
const hourNeedle = box(.125, .61, .018, 0, .25, 0)
function townClock(cells: LifeCells, dials: Dial[]) {
  for (const { centre, normal, radius } of dials) {
    const axis = new THREE.Vector3().fromArray(normal)
    const pivot = new THREE.Vector3().fromArray(centre)
    const frame = place(pivot, Math.atan2(axis.x, axis.z), radius)
    for (const period of [3600, 43200]) {
      cells.add(period === 3600 ? minuteNeedle : hourNeedle, frame, C('#303941'),
        [9, 0, Math.PI * 2 / period, 0], pivot, axis, ALL_SEASONS)
    }
  }
}

function addGardenWall(cells: LifeCells, g: Grove, slope: number) {
  const pivot = new THREE.Vector3(g.x, g.y - .06, g.z)
  const m = place(pivot, g.yaw, g.scale)
  // Shear rather than tilt so the end faces stay vertical at both seams.
  m.elements[1] = slope * g.scale
  const stone = C(g.leaf)
  for (const part of template('fell-wall-far')) {
    const tone = part.ink === 'a79881' ? stone : stone.clone().multiplyScalar(1.24)
    cells.add(part.t, m, tone, STILL, pivot, UP, ALL_SEASONS)
  }
  cells.add(wallFoot, m, C('#657143'), STILL, pivot, UP, NO_WINTER)
}

function addFloweringHedge(cells: LifeCells, g: Grove, bloom: string) {
  const pivot = new THREE.Vector3(g.x, g.y - .06, g.z)
  const m = place(pivot, g.yaw, g.scale)
  const leaf = C(g.leaf)
  cells.add(gardenLeaves[0], m, leaf.clone().multiplyScalar(.78), STILL, pivot, UP, ALL_SEASONS)
  cells.add(gardenLeaves[1], m, leaf, STILL, pivot, UP, ALL_SEASONS)
  cells.add(gardenLeaves[2], m, leaf.clone().multiplyScalar(1.18), STILL, pivot, UP, ALL_SEASONS)
  cells.add(blossoms, m, C(bloom), STILL, pivot, UP, SEASON_BIT.spring | SEASON_BIT.summer)
}

function addGrove(cells: LifeCells, g: Grove) {
  if (g.wallSlope !== undefined) return addGardenWall(cells, g, g.wallSlope)
  if (g.blossom) return addFloweringHedge(cells, g, g.blossom)
  if (g.model) return addVerge(cells, { ...g, shape: g.model, ink: g.leaf })
  const pivot = new THREE.Vector3(g.x, g.y - .06, g.z)
  const m = place(pivot, g.yaw, g.scale)
  const c = C(g.leaf)
  const mask = g.shape === 'deciduous' ? NO_WINTER : ALL_SEASONS
  if (g.shape !== 'scrub' && g.shape !== 'shingle') cells.add(rootStem, m, stemInk, STILL, pivot, UP, mask)
  const [low, mid, high] = crowns[g.shape]
  cells.add(low, m, c.clone().multiplyScalar(.69), STILL, pivot, UP, mask)
  cells.add(mid, m, c, STILL, pivot, UP, mask)
  cells.add(high, m, c.clone().multiplyScalar(1.16), STILL, pivot, UP, mask)
}

function addVerge(cells: LifeCells, p: Omit<VergePlant, 'shape'> & { shape: VergePlant['shape'] | keyof typeof vergeModels }) {
  const pivot = new THREE.Vector3(p.x, p.y - 0.06, p.z)
  const stone = p.shape === 'aa-lava' || p.shape === 'ironstone' || p.shape === 'gneiss' || p.shape === 'boulder' || p.shape === 'scree' || p.shape === 'basalt'
  const m = place(pivot, p.yaw, p.scale)
  const conifer = p.shape === 'silver-fir-verge' || p.shape === 'silver-fir-grove' || p.shape === 'fir-far' || p.shape === 'arolla-far' || p.shape === 'jura-spruce-far'
  const tree = conifer || p.shape === 'wind-larch-verge' || p.shape === 'wind-larch-grove' || p.shape === 'oak-far' || p.shape === 'orchard-elm-far'
  const evergreen = conifer || p.shape === 'dwarf-pine' || p.shape === 'garrigue-far' || p.shape === 'retama' || p.shape === 'spinifex' || p.shape === 'saltbush'
  const anim: Anim = stone ? STILL : [8, tree ? 0 : p.yaw, tree ? 1 : 0, 0]
  const ink = C(p.ink)
  for (const part of template(p.shape)) {
    cells.add(part.t, m, part.ink === 'ffffff' ? ink : part.colour, anim, pivot, UP, stone || evergreen || (tree && part.ink !== 'ffffff') ? ALL_SEASONS : p.shape === 'tajinaste' ? SEASON_BIT.spring | SEASON_BIT.summer : NO_WINTER, !tree)
  }
}

function addDeer(cells: LifeCells, young: boolean, m: THREE.Matrix4, base: THREE.Vector3,
  lateral: THREE.Vector3, phase: number) {
  if (young) m.scale(new THREE.Vector3(.69, .73, .69))
  const neck = new THREE.Vector3(.37, .82, 0).applyMatrix4(m)
  const graze: Anim = [4, phase, -1.84, 1]
  for (const part of template(young ? 'fawn' : 'roe')) {
    cells.add(part.t, m, part.colour, part.head ? graze : STILL, part.head ? neck : base, lateral,
      young ? SEASON_BIT.spring | SEASON_BIT.summer : ALL_SEASONS)
  }
}

function addLivestock(cells: LifeCells, herd: Herd, m: THREE.Matrix4, base: THREE.Vector3,
  lateral: THREE.Vector3, phase: number, mask: number, coat: THREE.Color[]) {
  const cow = herd === 'cow'
  const neck = (cow ? new THREE.Vector3(.7, 1.12, 0) : new THREE.Vector3(.42, .79, 0)).applyMatrix4(m)
  const graze: Anim = [4, phase, cow ? .86 : -1.02, 0]
  for (const part of template(cow ? 'montbeliarde' : 'sheep')) {
    const colour = part.ink === 'aa4a28' ? coat[1] : part.ink === 'fff6df' ? coat[0] : part.colour
    cells.add(part.t, m, colour, part.head ? graze : STILL, part.head ? neck : base, lateral, mask)
  }
}

// People: faces +x, z across, feet at y = 0 — stylized faceted silhouette with separate legs, shoulders & natural arm poise
const PERSON = {
  legs: cat(
    tpl(new THREE.IcosahedronGeometry(0.145, 0), at(0, 0.82, 0, 0.76, 0.58, 1.08)),
    prismLimb(0.01, 0.8, 0.095, 0.03, 0.07, 0.095, 0.078, 0.052, 5),
    prismLimb(-0.01, 0.8, -0.095, -0.02, 0.07, -0.095, 0.078, 0.052, 5),
    box(0.19, 0.07, 0.095, 0.055, 0.035, 0.095),
    box(0.19, 0.07, 0.095, 0.005, 0.035, -0.095),
  ),
  torso: cat(
    tpl(new THREE.CylinderGeometry(0.185, 0.14, 0.56, 6), at(0.01, 1.13, 0, 0.68, 1, 1.15)),
    tpl(new THREE.IcosahedronGeometry(0.085, 0), at(0.01, 1.37, 0.19, 0.9, 0.85, 0.9)),
    tpl(new THREE.IcosahedronGeometry(0.085, 0), at(0.01, 1.37, -0.19, 0.9, 0.85, 0.9)),
  ),
  head: cat(
    prismLimb(0.01, 1.39, 0, 0.02, 1.48, 0, 0.052, 0.046, 5),
    tpl(new THREE.IcosahedronGeometry(0.125, 1), at(0.025, 1.58, 0, 1.02, 1.08, 0.94)),
  ),
  armL: cat(
    prismLimb(0.01, 1.37, 0.23, -0.01, 1.08, 0.255, 0.056, 0.044, 5),
    prismLimb(-0.01, 1.08, 0.255, 0.04, 0.82, 0.245, 0.043, 0.034, 5),
  ),
  armR: cat(
    prismLimb(0.01, 1.37, -0.23, -0.01, 1.08, -0.255, 0.056, 0.044, 5),
    prismLimb(-0.01, 1.08, -0.255, 0.04, 0.82, -0.245, 0.043, 0.034, 5),
  ),
}
const SHOULDER_R = new THREE.Vector3(0.01, 1.38, -0.23)
const SEATED = {
  torso: cat(
    tpl(new THREE.CylinderGeometry(0.175, 0.135, 0.52, 6), at(-0.02, 0.79, 0, 0.68, 1, 1.12, 0.06)),
    tpl(new THREE.IcosahedronGeometry(0.08, 0), at(-0.02, 1.01, 0.18)),
    tpl(new THREE.IcosahedronGeometry(0.08, 0), at(-0.02, 1.01, -0.18)),
  ),
  head: cat(
    prismLimb(-0.02, 1.03, 0, 0, 1.12, 0, 0.05, 0.045, 5),
    tpl(new THREE.IcosahedronGeometry(0.122, 1), at(0.01, 1.22, 0, 1.02, 1.08, 0.94)),
  ),
  thighs: cat(
    tpl(new THREE.IcosahedronGeometry(0.135, 0), at(-0.02, 0.51, 0, 0.8, 0.58, 1.05)),
    prismLimb(0, 0.51, 0.095, 0.38, 0.49, 0.1, 0.076, 0.062, 5),
    prismLimb(0, 0.51, -0.095, 0.38, 0.49, -0.1, 0.076, 0.062, 5),
  ),
  shins: cat(
    prismLimb(0.38, 0.49, 0.1, 0.41, 0.06, 0.1, 0.06, 0.044, 5),
    prismLimb(0.38, 0.49, -0.1, 0.41, 0.06, -0.1, 0.06, 0.044, 5),
    box(0.17, 0.06, 0.088, 0.45, 0.03, 0.1),
    box(0.17, 0.06, 0.088, 0.45, 0.03, -0.1),
  ),
  arms: cat(
    prismLimb(-0.01, 1.0, 0.21, 0.15, 0.77, 0.22, 0.052, 0.042, 5),
    prismLimb(0.15, 0.77, 0.22, 0.34, 0.76, 0.12, 0.04, 0.032, 5),
    prismLimb(-0.01, 1.0, -0.21, 0.15, 0.77, -0.22, 0.052, 0.042, 5),
    prismLimb(0.15, 0.77, -0.22, 0.34, 0.76, -0.12, 0.04, 0.032, 5),
  ),
}
const SHIRTS = ['#2f5d8a', '#c94f3d', '#e8e2d0', '#3f7a4a', '#d9a63a', '#5b4a7a', '#7a8a96', '#f2f0ea', '#1f2a3a', '#b5653a', '#4f9fb0', '#e0c9a6'].map(C)
const TROUSERS = ['#2b3442', '#3d3a36', '#5a6a7a', '#7a6a52', '#1f2328', '#9a8f7a'].map(C)
const SKINS = ['#e9c3a3', '#d8a882', '#b98060', '#8a5a3c', '#f1d2b8', '#6e4630'].map(C)

// Herds: face +x, feet at y = 0 — faceted gouache low-poly anatomy instead of rectangular crates
const COW = {
  body: cat(
    tpl(new THREE.DodecahedronGeometry(0.46, 0), rotM(0.05, 1.06, 0, 0, 0.3, 0, 1.85, 0.92, 0.86)),
    tpl(new THREE.IcosahedronGeometry(0.38, 0), rotM(0.55, 1.14, 0, 0, 0.6, -0.15, 1.05, 1.02, 0.84)),
    tpl(new THREE.IcosahedronGeometry(0.39, 0), rotM(-0.56, 1.08, 0, 0, 0.9, 0.1, 1.0, 0.96, 0.88)),
    tpl(new THREE.IcosahedronGeometry(0.15, 0), at(-0.34, 0.68, 0, 1.15, 0.7, 0.85)),
    prismLimb(-0.88, 1.22, 0, -0.96, 0.56, 0, 0.036, 0.022, 4),
  ),
  patch: cat(
    tpl(new THREE.DodecahedronGeometry(0.44, 0), rotM(-0.18, 1.1, 0.02, 0.1, 0.7, 0, 0.92, 0.92, 0.92)),
    tpl(new THREE.IcosahedronGeometry(0.34, 0), rotM(0.36, 1.15, -0.03, -0.1, 1.4, 0, 0.75, 0.92, 0.9)),
  ),
  legs: [[0.62, 0.22], [0.62, -0.22], [-0.62, 0.23], [-0.62, -0.23]].map(([x, z]) =>
    cat(
      prismLimb(x, 0.76, z, x * 0.98, 0.36, z, 0.105, 0.072, 5),
      prismLimb(x * 0.98, 0.36, z, x, 0, z, 0.07, 0.058, 5),
    ),
  ),
  head: cat(
    prismLimb(0.74, 1.18, 0, 0.98, 1.22, 0, 0.21, 0.17, 5),
    tpl(new THREE.DodecahedronGeometry(0.22, 0), rotM(1.08, 1.18, 0, 0, 0.2, -0.35, 1.28, 0.86, 0.86)),
    tpl(new THREE.BoxGeometry(0.08, 0.07, 0.18), rotM(0.98, 1.27, 0.21, 0.25, 0, 0)),
    tpl(new THREE.BoxGeometry(0.08, 0.07, 0.18), rotM(0.98, 1.27, -0.21, -0.25, 0, 0)),
    prismLimb(1.02, 1.33, 0.12, 1.1, 1.46, 0.22, 0.032, 0.012, 4),
    prismLimb(1.02, 1.33, -0.12, 1.1, 1.46, -0.22, 0.032, 0.012, 4),
  ),
  muzzle: tpl(new THREE.IcosahedronGeometry(0.13, 0), rotM(1.33, 1.06, 0, 0, 0.4, -0.25, 1.0, 0.82, 1.08)),
}
const COW_NECK = new THREE.Vector3(0.8, 1.22, 0)
const SHEEP = {
  body: cat(
    tpl(new THREE.DodecahedronGeometry(0.36, 0), rotM(0.02, 0.74, 0, 0.1, 0.4, 0, 1.45, 1.05, 1.12)),
    tpl(new THREE.IcosahedronGeometry(0.32, 0), rotM(0.28, 0.78, 0.02, 0, 1.1, 0, 1.05, 1.02, 1.04)),
    tpl(new THREE.IcosahedronGeometry(0.31, 0), rotM(-0.28, 0.75, -0.02, 0, 1.9, 0, 1.05, 1.0, 1.06)),
    tpl(new THREE.IcosahedronGeometry(0.11, 0), at(-0.58, 0.76, 0, 0.95, 1.1, 0.9)),
  ),
  legs: [[0.32, 0.15], [0.32, -0.15], [-0.32, 0.15], [-0.32, -0.15]].map(([x, z]) => prismLimb(x, 0.48, z, x, 0, z, 0.052, 0.035, 5)),
  head: cat(
    tpl(new THREE.DodecahedronGeometry(0.145, 0), rotM(0.61, 0.85, 0, 0, 0.2, -0.38, 1.35, 0.84, 0.78)),
    tpl(new THREE.BoxGeometry(0.07, 0.045, 0.14), rotM(0.53, 0.9, 0.14, 0.35, 0, 0)),
    tpl(new THREE.BoxGeometry(0.07, 0.045, 0.14), rotM(0.53, 0.9, -0.14, -0.35, 0, 0)),
  ),
}
const SHEEP_NECK = new THREE.Vector3(0.46, 0.86, 0)
/**
 * The wild and arid herds by region (lib/world3d/fauna.ts), facing +x: parts with a colour slot
 * (into the animal's palette) and whether they nod with the head (grazing or browsing)
 */
type AnimalPart = { t: Tpl; c: number; head?: boolean }
const tilted = (w: number, h: number, d: number, x: number, y: number, z: number, rz: number) => tpl(new THREE.BoxGeometry(w, h, d), at(x, y, z, 1, 1, 1, rz))
const ico = (r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number) => tpl(new THREE.IcosahedronGeometry(r, 0), at(x, y, z, sx, sy, sz))
const legs4 = (w: number, h: number, x: number, z: number, c: number): AnimalPart[] =>
  [[x, z], [x, -z], [-x, z], [-x, -z]].map(([lx, lz]) => ({ t: prismLimb(lx, h + 0.06, lz, lx, 0, lz, w * 0.62, w * 0.42, 5), c }))
const WILD: Record<Exclude<Animal, 'cow' | 'sheep'>, { parts: AnimalPart[]; neck: THREE.Vector3; nod: number; coats: string[][] }> = {
  giraffe: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.44, 0), rotM(0, 2.05, 0, 0, 0.4, 0.12, 1.75, 0.96, 0.85)), c: 0 },
      { t: ico(0.4, -0.25, 2.08, 0, 0.8, 0.98, 0.9), c: 1 },
      { t: ico(0.36, 0.46, 2.14, 0, 0.65, 1.02, 0.88), c: 1 },
      ...legs4(0.14, 1.7, 0.55, 0.22, 0), { t: prismLimb(-0.74, 2.1, 0, -0.85, 1.45, 0, 0.04, 0.025, 4), c: 2 },
      { t: prismLimb(0.68, 2.25, 0, 1.32, 3.92, 0, 0.18, 0.11, 5), c: 0, head: true },
      { t: tilted(0.28, 0.55, 0.28, 0.96, 2.98, 0, -0.38), c: 1, head: true },
      { t: tpl(new THREE.DodecahedronGeometry(0.15, 0), rotM(1.48, 3.98, 0, 0, 0, -0.22, 1.65, 0.78, 0.76)), c: 0, head: true },
      { t: prismLimb(1.34, 4.06, 0.06, 1.34, 4.24, 0.07, 0.024, 0.02, 4), c: 2, head: true },
      { t: prismLimb(1.34, 4.06, -0.06, 1.34, 4.24, -0.07, 0.024, 0.02, 4), c: 2, head: true },
    ],
    neck: new THREE.Vector3(0.75, 2.3, 0), nod: -0.35, coats: [['#d8a55a', '#7a4b22', '#3a2a1e'], ['#e0b46a', '#8a5528', '#3a2a1e']],
  },
  zebra: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.36, 0), rotM(0, 1.05, 0, 0, 0.3, 0, 1.95, 0.9, 0.76)), c: 0 },
      ...[-0.46, -0.16, 0.16, 0.44].map((x) => ({ t: tpl(new THREE.CylinderGeometry(0.28, 0.28, 0.1, 6), rotM(x, 1.05, 0, 0, 0, Math.PI / 2, 1.15, 1, 0.98)), c: 1 })),
      ...legs4(0.11, 0.75, 0.5, 0.16, 0), { t: prismLimb(-0.68, 1.14, 0, -0.78, 0.66, 0, 0.04, 0.025, 4), c: 1 },
      { t: prismLimb(0.58, 1.16, 0, 1.08, 1.56, 0, 0.16, 0.11, 5), c: 0, head: true },
      { t: tilted(0.07, 0.68, 0.07, 0.76, 1.45, 0, -0.78), c: 1, head: true },
      { t: tpl(new THREE.DodecahedronGeometry(0.14, 0), rotM(1.24, 1.55, 0, 0, 0, -0.5, 1.75, 0.82, 0.78)), c: 0, head: true },
      { t: tilted(0.14, 0.16, 0.18, 1.46, 1.42, 0, -0.5), c: 2, head: true },
    ],
    neck: new THREE.Vector3(0.62, 1.25, 0), nod: -0.6, coats: [['#f2f0ea', '#1d1d20', '#2a2a2c']],
  },
  springbok: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.24, 0), rotM(0, 0.82, 0, 0, 0.3, 0, 1.95, 0.88, 0.72)), c: 0 },
      { t: box(0.82, 0.12, 0.34, 0, 0.68, 0), c: 1 }, { t: box(0.84, 0.055, 0.35, 0, 0.76, 0), c: 2 },
      ...legs4(0.065, 0.62, 0.33, 0.1, 0),
      { t: prismLimb(0.42, 0.9, 0, 0.62, 1.24, 0, 0.08, 0.055, 5), c: 0, head: true },
      { t: tpl(new THREE.DodecahedronGeometry(0.085, 0), rotM(0.69, 1.25, 0, 0, 0, -0.25, 1.6, 0.82, 0.75)), c: 0, head: true },
      { t: prismLimb(0.63, 1.3, 0.04, 0.56, 1.54, 0.06, 0.02, 0.008, 4), c: 2, head: true },
      { t: prismLimb(0.63, 1.3, -0.04, 0.56, 1.54, -0.06, 0.02, 0.008, 4), c: 2, head: true },
    ],
    neck: new THREE.Vector3(0.45, 0.95, 0), nod: -0.9, coats: [['#c8894a', '#f4efe6', '#3b2a20']],
  },
  ostrich: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.48, 0), rotM(0, 1.26, 0, 0, 0.4, 0.08, 1.25, 0.78, 0.92)), c: 0 },
      { t: ico(0.24, -0.58, 1.34, 0, 1.0, 0.75, 0.95), c: 2 },
      { t: prismLimb(0.04, 1.02, 0.12, 0.06, 0, 0.12, 0.052, 0.032, 5), c: 1 },
      { t: prismLimb(0.04, 1.02, -0.12, 0.06, 0, -0.12, 0.052, 0.032, 5), c: 1 },
      { t: prismLimb(0.4, 1.4, 0, 0.47, 2.3, 0, 0.052, 0.038, 5), c: 1, head: true },
      { t: tpl(new THREE.IcosahedronGeometry(0.075, 0), at(0.51, 2.33, 0, 1.35, 0.72, 0.75)), c: 1, head: true },
    ],
    neck: new THREE.Vector3(0.45, 1.4, 0), nod: -0.7, coats: [['#2a2522', '#d4a08e', '#f1ece4'], ['#7a6a58', '#c9a090', '#bba890']],
  },
  kangaroo: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.26, 0), rotM(0, 0.76, 0, 0, 0.3, 0.35, 1.0, 1.65, 0.85)), c: 0 },
      { t: ico(0.2, 0.13, 0.72, 0, 0.75, 1.25, 0.76), c: 1 },
      { t: prismLimb(-0.12, 0.44, 0, -1.05, 0.08, 0, 0.095, 0.035, 5), c: 0 },
      { t: ico(0.24, -0.05, 0.38, 0, 0.95, 0.85, 1.02), c: 0 },
      { t: box(0.42, 0.07, 0.1, 0.12, 0.035, 0.12), c: 2 }, { t: box(0.42, 0.07, 0.1, 0.12, 0.035, -0.12), c: 2 },
      { t: prismLimb(0.18, 1.02, 0.1, 0.28, 0.84, 0.1, 0.032, 0.022, 4), c: 0 },
      { t: prismLimb(0.18, 1.02, -0.1, 0.28, 0.84, -0.1, 0.032, 0.022, 4), c: 0 },
      { t: tpl(new THREE.DodecahedronGeometry(0.11, 0), rotM(0.3, 1.3, 0, 0, 0, -0.18, 1.4, 0.84, 0.78)), c: 0, head: true },
      { t: prismLimb(0.22, 1.36, 0.05, 0.18, 1.54, 0.08, 0.028, 0.012, 4), c: 0, head: true },
      { t: prismLimb(0.22, 1.36, -0.05, 0.18, 1.54, -0.08, 0.028, 0.012, 4), c: 0, head: true },
    ],
    neck: new THREE.Vector3(0.16, 1.18, 0), nod: -0.5, coats: [['#a85c34', '#e2c8a8', '#4a3020'], ['#8b847c', '#d8d0c4', '#3e3a36']],
  },
  emu: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.44, 0), rotM(0, 1.0, 0, 0, 0.4, 0.05, 1.12, 0.75, 0.8)), c: 0 },
      { t: prismLimb(0.04, 0.78, 0.1, 0.06, 0, 0.1, 0.048, 0.03, 5), c: 1 },
      { t: prismLimb(0.04, 0.78, -0.1, 0.06, 0, -0.1, 0.048, 0.03, 5), c: 1 },
      { t: prismLimb(0.36, 1.15, 0, 0.42, 1.76, 0, 0.052, 0.036, 5), c: 0, head: true },
      { t: ico(0.068, 0.46, 1.79, 0, 1.35, 0.7, 0.75), c: 1, head: true },
    ],
    neck: new THREE.Vector3(0.38, 1.15, 0), nod: -0.8, coats: [['#5c4e40', '#7f7a74', '#3a3028']],
  },
  camel: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.44, 0), rotM(0, 1.75, 0, 0, 0.3, 0, 1.78, 0.88, 0.82)), c: 0 },
      { t: tpl(new THREE.DodecahedronGeometry(0.44, 0), rotM(-0.04, 2.22, 0, 0, 0.9, 0, 1.25, 0.88, 0.85)), c: 0 },
      ...legs4(0.15, 1.4, 0.55, 0.22, 1), { t: prismLimb(-0.76, 1.85, 0, -0.84, 1.32, 0, 0.042, 0.026, 4), c: 2 },
      { t: prismLimb(0.7, 1.85, 0, 1.18, 1.72, 0, 0.18, 0.14, 5), c: 0, head: true },
      { t: prismLimb(1.18, 1.72, 0, 1.42, 2.34, 0, 0.14, 0.11, 5), c: 0, head: true },
      { t: tpl(new THREE.DodecahedronGeometry(0.15, 0), rotM(1.52, 2.38, 0, 0, 0, -0.15, 1.5, 0.78, 0.78)), c: 0, head: true },
      { t: ico(0.085, 1.72, 2.32, 0, 0.95, 0.78, 1.05), c: 2, head: true },
    ],
    neck: new THREE.Vector3(0.7, 1.95, 0), nod: -0.45, coats: [['#c9a46a', '#b08c56', '#5a4630'], ['#d6b47c', '#bb9862', '#5a4630']],
  },
  goat: {
    parts: [
      { t: tpl(new THREE.DodecahedronGeometry(0.23, 0), rotM(0, 0.72, 0, 0, 0.4, 0, 1.72, 0.92, 0.76)), c: 0 },
      ...legs4(0.075, 0.5, 0.27, 0.1, 1), { t: prismLimb(-0.37, 0.78, 0, -0.46, 0.94, 0, 0.034, 0.018, 4), c: 0 },
      { t: tpl(new THREE.DodecahedronGeometry(0.11, 0), rotM(0.48, 0.9, 0, 0, 0, -0.32, 1.35, 0.88, 0.78)), c: 0, head: true },
      { t: prismLimb(0.58, 0.83, 0, 0.61, 0.7, 0, 0.028, 0.01, 4), c: 1, head: true },
      { t: prismLimb(0.45, 0.96, 0.045, 0.31, 1.15, 0.08, 0.024, 0.008, 4), c: 1, head: true },
      { t: prismLimb(0.45, 0.96, -0.045, 0.31, 1.15, -0.08, 0.024, 0.008, 4), c: 1, head: true },
    ],
    neck: new THREE.Vector3(0.36, 0.82, 0), nod: -1.0, coats: [['#f0ebe2', '#3a3330', '#3a3330'], ['#7a5536', '#2c241e', '#2c241e'], ['#26231f', '#4a4038', '#26231f'], ['#c9b8a0', '#5a4a3a', '#5a4a3a']],
  },
}

/** Cow coats by region: [body, patch, head] */
const COATS: Partial<Record<HouseZone, string[][]>> = {
  'alpine-chalet': [['#b98b5e', '#a77a50', '#b98b5e'], ['#f1ece4', '#8a3f22', '#f1ece4'], ['#7a4a2e', '#f1ece4', '#f1ece4']],
  'alpine-valley': [['#f1ece4', '#8a3f22', '#f1ece4'], ['#b98b5e', '#a77a50', '#b98b5e'], ['#7b6a5a', '#6a5a4c', '#7b6a5a']],
  'franche-comte': [['#f1ece4', '#8a3f22', '#f1ece4']],
  normandy: [['#efe8dc', '#5a3a28', '#efe8dc'], ['#f1ece4', '#7a4a30', '#5a3a28']],
  brittany: [['#f1ece4', '#26231f', '#26231f'], ['#efe8dc', '#5a3a28', '#efe8dc']],
  pyrenees: [['#b07a4a', '#9a683c', '#b07a4a'], ['#7b6a5a', '#6a5a4c', '#7b6a5a']],
  basque: [['#b07a4a', '#9a683c', '#b07a4a']],
}
const DEFAULT_COATS = [['#ece3d0', '#e2d7c0', '#ece3d0'], ['#a5552c', '#94492a', '#a5552c'], ['#f1ece4', '#26231f', '#26231f']]

// The large birds share the existing cell draw and the worker's animation
// attributes. Keep the smaller swift silhouette over level inland terrain.
function flightHabitat(centre: THREE.Vector3, height: (x: number, z: number) => number, water: boolean, baseAlt: number) {
  let top = -Infinity, low = Infinity
  for (let i = 0; i <= 8; i++) {
    const radius = i === 8 ? 0 : 34
    const h = height(centre.x + radius * Math.cos(i * Math.PI / 4), centre.z + radius * Math.sin(i * Math.PI / 4))
    if (!Number.isFinite(h)) continue
    low = Math.min(low, h)
    top = Math.max(top, h)
  }
  // Bank safely above the highest sampled point on a cliff or ridge.
  centre.y = Math.max(centre.y, top + 23, water ? 22 - baseAlt : -Infinity)
  if (water) return 'gull'
  return top + baseAlt >= 960 || top - low > 14 ? 'raptor' : null
}

function addSoaringBird(cells: LifeCells, kind: keyof typeof flights, pos: THREE.Vector3, centre: THREE.Vector3, speed: number, ph: number) {
  const offset = pos.clone().sub(centre)
  // Nose is local -Z. Direction of travel is up cross offset, times speed.
  const facing = Math.atan2(-offset.z * Math.sign(speed), offset.x * Math.sign(speed))
  const matrix = place(pos, facing, kind === 'gull' ? .85 : 1)
  for (const piece of template(kind)) {
    cells.add(piece.t, matrix, piece.colour, [6, ph, speed, kind === 'gull' ? 1 : 2], centre, offset, ALL_SEASONS)
  }
}

// Birds: face +x — sleek spindle fuselage + fanned tail + cranked 2-panel swept gull/swift wings
const BIRD = {
  body: cat(
    tpl(new THREE.IcosahedronGeometry(0.068, 0), at(0.03, 0, 0, 2.75, 0.72, 0.85)),
    tpl(new THREE.ConeGeometry(0.022, 0.09, 4), rotM(0.24, 0.005, 0, 0, 0, -Math.PI / 2)),
    Float32Array.from([-0.12, 0.005, 0, -0.28, 0.025, 0.085, -0.28, 0.025, -0.085]),
  ),
  wingL: Float32Array.from([
    0.11, 0.008, 0.04, -0.07, 0, 0.04, 0.04, 0.075, 0.34,
    -0.07, 0, 0.04, -0.06, 0.065, 0.32, 0.04, 0.075, 0.34,
    0.04, 0.075, 0.34, -0.06, 0.065, 0.32, -0.14, 0.035, 0.72,
  ]),
  wingR: Float32Array.from([
    -0.07, 0, -0.04, 0.11, 0.008, -0.04, 0.04, 0.075, -0.34,
    -0.06, 0.065, -0.32, -0.07, 0, -0.04, 0.04, 0.075, -0.34,
    -0.06, 0.065, -0.32, 0.04, 0.075, -0.34, -0.14, 0.035, -0.72,
  ]),
}
const PERCH = {
  body: cat(
    tpl(new THREE.IcosahedronGeometry(0.068, 0), at(0, 0.072, 0, 1.55, 0.92, 0.85, 0.25)),
    box(0.11, 0.018, 0.055, -0.12, 0.055, 0),
  ),
  head: cat(
    tpl(new THREE.IcosahedronGeometry(0.046, 0), at(0.095, 0.135, 0)),
    tpl(new THREE.ConeGeometry(0.014, 0.05, 4), rotM(0.15, 0.135, 0, 0, 0, -Math.PI / 2)),
  ),
}
const PUFF = tpl(new THREE.IcosahedronGeometry(0.75, 0))
const POLE = tpl(new THREE.CylinderGeometry(0.045, 0.06, 1, 6), at(0, 0.5, 0))

/** Country flags as stripes on the cloth (u out from the pole, v down from the top) */
type Stripe = [string, number, number, number, number]
const FLAGS: Partial<Record<Country, Stripe[]>> = {
  FR: [['#1f3f8f', 0, 1 / 3, 0, 1], ['#f4f4f4', 1 / 3, 2 / 3, 0, 1], ['#d8262e', 2 / 3, 1, 0, 1]],
  IT: [['#1f8a4c', 0, 1 / 3, 0, 1], ['#f4f4f4', 1 / 3, 2 / 3, 0, 1], ['#cf2b37', 2 / 3, 1, 0, 1]],
  BE: [['#1b1b1b', 0, 1 / 3, 0, 1], ['#f5cf1f', 1 / 3, 2 / 3, 0, 1], ['#d8262e', 2 / 3, 1, 0, 1]],
  DE: [['#1b1b1b', 0, 1, 0, 1 / 3], ['#d0181b', 0, 1, 1 / 3, 2 / 3], ['#f4c20d', 0, 1, 2 / 3, 1]],
  AT: [['#d0181b', 0, 1, 0, 1 / 3], ['#f4f4f4', 0, 1, 1 / 3, 2 / 3], ['#d0181b', 0, 1, 2 / 3, 1]],
  NL: [['#ae1c28', 0, 1, 0, 1 / 3], ['#f4f4f4', 0, 1, 1 / 3, 2 / 3], ['#21468b', 0, 1, 2 / 3, 1]],
  LU: [['#e3242b', 0, 1, 0, 1 / 3], ['#f4f4f4', 0, 1, 1 / 3, 2 / 3], ['#00a1de', 0, 1, 2 / 3, 1]],
  ES: [['#c8102e', 0, 1, 0, 0.25], ['#f6c700', 0, 1, 0.25, 0.75], ['#c8102e', 0, 1, 0.75, 1]],
  PT: [['#046a38', 0, 0.4, 0, 1], ['#da291c', 0.4, 1, 0, 1]],
  CH: [['#d52b1e', 0, 1, 0, 1], ['#ffffff', 0.4, 0.6, 0.18, 0.82], ['#ffffff', 0.2, 0.8, 0.4, 0.6]],
}
const PARASOLS = ['#efe6d2', '#2f6b4f', '#c4532e', '#1f3a5f', '#e6c35a', '#8a2a2a'].map(C)
const LAUNDRY = ['#f4f4f2', '#9cc3e6', '#f2d36b', '#d8574a', '#7fb27f', '#ffffff', '#3b5b8c', '#e9b98f'].map(C)

// The shared placing rules of a flag, a café terrace and a laundry line: v1's life (below) and World v2's cell life (world-v2/cell-life.ts)
// call these, so the two worlds draw them the same.
const NO_AXIS = new THREE.Vector3()

/** A flagpole of 7.5 m with its striped cloth streaming downwind, base on the ground */
export function addFlag(cells: LifeCells, base: THREE.Vector3, stripes: Stripe[]): void {
  const H = 7.5
  cells.add(POLE, new THREE.Matrix4().compose(base, new THREE.Quaternion(), new THREE.Vector3(1, H, 1)), C('#c8ccd2'), STILL, base, NO_AXIS, ALL_SEASONS)
  const top = new THREE.Vector3(base.x, base.y + H - 0.15, base.z)
  const wx = WIND_DIR.x
  const wz = WIND_DIR.y
  const nrm = new THREE.Vector3(-wz, 0, wx)
  const FL = 1.5
  const FH = 1.0
  stripes.forEach(([hex, u0, u1, v0, v1], si) => {
    const col = C(hex)
    const segs = Math.max(1, Math.round((u1 - u0) * 6))
    const pts: number[] = []
    const lift = si * 0.004
    for (let q = 0; q < segs; q++) {
      const ua = u0 + ((u1 - u0) * q) / segs
      const ub = u0 + ((u1 - u0) * (q + 1)) / segs
      const v = (u: number, vv: number) => [top.x + wx * u * FL + nrm.x * lift, top.y - vv * FH, top.z + wz * u * FL + nrm.z * lift]
      pts.push(...v(ua, v0), ...v(ub, v0), ...v(ub, v1), ...v(ua, v0), ...v(ub, v1), ...v(ua, v1))
    }
    cells.add(Float32Array.from(pts), new THREE.Matrix4(), col, [3, 0, 0.07, 6.5], top, nrm, ALL_SEASONS)
  })
}

const BISTRO_TOP = tpl(new THREE.CylinderGeometry(0.45, 0.43, 0.045, 10), at(0, 0.74, 0))
const BISTRO_PEDESTAL = cat(
  tpl(new THREE.CylinderGeometry(0.24, 0.28, 0.04, 8), at(0, 0.02, 0)),
  tpl(new THREE.CylinderGeometry(0.038, 0.052, 0.7, 6), at(0, 0.37, 0)),
)
const PARASOL_POLE = cat(
  tpl(new THREE.CylinderGeometry(0.03, 0.035, 2.38, 6), at(0, 1.19, 0)),
  tpl(new THREE.ConeGeometry(0.055, 0.14, 6), at(0, 2.57, 0)),
)
const PARASOL_CANOPY = cat(
  tpl(new THREE.ConeGeometry(1.42, 0.44, 8, 1, true), at(0, 2.31, 0)),
  tpl(new THREE.CylinderGeometry(1.42, 1.44, 0.11, 8, 1, true), at(0, 2.04, 0)),
)
const BISTRO_CHAIR = cat(
  tpl(new THREE.CylinderGeometry(0.22, 0.21, 0.045, 8), at(0, 0.45, 0)),
  prismLimb(0.15, 0.44, 0.15, 0.17, 0, 0.17, 0.022, 0.016, 4),
  prismLimb(0.15, 0.44, -0.15, 0.17, 0, -0.17, 0.022, 0.016, 4),
  prismLimb(-0.15, 0.44, 0.15, -0.19, 0, 0.17, 0.022, 0.016, 4),
  prismLimb(-0.15, 0.44, -0.15, -0.19, 0, -0.17, 0.022, 0.016, 4),
  prismLimb(-0.16, 0.45, 0.16, -0.22, 0.86, 0.17, 0.022, 0.018, 4),
  prismLimb(-0.16, 0.45, -0.16, -0.22, 0.86, -0.17, 0.022, 0.018, 4),
  tpl(new THREE.BoxGeometry(0.045, 0.22, 0.38), at(-0.21, 0.78, 0, 1, 1, 1, 0.12)),
)

/** Three round tables with a parasol and two chairs each (some seated), the row along (tx, tz); never in winter */
export function addTerrace(cells: LifeCells, spots: THREE.Vector3[], tx: number, tz: number, rnd: () => number): void {
  const mask = NO_WINTER
  const shade = PARASOLS[Math.floor(rnd() * PARASOLS.length)]
  for (const base of spots) {
    const { x, y, z } = base
    const M = place(base, yawOf(tx, tz))
    cells.add(BISTRO_PEDESTAL, M, C('#383c42'), STILL, base, NO_AXIS, mask)
    cells.add(BISTRO_TOP, M, C('#f4f1ea'), STILL, base, NO_AXIS, mask)
    cells.add(PARASOL_POLE, M, C('#8c755c'), STILL, base, NO_AXIS, mask)
    cells.add(PARASOL_CANOPY, M, shade, STILL, base, NO_AXIS, mask)
    for (const sg of [-1, 1]) {
      const cb = new THREE.Vector3(x + tx * 0.75 * sg, y, z + tz * 0.75 * sg)
      const CM = place(cb, yawOf(-tx * sg, -tz * sg))
      cells.add(BISTRO_CHAIR, CM, C('#6b5542'), STILL, base, NO_AXIS, mask)
      if (rnd() < 0.7) {
        const shirt = SHIRTS[Math.floor(rnd() * SHIRTS.length)]
        const skin = SKINS[Math.floor(rnd() * SKINS.length)]
        const legs = TROUSERS[Math.floor(rnd() * TROUSERS.length)]
        cells.add(SEATED.torso, CM, shirt, STILL, base, NO_AXIS, mask)
        cells.add(SEATED.arms, CM, shirt, STILL, base, NO_AXIS, mask)
        // Small nod toward the companion across the table.
        const neck = cb.clone()
        neck.y += 1.03
        cells.add(SEATED.head, CM, skin, [4, x + sg * 3, .24, 0], neck, new THREE.Vector3(-tz * sg, 0, tx * sg), mask)
        cells.add(SEATED.thighs, CM, legs, STILL, base, NO_AXIS, mask)
        cells.add(SEATED.shins, CM, legs, STILL, base, NO_AXIS, mask)
      }
    }
  }
}

/** A washing line between two posts behind a house (centre cx,cz; along lx,lz; hanging off the wall side ax,az); never in winter */
export function addLaundry(cells: LifeCells, cx: number, cz: number, lx: number, lz: number, ax: number, az: number, y0: number, hr: () => number): void {
  const lineY = y0 + 1.85
  const mask = NO_WINTER
  const base = new THREE.Vector3(cx, y0, cz)
  const wood = C('#8a7a66')
  for (const k of [-2, 2]) cells.add(POLE, new THREE.Matrix4().compose(new THREE.Vector3(cx + lx * k, y0, cz + lz * k), new THREE.Quaternion(), new THREE.Vector3(0.6, 1.95, 0.6)), wood, STILL, base, NO_AXIS, mask)
  const lineM = new THREE.Matrix4().compose(new THREE.Vector3(cx, lineY, cz), new THREE.Quaternion().setFromAxisAngle(UP, yawOf(lx, lz)), new THREE.Vector3(1, 1, 1))
  cells.add(box(4, 0.02, 0.02, 0, 0, 0), lineM, C('#d9d9d9'), STILL, base, NO_AXIS, mask)
  const nrm = new THREE.Vector3(ax, 0, az)
  for (let k = 0; k < 6; k++) {
    if (hr() < 0.2) continue
    const u = -1.6 + k * 0.64
    const w = 0.35 + hr() * 0.2
    const hh = 0.35 + hr() * 0.35
    const top = new THREE.Vector3(cx + lx * u, lineY, cz + lz * u)
    const M = new THREE.Matrix4().compose(top, new THREE.Quaternion().setFromAxisAngle(UP, yawOf(lx, lz)), new THREE.Vector3(1, 1, 1))
    cells.add(tpl(new THREE.PlaneGeometry(w, hh, 1, 2), at(0, -hh / 2, 0)), M, LAUNDRY[Math.floor(hr() * LAUNDRY.length)], [7, hr() * 20, 0.35, 1.8 + hr()], top, nrm, mask)
  }
}

/** A house the life can use (near the road: chimney, ridge) */
export interface HouseSite {
  rect: Rect
  zone: HouseZone
  /** Distance from our road, metres */
  d: number
  chimney?: [number, number, number]
  ridge?: [[number, number, number], [number, number, number]]
}

export interface LifeInput {
  rivers?: Parameters<typeof bankSites>[0]
  houses: HouseSite[]
  churches: Array<{ rect: Rect; dials?: Dial[] }>
  runs: BuiltRun[]
}

export interface LifeStats {
  meadow: MeadowSite[]
  vergePlants: number
  herds: number
  animals: number
  flocks: number
  perched: number
  smokes: number
  flags: number
  walkers: number
  terraces: number
  spectators: number
  laundry: number
  summits: string[]
  /** Review: where the terraces and flags stand (km along the route, metres off) */
  where: string[]
  /** Review: each herd, its animal and where it grazes */
  herdsAt: Array<{ animal: string; x: number; y: number; z: number }>
  cells: number
  tris: number
  chunks: Chunk[]
}

/** Build everything that lives in place, into culled cells */
export function buildLife(ctx: BuildCtx, input: LifeInput): LifeStats {
  return runSync(buildLifeSteps(ctx, input))
}

/** buildLife in steps (yields inside its loops), for the streaming world */
export function* buildLifeSteps(ctx: BuildCtx, input: LifeInput): Steps<LifeStats> {
  const { data, track, index, field, groundY, geo } = ctx
  // Low caps times the detail level's life density
  const ld = geo.lifeDensity
  // ... and a chunk's share of them
  const caps = Object.fromEntries(Object.entries(LIFE_CAPS.low).map(([k, v]) => [k, capFor(ctx, v * ld)])) as (typeof LIFE_CAPS)['low']
  const cells = new LifeCells(800)
  const rnd = seeded(Math.round(ctx.seed * 7 + 11))
  const { s0, s1 } = ctx.range
  const inRange = (s: number) => s >= s0 && s < s1
  const km = (s1 - s0) / 1000
  const P = new THREE.Vector3()
  const Z3 = new THREE.Vector3()
  const kmOf = (x: number, z: number) => {
    const n = index.nearest(x, z, 800)
    return n.i < 0 ? '?' : `km ${(track.s[n.i] / 1000).toFixed(2)} ${Math.round(n.d)} m off`
  }
  const offHouse = (x: number, z: number, pad = 0) => !ctx.footprints.some((f) => Math.abs(f.x - x) < f.r + pad && Math.abs(f.z - z) < f.r + pad)
  const slopeOk = (x: number, z: number, maxTilt: number) => {
    const e = 2
    const dx = (groundY(x + e, z) - groundY(x - e, z)) / (2 * e)
    const dz = (groundY(x, z + e) - groundY(x, z - e)) / (2 * e)
    return Math.hypot(dx, dz) <= maxTilt
  }
  const stats: LifeStats = { meadow: [], vergePlants: 0, herds: 0, animals: 0, flocks: 0, perched: 0, smokes: 0, flags: 0, walkers: 0, terraces: 0, spectators: 0, laundry: 0, summits: [], where: [], herdsAt: [], cells: 0, tris: 0, chunks: [] }

  // A person standing at base facing (fx, fz): optionally waving (the right arm), or walking along (wx, wz)
  const person = (base: THREE.Vector3, fx: number, fz: number, mask: number, o: { wave?: number; walk?: { x: number; z: number; len: number; speed: number } } = {}) => {
    const yaw = yawOf(fx, fz)
    const M = place(base, yaw, 0.92 + rnd() * 0.16)
    const shirt = SHIRTS[Math.floor(rnd() * SHIRTS.length)]
    const legs = TROUSERS[Math.floor(rnd() * TROUSERS.length)]
    const skin = SKINS[Math.floor(rnd() * SKINS.length)]
    const ph = rnd() * 40
    const walk = o.walk
    const anim: Anim = walk ? [2, ph, walk.len, walk.speed] : STILL
    const axis = walk ? new THREE.Vector3(walk.x, 0, walk.z) : Z3
    cells.add(PERSON.legs, M, legs, anim, base, axis, mask)
    cells.add(PERSON.torso, M, shirt, anim, base, axis, mask)
    cells.add(PERSON.head, M, skin, anim, base, axis, mask)
    cells.add(PERSON.armL, M, shirt, anim, base, axis, mask)
    if (o.wave) {
      const sh = SHOULDER_R.clone().applyMatrix4(M)
      cells.add(PERSON.armR, M, shirt, [1, ph, o.wave, 0], sh, new THREE.Vector3(fx, 0, fz).normalize(), mask)
    } else cells.add(PERSON.armR, M, shirt, anim, base, axis, mask)
  }

  if (ld > 0 && ctx.blocked) {
    const stations = function* () {
      for (let s = Math.ceil(s0 / 36) * 36; s < s1; s += 36) yield s
    }
    const sites = function* () {
      for (let s = Math.ceil(s0 / 21) * 21; s < s1; s += 21) yield s
    }
    const keepLow = churchSightlines(data.churches)
    const grove = {
      keepLow,
      baseAlt: track.baseAlt, owns: ctx.owns, height: groundY, zone: ctx.zoneAt,
      ground: (x: number, z: number) => data.groundAt(x, z),
      clear: (x: number, _y: number, z: number) => !ctx.nearRoad(x, z) && !ctx.blocked!(x, z, 2.1, 6.8)
        && offHouse(x, z, 2.1) && slopeOk(x, z, .43),
      place: (g: Grove) => addGrove(cells, g),
    }
    const cap = Math.ceil(km * 125 * ld)
    let groves = input.rivers ? yield* roadsideGroves(bankSites(input.rivers), grove, Math.floor(cap * .28)) : 0
    groves += yield* roadsideGroves(trackSites(track, sites()), grove, cap - groves)
    stats.vergePlants = groves + (yield* plantVerge({
      toLngLat: (x, z) => data.proj.toLngLat(x, z),
      tenerife: (x, z) => onTenerife(...data.proj.toLngLat(x, z)),
      track, meadow: stats.meadow, stations: stations(), owns: ctx.owns, height: groundY,
      ground: (x, z) => data.groundAt(x, z),
      zone: ctx.zoneAt, volcanic: (x, z) => !!ctx.bedrockAt?.(x, z)?.endsWith('volcanic'),
      clear: (x, _y, z, h) => (h <= 2.5 || !keepLow?.(x, z)) && !ctx.nearRoad(x, z) && !ctx.blocked!(x, z, 1.85, h)
        && offHouse(x, z, 2) && slopeOk(x, z, .45),
      place: p => addVerge(cells, p), limit: Math.min(480, Math.ceil(km * 80 * ld)),
    }))
  }
  // ---------- herds on the meadows ----------
  {
    const target = Math.min(caps.herds, Math.ceil(km * 0.9 * ld))
    for (let tries = 0; tries < target * 30 && stats.herds < target; tries++) {
      if (pause(tries, 40)) yield
      const s = s0 + rnd() * (s1 - s0)
      const side = rnd() < 0.5 ? -1 : 1
      const off = 28 + Math.pow(rnd(), 1.4) * 220
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const x = p.x - tz * off * side
      const z = p.z + tx * off * side
      const code = data.groundAt(x, z)
      if (!ctx.owns(x, z)) continue
      // Grass, some farmland, and (for the wild and arid herds) bare and sandy ground: desert, steppe
      if (code !== GROUND_CODE.grass && code !== GROUND_CODE.farmland && code !== GROUND_CODE.none && code !== GROUND_CODE.sand) continue
      const groundR = code === GROUND_CODE.farmland ? rnd() : 0
      if (index.distanceToLine(x, z, 20).d < 16 || ctx.nearRoad(x, z) || ctx.blocked?.(x, z, 3, 2) || !offHouse(x, z, 6) || !slopeOk(x, z, 0.35)) continue
      const y = groundY(x, z)
      const alt = track.baseAlt + y
      if (alt > 2400) continue
      const zone = ctx.zoneAt(x, z, y)
      // The region's herd (fauna.ts); Europe and the rest keep the farm herds by house zone
      const place0 = ctx.biomeAt?.(x, z, y) ?? null
      // (no draw from the random stream outside those regions: the European herds stay where they were)
      const fauna = place0 && FAUNA_REGIONS.has(place0.region) ? faunaFor(place0.region, place0.biome, rnd(), place0) : 'farm'
      if (fauna === null || (fauna === 'farm' && code !== GROUND_CODE.grass && code !== GROUND_CODE.farmland)) continue
      const animal: Animal | null = fauna === 'farm' ? herdFor(zone, alt, rnd()) : fauna
      if (!animal || !herdGroundOk(animal, code, groundR)) continue
      if (animal !== 'cow' && animal !== 'sheep') {
        const wild = WILD[animal]
        const coat = wild.coats[Math.floor(rnd() * wild.coats.length)].map(C)
        const size = HERD[animal]
        const n = size.min + Math.floor(rnd() * (size.max - size.min + 1))
        const heading = rnd() * Math.PI * 2
        let placed = 0
        let first: [number, number, number] | null = null
        for (let k = 0; k < n * 3 && placed < n; k++) {
          const ax = x + (rnd() - 0.5) * size.spread
          const az = z + (rnd() - 0.5) * size.spread
          const c2 = data.groundAt(ax, az)
          if (c2 === GROUND_CODE.water || c2 === GROUND_CODE.wood || c2 === BUILDING_CODE || c2 === GROUND_CODE.rock) continue
          if (index.distanceToLine(ax, az, 20).d < 14 || ctx.nearRoad(ax, az) || ctx.blocked?.(ax, az, 1.2, 2) || !offHouse(ax, az, 3)) continue
          const yaw = heading + (rnd() - 0.5) * 1.4
          P.set(ax, groundY(ax, az) - 0.05, az)
          const M = place(P, yaw, 0.9 + rnd() * 0.2)
          const ph = rnd() * 60
          const lateral = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion().setFromAxisAngle(UP, yaw))
          const neck = wild.neck.clone().applyMatrix4(M)
          first ??= [P.x, P.y, P.z]
          for (const part of wild.parts) {
            if (part.head) cells.add(part.t, M, coat[part.c], [4, ph, wild.nod, 0], neck, lateral, ALL_SEASONS)
            else cells.add(part.t, M, coat[part.c], STILL, P, Z3, ALL_SEASONS)
          }
          placed++
        }
        if (placed) {
          stats.herds++
          stats.animals += placed
          if (first) stats.herdsAt.push({ animal, x: first[0], y: first[1], z: first[2] })
        }
        continue
      }
      const deer = code === GROUND_CODE.grass && off < 85 && deerHabitat(zone, alt, x, z,
        (px, pz) => data.groundAt(px, pz) === GROUND_CODE.wood)
      const herd: Herd = animal
      const mask = herdMask(herd, zone)
      const coats = COATS[zone] ?? DEFAULT_COATS
      const coat = coats[Math.floor(rnd() * coats.length)].map(C)
      const n = deer ? 2 : herd === 'sheep' ? 5 + Math.floor(rnd() * 7) : 3 + Math.floor(rnd() * 5)
      const heading = rnd() * Math.PI * 2
      let placed = 0
      for (let k = 0; k < n * 3 && placed < n; k++) {
        const ax = x + (rnd() - 0.5) * (herd === 'sheep' ? 18 : 26)
        const az = z + (rnd() - 0.5) * (herd === 'sheep' ? 18 : 26)
        const c2 = data.groundAt(ax, az)
        if (c2 === GROUND_CODE.water || c2 === GROUND_CODE.wood || c2 === BUILDING_CODE || c2 === GROUND_CODE.rock) continue
        if (index.distanceToLine(ax, az, 20).d < 14 || ctx.nearRoad(ax, az) || ctx.blocked?.(ax, az, 1.2, 2) || !offHouse(ax, az, 3)) continue
        const yaw = heading + (rnd() - 0.5) * 1.4
        P.set(ax, groundY(ax, az) - 0.05, az)
        const M = place(P, yaw, 0.9 + rnd() * 0.2)
        const ph = rnd() * 60
        const lateral = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion().setFromAxisAngle(UP, yaw))
        if (deer) {
          if (c2 !== GROUND_CODE.grass || !slopeOk(ax, az, .15) || !ctx.owns(ax, az)) continue
          addDeer(cells, placed > 0, M, P, lateral, ph)
        } else if (index.distanceToLine(ax, az, 100).d < 85 && !ctx.blocked?.(ax, az, 2, 2)) {
          addLivestock(cells, herd, M, P, lateral, ph, mask, coat)
          if (herd === 'sheep') rnd() // preserve the next placement's seed
        } else if (herd === 'cow') {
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
        stats.herdsAt.push({ animal: deer ? 'roe' : herd, x, y, z })
      }
    }
  }

  // ---------- flocks circling over the land ----------
  {
    const every = 2200 / ld
    for (let s = s0 + every * 0.5; s < s1 && stats.flocks < caps.flocks; s += every * (0.7 + rnd() * 0.6)) {
      const side = rnd() < 0.5 ? -1 : 1
      const off = 40 + rnd() * 180
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s)
      const cx = p.x - tz * off * side
      const cz = p.z + tx * off * side
      if (!ctx.owns(cx, cz)) continue
      const centre = new THREE.Vector3(cx, groundY(cx, cz) + 28 + rnd() * 40, cz)
      const kind = flightHabitat(centre, groundY, data.groundAt(cx, cz) === GROUND_CODE.water, track.baseAlt)
      const speed = (0.22 + rnd() * 0.22) * (rnd() < 0.5 ? -1 : 1)
      const n = 5 + Math.floor(rnd() * 5)
      const dark = C(rnd() < 0.7 ? '#2f3238' : '#5a4a3e')
      for (let k = 0; k < n; k++) {
        const r = 10 + rnd() * 22
        const a = rnd() * Math.PI * 2
        const pos = new THREE.Vector3(cx + Math.cos(a) * r, centre.y + (rnd() - 0.5) * 6, cz + Math.sin(a) * r)
        // Facing along the circle (velocity = up x rel, signed by the turn)
        const rx = pos.x - cx
        const rz = pos.z - cz
        const sg = Math.sign(speed)
        const size = 1.2 + rnd() * .5
        const ph = rnd() * 10
        // Consume the same random samples so the village beyond stays put.
        if (kind) {
          if (k < (kind === 'raptor' ? 1 : 3)) addSoaringBird(cells, kind, pos, centre, speed, ph)
          continue
        }
        const M = place(pos, yawOf(rz * sg, -rx * sg), size)
        cells.add(BIRD.body, M, dark, [6, ph, speed, 0], centre, Z3, ALL_SEASONS)
        cells.add(BIRD.wingL, M, dark, [6, ph, speed, 0], centre, UP, ALL_SEASONS)
        cells.add(BIRD.wingR, M, dark, [6, ph, speed, 0], centre, UP, ALL_SEASONS)
      }
      stats.flocks++
    }
  }

  // ---------- the houses near the road: smoke, birds on the ridge, laundry ----------
  let hn = 0
  for (const h of input.houses) {
    if (pause(++hn, 40)) yield
    const hr = seeded(Math.round(h.rect.cx * 37 + h.rect.cz * 11))
    hr()
    if (h.chimney && stats.smokes < caps.smokes) {
      const mask = smokeMask(hr())
      if (mask) {
        const top = new THREE.Vector3(...h.chimney)
        const period = 6 + hr() * 2
        const ph = hr() * 50
        const grey = C(hr() < 0.5 ? '#ececee' : '#dedfe3')
        for (let k = 0; k < 5; k++) cells.add(PUFF, new THREE.Matrix4().makeTranslation(top.x, top.y, top.z), grey, [5, ph + (k * period) / 5, 6.5, period], top, Z3, mask)
        stats.smokes++
      }
    }
    if (h.ridge && h.d < 220 && stats.perched < caps.perched && hr() < 0.06) {
      const [a, b] = h.ridge
      const n = 2 + Math.floor(hr() * 2)
      const yaw = yawOf(b[0] - a[0], b[2] - a[2]) + (hr() < 0.5 ? Math.PI / 2 : -Math.PI / 2)
      for (let k = 0; k < n; k++) {
        const u = 0.15 + hr() * 0.7
        const pos = new THREE.Vector3(a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + 0.02, a[2] + (b[2] - a[2]) * u)
        const M = place(pos, yaw + (hr() - 0.5) * 0.8)
        const ink = C('#2b2d33')
        cells.add(PERCH.body, M, ink, STILL, pos, Z3, ALL_SEASONS)
        cells.add(PERCH.head, M, ink, STILL, pos, Z3, ALL_SEASONS)
      }
      stats.perched++
    }
    if ((h.zone === 'provence' || h.zone === 'spain-med') && h.d < 160 && stats.laundry < caps.laundry && hr() < 0.2) {
      // Behind the house, away from our road: two posts and a line along the house
      const n = index.nearest(h.rect.cx, h.rect.cz, 400)
      if (n.i < 0) continue
      let ax = h.rect.cx - track.x[n.i]
      let az = h.rect.cz - track.z[n.i]
      const L = Math.hypot(ax, az) || 1
      ax /= L
      az /= L
      const back = Math.max(h.rect.w, h.rect.d) / 2 + 2.5
      const cx = h.rect.cx + ax * back
      const cz = h.rect.cz + az * back
      const lx = -az
      const lz = ax
      const ends = [[cx - lx * 2, cz - lz * 2], [cx + lx * 2, cz + lz * 2]]
      if (ends.some(([x, z]) => !offHouse(x, z, -0.5) || data.groundAt(x, z) === GROUND_CODE.water || ctx.nearRoad(x, z) || ctx.blocked?.(x, z, 0.5, 2.5) || index.distanceToLine(x, z, 20).d < 8)) continue
      addLaundry(cells, cx, cz, lx, lz, ax, az, Math.min(groundY(ends[0][0], ends[0][1]), groundY(ends[1][0], ends[1][1])), hr)
      stats.laundry++
    }
  }

  // ---------- flags: on churches and on the town hall (the biggest building by the place's point) ----------
  {
    const flagAt = (rect: Rect) => {
      if (stats.flags >= caps.flags) return
      const n = index.nearest(rect.cx, rect.cz, 600)
      if (n.i < 0) return
      // Out of the building toward our road, until clear of its walls
      let dx = track.x[n.i] - rect.cx
      let dz = track.z[n.i] - rect.cz
      const L = Math.hypot(dx, dz) || 1
      dx /= L
      dz /= L
      let x = rect.cx
      let z = rect.cz
      for (let k = 0; k < 80; k++) {
        const lu = (x - rect.cx) * rect.ux + (z - rect.cz) * rect.uz
        const lv = -(x - rect.cx) * rect.uz + (z - rect.cz) * rect.ux
        if (Math.abs(lu) > rect.w / 2 + 1.8 || Math.abs(lv) > rect.d / 2 + 1.8) break
        x += dx * 0.5
        z += dz * 0.5
      }
      if (index.distanceToLine(x, z, 20).d < 5.5 || ctx.nearRoad(x, z) || ctx.blocked?.(x, z, 1, 2) || data.groundAt(x, z) === GROUND_CODE.water) return
      const [lng, lat] = data.proj.toLngLat(x, z)
      const stripes = FLAGS[countryOf(lng, lat)]
      if (!stripes) return
      addFlag(cells, new THREE.Vector3(x, groundY(x, z), z), stripes)
      stats.flags++
      stats.where.push(`flag ${kmOf(x, z)}`)
    }
    yield
    for (const ch of input.churches) {
      flagAt(ch.rect)
      if (ch.dials) townClock(cells, ch.dials)
    }
    for (const pl of data.places) {
      if (pl.cls === 'hamlet' || field.at(pl.x, pl.z) > 500 || !ctx.owns(pl.x, pl.z)) continue
      let best: HouseSite | null = null
      for (const h of input.houses) {
        if (Math.abs(h.rect.cx - pl.x) > 160 || Math.abs(h.rect.cz - pl.z) > 160 || h.d > 200) continue
        if (!best || h.rect.w * h.rect.d > best.rect.w * best.rect.d) best = h
      }
      if (best) flagAt(best.rect)
    }
  }

  // ---------- villages: walkers on the verges, café terraces ----------
  yield
  for (const run of input.runs) {
    yield
    for (let s = Math.max(run.s0, s0); s < Math.min(run.s1, s1) && stats.walkers < caps.walkers; s += 32) {
      for (const side of [-1, 1]) {
        if (rnd() > 0.3) continue
        const p = trackAt(track, s)
        const [tx, tz] = tangentAt(track, s, 8)
        const off = VERGE_MIN_M + 0.3 + rnd() * 1.2
        const x = p.x - tz * off * side
        const z = p.z + tx * off * side
        const len = 5 + rnd() * 4
        const ex = x + tx * len
        const ez = z + tz * len
        const ok = ctx.owns(x, z) && [[x, z], [(x + ex) / 2, (z + ez) / 2], [ex, ez]].every(([qx, qz]) => index.distanceToLine(qx, qz, 20).d >= VERGE_MIN_M && !ctx.blocked?.(qx, qz, 0.5, 2) && offHouse(qx, qz, -0.5) && data.groundAt(qx, qz) !== GROUND_CODE.water)
        if (!ok) continue
        const y0 = groundY(x, z)
        const y1 = groundY(ex, ez)
        if (Math.abs(y1 - y0) > 0.4) continue
        P.set(x, (y0 + y1) / 2 - 0.03, z)
        person(P.clone(), tx, tz, ALL_SEASONS, { walk: { x: tx, z: tz, len, speed: 0.9 + rnd() * 0.5 } })
        stats.walkers++
      }
    }
    // Terraces: tables with parasols and people, beside the street (never in winter)
    // A run across a chunk join: each chunk its own part
    const r0 = Math.max(run.s0, s0)
    const r1 = Math.min(run.s1, s1)
    if (r1 <= r0) continue
    const want = Math.min(ld >= 1.5 ? 2 : 1, Math.floor((r1 - r0) / 250) + 1)
    let done = 0
    for (let tries = 0; tries < 14 && done < want && stats.terraces < caps.terraces; tries++) {
      const s = r0 + rnd() * (r1 - r0)
      const side = rnd() < 0.5 ? -1 : 1
      const p = trackAt(track, s)
      const [tx, tz] = tangentAt(track, s, 8)
      const rx = -tz * side
      const rz = tx * side
      const off = 6.4 + rnd() * 1.6
      const spots = [-2.5, 0, 2.5].map((u) => [p.x + rx * off + tx * u, p.z + rz * off + tz * u])
      const offProp = (x: number, z: number, r: number) => !ctx.occupied?.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + r)
      const ok = ctx.owns(spots[1][0], spots[1][1]) && spots.every(([x, z]) => index.distanceToLine(x, z, 20).d >= 5.6 && offHouse(x, z, -1) && offProp(x, z, 1.2) && !ctx.nearRoad(x, z) && !ctx.blocked?.(x, z, 0.8, 2) && data.groundAt(x, z) !== GROUND_CODE.water && slopeOk(x, z, 0.12))
      if (!ok) continue
      addTerrace(cells, spots.map(([x, z]) => new THREE.Vector3(x, groundY(x, z), z)), tx, tz, rnd)
      for (const [x, z] of spots) ctx.occupied?.push({ x, z, r: 2.0 })
      done++
      stats.terraces++
      stats.where.push(`terrace ${kmOf(spots[1][0], spots[1][1])}`)
    }
  }

  // ---------- spectators on the last stretch of each climb, waving ----------
  {
    // The route's climbs (the whole profile), the spectators on this build's stretch of them
    const summits = (ctx.summits ?? climbSummits(track.s, track.y, track.n)).filter((x) => x.s >= s0 && x.s - SPECTATOR_RUN_M < s1)
    stats.summits = summits.map((x) => `km ${(x.s / 1000).toFixed(2)} +${Math.round(x.rise)} m`)
    for (const top of summits) {
      yield
      // Whole 22 m steps back from the top: the same spots whichever chunk builds them
      for (let s = Math.max(0, top.s - SPECTATOR_RUN_M); s <= top.s && stats.spectators < caps.spectators; s += 22) {
        if (!inRange(s)) continue
        for (const side of [-1, 1]) {
          if (rnd() > spectatorOdds(top.s - s)) continue
          const p = trackAt(track, s)
          const [tx, tz] = tangentAt(track, s, 8)
          const n = 1 + Math.floor(rnd() * 3)
          for (let k = 0; k < n && stats.spectators < caps.spectators; k++) {
            const off = VERGE_MIN_M + 0.2 + rnd() * 1.8
            const along = (rnd() - 0.5) * 6
            const x = p.x - tz * off * side + tx * along
            const z = p.z + tx * off * side + tz * along
            const code = data.groundAt(x, z)
            const hitProp = ctx.occupied?.some((o) => Math.hypot(o.x - x, o.z - z) < o.r + 0.7)
            if (!ctx.owns(x, z) || hitProp || code === GROUND_CODE.water || code === BUILDING_CODE || index.distanceToLine(x, z, 20).d < VERGE_MIN_M || ctx.blocked?.(x, z, 0.6, 2) || !offHouse(x, z) || !slopeOk(x, z, 0.6)) continue
            P.set(x, groundY(x, z) - 0.03, z)
            ctx.occupied?.push({ x, z, r: 1.0 })
            // Facing the road (toward our line), a little turned toward the riders coming up
            const fx = tz * side - tx * 0.4
            const fz = -tx * side - tz * 0.4
            const mask = rnd() < 0.45 ? ALL_SEASONS : NO_WINTER
            person(P.clone(), fx, fz, mask, { wave: rnd() < 0.6 ? 2.0 + rnd() * 0.7 : 0 })
            stats.spectators++
          }
        }
      }
    }
  }

  const mat = ctx.own(lifeMaterial(ctx.toon))
  yield
  yield* cells.buildSteps(ctx, mat, 650 * geo.drawDistance, stats.chunks)
  stats.cells = stats.chunks.length
  stats.tris = Math.round(cells.tris)
  return stats
}

// ---------- traffic: cyclists on our road, cars on the side roads ----------

const KITS = ['#2a6fdb', '#f2c12e', '#1f9e5a', '#f4f4f4', '#222831', '#ef6c1a', '#3fb8c9', '#c62828', '#6a4fa0', '#9bc53d', '#0d3b66', '#ffd166'].map(C)
const CAR_COLOURS = ['#f2f2f2', '#b9bec6', '#4a4f57', '#1f3a68', '#8a1f1f', '#2f5d3a', '#d8cfb8', '#26282c', '#6d8fb3'].map(C)

/** Merge (template, colour) parts into one vertex-coloured geometry */
function merged(parts: Array<[Tpl, string]>): THREE.BufferGeometry {
  const p: number[] = []
  const c: number[] = []
  for (const [t, hex] of parts) {
    const col = C(hex)
    for (let i = 0; i < t.length; i += 3) {
      p.push(t[i], t[i + 1], t[i + 2])
      c.push(col.r, col.g, col.b)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  g.computeVertexNormals()
  return g
}

const poseT = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) =>
  tpl(geo, new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz)))
/** A sculpted European touring hatchback / estate (~180 tris), facing +x, wheels on y = 0: pure #ffffff body panels take CAR_COLOURS, #f3f0e0 & #a8322c tag night lamps */
function carGeometry(): THREE.BufferGeometry {
  const glass = '#242e3b'
  const trim = '#252930'
  const rail = '#3b414b'
  const alloy = '#c4c9d1'
  const parts: Array<[Tpl, string]> = [
    // Main sculpted lower body, sloped bonnet, front nose fascia & rear hatchback quarter
    [box(3.55, 0.56, 1.74, -0.1, 0.62, 0), '#ffffff'],
    [tpl(new THREE.BoxGeometry(1.18, 0.36, 1.68), at(1.36, 0.74, 0, 1, 1, 1, -0.14)), '#ffffff'],
    [box(0.42, 0.42, 1.7, 1.78, 0.56, 0), '#ffffff'],
    [box(2.55, 0.24, 1.7, -0.58, 0.96, 0), '#ffffff'],
    // Lower dark rocker sills, front radiator grille & front/rear bumper valances
    [box(3.75, 0.12, 1.68, 0, 0.32, 0), trim],
    [box(0.12, 0.2, 1.72, 1.97, 0.42, 0), trim],
    [box(0.08, 0.22, 0.86, 1.98, 0.62, 0), trim],
    [box(0.14, 0.2, 1.72, -1.94, 0.44, 0), trim],
    // Sloped greenhouse cabin: raked windscreen, side window band, angled rear hatch glass & floating roof crown
    [box(1.75, 0.5, 1.54, -0.34, 1.3, 0), glass],
    [tpl(new THREE.BoxGeometry(0.76, 0.48, 1.5), at(0.62, 1.24, 0, 1, 1, 1, -0.52)), glass],
    [tpl(new THREE.BoxGeometry(0.64, 0.48, 1.48), at(-1.32, 1.24, 0, 1, 1, 1, 0.48)), glass],
    [box(1.96, 0.08, 1.52, -0.36, 1.58, 0), '#ffffff'],
    [tpl(new THREE.BoxGeometry(0.32, 0.06, 1.48), at(-1.42, 1.57, 0, 1, 1, 1, 0.08)), '#ffffff'],
    // Touring roof rails & wing mirrors
    [box(1.72, 0.045, 0.05, -0.38, 1.64, 0.62), rail],
    [box(1.72, 0.045, 0.05, -0.38, 1.64, -0.62), rail],
    [box(0.14, 0.1, 0.18, 0.56, 1.06, 0.93), '#ffffff'],
    [box(0.14, 0.1, 0.18, 0.56, 1.06, -0.93), '#ffffff'],
    // Headlamps (#f3f0e0 -> aLamp = 1) and wraparound tail lamps (#a8322c -> aLamp = 2)
    [tpl(new THREE.BoxGeometry(0.1, 0.15, 0.36), at(1.96, 0.72, 0.62, 1, 1, 1, -0.1)), '#f3f0e0'],
    [tpl(new THREE.BoxGeometry(0.1, 0.15, 0.36), at(1.96, 0.72, -0.62, 1, 1, 1, -0.1)), '#f3f0e0'],
    [box(0.09, 0.16, 0.38, -1.91, 0.86, 0.61), '#a8322c'],
    [box(0.09, 0.16, 0.38, -1.91, 0.86, -0.61), '#a8322c'],
  ]
  for (const [x, z] of [[1.24, 0.81], [1.24, -0.81], [-1.24, 0.81], [-1.24, -0.81]]) {
    const outZ = z + Math.sign(z) * 0.116
    parts.push(
      [poseT(new THREE.CylinderGeometry(0.32, 0.32, 0.23, 7), x, 0.32, z, Math.PI / 2, 0, 0), '#1d1f24'],
      [poseT(new THREE.CircleGeometry(0.19, 6), x, 0.32, outZ, 0, z > 0 ? 0 : Math.PI, 0), alloy],
    )
  }
  return merged(parts)
}

/** A side road's car run, worked out once per road (a chunk build does it in its slices: a chunk coming live costs no frame) */
const RUNS = new WeakMap<SideRoad, CarRun | null>()
export function carRunOf(r: SideRoad, index: RouteIndex): CarRun | null {
  if (r.bridge || !CAR_CLASSES.has(r.cls)) return null
  let run = RUNS.get(r)
  if (run === undefined) RUNS.set(r, (run = carRun(0, r.track, r.spec.half, (x, z) => index.distanceToLine(x, z, 40).d)))
  return run
}
const CAR_CLASSES = new Set(['primary', 'secondary', 'tertiary', 'minor'])

/**
 * The parts and helpers the streaming world's cell life (components/world-v2/cell-life.ts) reuses: the same animals,
 * people, birds and smoke as buildLifeSteps, the same material and the same car body
 */
export const LIFE_KIT = {
  LifeCells, lifeMaterial, addLivestock, addDeer, addGrove, addVerge, place, yawOf, tpl, at, box, C, STILL,
  PERSON, SHOULDER_R, SEATED, SHIRTS, TROUSERS, SKINS, COW, COW_NECK, SHEEP, SHEEP_NECK, WILD, COATS, DEFAULT_COATS,
  flightHabitat, addSoaringBird, BIRD, PERCH, PUFF, POLE, PARASOLS, carGeometry, CAR_COLOURS,
  // The ambient cyclists' kit colours and the merge helper (world-v2/cyclists.ts)
  townClock, KITS, poseT, merged, FLAGS, LAUNDRY, addFlag, addTerrace, addLaundry,
} as const
