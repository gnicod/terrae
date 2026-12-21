// World v2 F1 verge kit, the meshes (spec: .claude/council/indoor/world-v2-fullness.md F1). Seven hand-made shapes in a flat-shaded
// Lambert vertex-colour material, no textures: three boulders (12, 15, 18 triangles) with an 8-triangle twin, three scrub domes (25, 30,
// 40) with a 12-triangle twin and one stone-line chunk (6 triangles, 2 m) with a 2-triangle twin. The objects of a 160 m sector are
// merged into ONE mesh (one call per drawn sector): every object carries its full mesh and its low twin, and the fragment shader draws one
// of them by the distance to the object's centre, with a 10 m screen-door at each end (full 0-60 m, twin 60-150 m, nothing past 150 m), so
// nothing pops and nothing swims. The Painted Facets rules hold: flat colour per face, visible facets, matte, the air fog and wrap ramp.
import { snowy } from '../shared-scene/gouache'
import { snowCaps } from './weather-v2'
import * as THREE from 'three'
import { stepLabel, type Steps } from '../shared/steps'
import { boxDist } from '../v2/cell-cover'
import {
  jitterK, KIT_FADE_M, KIT_FULL_M, KIT_REACH_M, KIT_SECTOR_M, rowOf, toneHex,
  type KitItem, type KitShape,
} from '../v2/verge-kit'
import type { BiomeId } from '../shared/biome-palette'
import type { GroundLookHandle } from './ground-look'
import { wrapRamp } from './gouache-air'
import { engineDebug } from '../engine/debug'

/** ?w3dverge=off with the dev hooks (w3ddev, or a dev build): today's verge, no kit, the old flowers */
export function vergeOff(): boolean {
  return engineDebug().vergeOff
}

// ---------- the shapes ----------

interface Shape {
  /** Non-indexed positions, 3 per vertex; unit height 1 */
  pos: Float32Array
  tris: number
}

/** A lumpy gouache lathe: rings of (height, radius) around y with an angular twist between rings so facets read as chiseled planes */
function lathe(n: number, rings: ReadonlyArray<[number, number]>, apexY: number, seed: number, lump: number, twist = 0.22, bottom = false): Shape {
  let a = seed >>> 0
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const R: number[][][] = rings.map(([y, r], ri) =>
    Array.from({ length: n }, (_, i) => {
      const ang = ((i + ri * twist + (rnd() - 0.5) * 0.36) / n) * Math.PI * 2
      const rr = r * (1 + (rnd() - 0.5) * lump)
      return [Math.cos(ang) * rr, y * (1 + (rnd() - 0.5) * lump * 0.42), Math.sin(ang) * rr]
    }),
  )
  const apex = [(rnd() - 0.5) * 0.14, apexY, (rnd() - 0.5) * 0.14]
  const v: number[] = []
  const tri = (p: number[], q: number[], r: number[]) => v.push(...p, ...q, ...r)
  for (let k = 0; k + 1 < R.length; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      tri(R[k][i], R[k + 1][i], R[k + 1][j])
      tri(R[k][i], R[k + 1][j], R[k][j])
    }
  }
  const top = R[R.length - 1]
  for (let i = 0; i < n; i++) tri(top[i], apex, top[(i + 1) % n])
  if (bottom) {
    const b = [0, rings[0][0] - 0.0001, 0]
    for (let i = 0; i < n; i++) tri(R[0][(i + 1) % n], b, R[0][i])
  }
  return { pos: Float32Array.from(v), tris: v.length / 9 }
}

/** Three distinct chiseled dry-stone kerb variants along z (~2 m), 6 triangles each */
function stoneChunk(variant = 0): Shape {
  const v: number[] = []
  const slab = (z0: number, z1: number, w: number, h: number, lean: number, tilt = 0.78) => {
    const mid = (z0 + z1) / 2 + lean * 0.5
    const a = [-w, 0, z0], b = [w, 0, z0 + lean], c = [w * 0.68, h, mid], d = [-w * 0.72, h * tilt, z1]
    v.push(...a, ...b, ...c, ...a, ...c, ...d)
  }
  if (variant === 0) {
    slab(-1.02, -0.34, 0.29, 1.0, 0.06, 0.82)
    slab(-0.28, 0.46, 0.35, 0.84, -0.07, 0.76)
    slab(0.5, 1.02, 0.27, 0.96, 0.05, 0.8)
  } else if (variant === 1) {
    slab(-1.0, -0.22, 0.34, 0.92, -0.05, 0.85)
    slab(-0.18, 0.38, 0.26, 1.04, 0.07, 0.74)
    slab(0.42, 1.02, 0.31, 0.82, -0.04, 0.8)
  } else {
    slab(-1.02, -0.42, 0.25, 0.86, 0.05, 0.78)
    slab(-0.36, 0.36, 0.36, 1.02, -0.06, 0.84)
    slab(0.4, 1.0, 0.29, 0.9, 0.06, 0.75)
  }
  return { pos: Float32Array.from(v), tris: v.length / 9 }
}

/** A flat quad of the stone chunk's low twin */
function stoneLow(): Shape {
  const w = 0.3
  return { pos: Float32Array.from([-w, 0, -1, w, 0, -1, w * 0.7, 0.9, 1, -w, 0, -1, w * 0.7, 0.9, 1, -w * 0.7, 0.8, 1]), tris: 2 }
}

/** The boulder's 8-triangle twin: a ring of 4 at mid height, an apex and a foot */
function octahedron(): Shape {
  const mid = (a: number) => [Math.cos(a) * 0.8, 0.4, Math.sin(a) * 0.8]
  const m = [mid(0.4), mid(0.4 + Math.PI / 2), mid(0.4 + Math.PI), mid(0.4 + (3 * Math.PI) / 2)]
  const top = [0, 1, 0]
  const foot = [0, 0, 0]
  const v: number[] = []
  for (let i = 0; i < 4; i++) v.push(...m[i], ...top, ...m[(i + 1) % 4], ...m[(i + 1) % 4], ...foot, ...m[i])
  return { pos: Float32Array.from(v), tris: 8 }
}

const SHAPES: Record<KitShape, { full: Shape[]; low: Shape }> = {
  boulder: {
    full: [
      lathe(4, [[0, 0.84], [0.58, 0.6]], 1, 11, 0.42, 0.32),
      lathe(5, [[0, 0.82], [0.52, 0.66]], 0.96, 23, 0.45, 0.28),
      lathe(6, [[0, 0.84], [0.56, 0.64]], 1, 37, 0.44, 0.26),
    ],
    low: octahedron(),
  },
  dome: {
    full: [
      lathe(5, [[0, 0.72], [0.46, 0.76], [0.88, 0.36]], 1.02, 41, 0.32, 0.34),
      lathe(6, [[0, 0.74], [0.44, 0.78], [0.86, 0.34]], 1, 53, 0.32, 0.3),
      lathe(8, [[0, 0.76], [0.45, 0.8], [0.88, 0.34]], 1.02, 67, 0.3, 0.25),
    ],
    low: lathe(4, [[0, 0.78], [0.62, 0.55]], 1, 7, 0.2, 0.25),
  },
  stone: { full: [stoneChunk(0), stoneChunk(1), stoneChunk(2)], low: stoneLow() },
}
/** Hand-checked triangle counts (the ledger and the tests read lib KIT_TRIS) */
export function kitShapeTris(shape: KitShape, variant: number, low: boolean): number {
  return low ? SHAPES[shape].low.tris : SHAPES[shape].full[variant].tris
}
export function kitBytes(): number {
  let n = 0
  for (const s of Object.values(SHAPES)) {
    for (const f of s.full) n += f.pos.byteLength
    n += s.low.pos.byteLength
  }
  return n
}

// ---------- the material ----------

/** Flat-shaded Lambert with the vertex colour, the wrap ramp, and the distance screen-door between the two meshes of an object */
export function createKitMat(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide })
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute vec4 aKit;\nvarying vec2 vKit;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n{ vec3 kw = (modelMatrix * vec4(aKit.xyz, 1.0)).xyz; vKit = vec2(distance(kw.xz, cameraPosition.xz), aKit.w); }',
    )
    const f = KIT_FADE_M.toFixed(1)
    const full = KIT_FULL_M.toFixed(1)
    const reach = KIT_REACH_M.toFixed(1)
    sh.fragmentShader = 'varying vec2 vKit;\n' + sh.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      '#include <clipping_planes_fragment>\n{ float kn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));\n' +
      `float kFull = 1.0 - smoothstep(${full} - ${f}, ${full}, vKit.x);\n` +
      `float kOut = 1.0 - smoothstep(${reach} - ${f}, ${reach}, vKit.x);\n` +
      'bool keep = vKit.y < 0.5 ? kn < kFull : (kn >= kFull && (kn - kFull) < (1.0 - kFull) * kOut);\n' +
      'if (!keep) discard; }',
    )
  }
  m.customProgramCacheKey = () => prevKey + '-vergekit'
  m.userData.shared = true
  // S6: snow caps on the up-facing facets of shrubs and stones (no snow line here: caps alone)
  const caps = snowCaps('only')
  return wrapRamp(caps ? snowy(m, 0.32, caps) : m)
}

// ---------- a sector ----------

export interface KitSector {
  mesh: THREE.Mesh
  items: KitItem[]
  /** First vertex of each item's block: the full mesh, then the low twin */
  start: number[]
  box: [number, number, number, number]
  cx: number
  cz: number
  tris: number
}

export interface KitBuild {
  group: THREE.Group
  sectors: KitSector[]
  /** Triangles laid (full + twin of every object) */
  laid: number
  repaint(look: GroundLookHandle | undefined): Steps<void>
  /** Camera moved: shows the sectors in reach */
  lod(camX: number, camZ: number): number
}

const C = new THREE.Color()
const BASE = new THREE.Color()

/** The colour of an item's face f: the tone of the biome at the item, value jitter, +-3 % tone per face (flat facets) */
function paintItem(item: KitItem, id: BiomeId | null, col: Float32Array, v0: number, nv: number): void {
  C.set(toneHex(item.tone, rowOf(id), item.k))
  BASE.copy(C).multiplyScalar(jitterK(item.jit))
  for (let f = 0; f * 3 < nv; f++) {
    const tone = 1 + (((Math.sin((item.x + f * 7.3) * 12.9898 + item.z * 78.233) * 43758.5453) % 1 + 1) % 1 - 0.5) * 0.06
    for (let k = 0; k < 3; k++) {
      const o = (v0 + f * 3 + k) * 3
      col[o] = BASE.r * tone
      col[o + 1] = BASE.g * tone
      col[o + 2] = BASE.b * tone
    }
  }
}

/** The biome id an item takes its colours from at its place: the top biome, or the second by the draw that placed it */
function biomeOfItem(look: GroundLookHandle | undefined, it: KitItem): BiomeId | null {
  if (!look) return null
  const m = look.mixAt(it.x, it.z)
  return m.b && it.pick < m.t ? m.b : m.a
}

/** Merge items into one mesh per sector. Items must be laid already (lib planVerge) */
export function* buildKit(items: KitItem[], mat: THREE.Material, look: GroundLookHandle | undefined): Steps<KitBuild> {
  stepLabel.now = 'kit build'
  const group = new THREE.Group()
  group.name = 'verge kit'
  const sectors: KitSector[] = []
  const by = new Map<string, KitItem[]>()
  for (const it of items) {
    const key = `${it.run}:${Math.floor(it.s / KIT_SECTOR_M)}`
    let l = by.get(key)
    if (!l) by.set(key, (l = []))
    l.push(it)
  }
  let laid = 0
  let mark = performance.now()
  for (const list of by.values()) {
    let nv = 0
    for (const it of list) nv += (SHAPES[it.shape].full[it.variant].tris + SHAPES[it.shape].low.tris) * 3
    const pos = new Float32Array(nv * 3)
    const col = new Float32Array(nv * 3)
    const kit = new Float32Array(nv * 4)
    const start: number[] = []
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    let v = 0
    let tris = 0
    for (const it of list) {
      start.push(v)
      const cos = Math.cos(it.yaw)
      const sin = Math.sin(it.yaw)
      const id = biomeOfItem(look, it)
      for (let lowTwin = 0; lowTwin < 2; lowTwin++) {
        const sh = lowTwin ? SHAPES[it.shape].low : SHAPES[it.shape].full[it.variant]
        const n = sh.pos.length / 3
        for (let i = 0; i < n; i++) {
          // Stones are 2 m long in z at unit scale and 0.3 m wide: scale them by their height, 0.3 m = 1 m of mesh x
          const px = sh.pos[3 * i] * it.sx
          const py = sh.pos[3 * i + 1] * it.sy
          const pz = sh.pos[3 * i + 2] * it.sz
          pos[3 * (v + i)] = it.x + px * cos + pz * sin
          pos[3 * (v + i) + 1] = it.y + py
          pos[3 * (v + i) + 2] = it.z - px * sin + pz * cos
          kit[4 * (v + i)] = it.x
          kit[4 * (v + i) + 1] = it.y
          kit[4 * (v + i) + 2] = it.z
          kit[4 * (v + i) + 3] = lowTwin
        }
        paintItem(it, id, col, v, n)
        v += n
        tris += n / 3
      }
      x0 = Math.min(x0, it.x); x1 = Math.max(x1, it.x); z0 = Math.min(z0, it.z); z1 = Math.max(z1, it.z)
      if (performance.now() - mark > 1.5) {
        yield
        mark = performance.now()
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.setAttribute('aKit', new THREE.BufferAttribute(kit, 4))
    g.computeVertexNormals()
    g.computeBoundingSphere()
    const mesh = new THREE.Mesh(g, mat)
    mesh.userData.kind = 'verge'
    mesh.userData.hide = 'verge'
    mesh.userData.caster = false
    mesh.castShadow = false
    mesh.receiveShadow = false
    mesh.visible = false
    group.add(mesh)
    sectors.push({ mesh, items: list, start, box: [x0, x1, z0, z1], cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, tris })
    laid += tris
  }
  return {
    group,
    sectors,
    laid,
    *repaint(lk) {
      if (!lk) return
      let t = performance.now()
      for (const sec of sectors) {
        const col = sec.mesh.geometry.getAttribute('color') as THREE.BufferAttribute
        sec.items.forEach((it, i) => {
          const id = biomeOfItem(lk, it)
          const n = (SHAPES[it.shape].full[it.variant].tris + SHAPES[it.shape].low.tris) * 3
          paintItem(it, id, col.array as Float32Array, sec.start[i], SHAPES[it.shape].full[it.variant].tris * 3)
          paintItem(it, id, col.array as Float32Array, sec.start[i] + SHAPES[it.shape].full[it.variant].tris * 3, n - SHAPES[it.shape].full[it.variant].tris * 3)
        })
        col.needsUpdate = true
        if (performance.now() - t > 4) {
          yield
          t = performance.now()
        }
      }
    },
    lod(camX, camZ) {
      let n = 0
      for (const sec of sectors) {
        const d = boxDist(sec.box[0], sec.box[1], sec.box[2], sec.box[3], camX, camZ)
        sec.mesh.visible = d < KIT_REACH_M
        if (sec.mesh.visible) n += sec.tris
      }
      return n
    },
  }
}
