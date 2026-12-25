// World v2 trees as meshes (job J11): a cell's tree sites (lib/world-v2/cell-flora.ts) as instanced trees and cards.
//
// Full trees: one InstancedMesh per species (at most MAX_SPECIES a cell; the rarer ones take the likeliest species of
// their leaf kind), the v1 species geometry and tree material (wind sway, snow on tiers, bare limbs by season), a
// per-instance colour from the season table and an aBare flag. Cards: all the cell's far trees as one static mesh,
// two crossed planes (two to four triangles a tree), vertex-coloured by the same table, so a wood on a far slope
// reads as a wood for 12 vertices a tree. Both repaint in pieces when the season or the ground grids change.
import { nightOff } from './night-flag'
import { snowCaps, weather2Off } from './weather-v2'
import * as THREE from 'three'
import { SPECIES, type Species } from '../shared/trees'
import { speciesGeometry, speciesGeometryLow } from '../shared-scene/tree-geometry'
import { bucketSectors, SECTOR_M } from '../v2/sectors'
import { FX, bareCrowns, bareDepth, lodFade, snowy, tintWhiteOnly, windy } from '../shared-scene/gouache'
import { pause, stepLabel, type Steps } from '../shared/steps'
import { crownLight, shadeAttribute } from './tree-light'
import { crownLightOn } from './l2-switches'
import { wrapRamp } from './gouache-air'
import { monthForPick, pickOf, SEASONS_ALL, treeLook, type Season, type SeasonLook, type TreeLook } from '../shared/season'
import { phenology } from '../shared/phenology'
import { MID_MONTH_DAY, phenoGroupOf, phenoTreeLook, type SeasonTreeLooks } from '../shared/tree-pheno'
import type { TreeSite } from '../v2/cell-flora'
import { canopyAtlas, canopyGeometry, hasCanopy } from './epic-canopy'
import { upNormals } from './gpu-compact'

/** Instanced meshes (draw calls) of full trees a cell may hold */
export const MAX_SPECIES = 4

export interface TreeMats {
  tree: THREE.Material
  /** The tree material with the near/far cross-fade (P16): the full trees of a cell, which carry aFade */
  treeLod: THREE.Material
  canopy?: THREE.MeshLambertMaterial
  canopyDepth?: THREE.MeshDepthMaterial
  depth: THREE.Material
  card: THREE.Material
  species(sp: Species): THREE.BufferGeometry
  /** The far geometry (J13b pass 3): drawn past LOD_NEAR_M from the rider */
  speciesLow(sp: Species): THREE.BufferGeometry
  dispose(): void
}

/** The materials and species geometries every cell shares (made once, their shaders compile at the first cell) */
export function createTreeMats(epic = false): TreeMats {
  // L2: the crown light (baked base-to-top shade, sun-side wrap, rim) on every tree material; ?w3dshade=off draws them as before
  const lit = <M extends THREE.Material>(m: M, mode: 'tree' | 'card' | 'plain' = 'tree'): M => (crownLightOn() ? wrapRamp(crownLight(m, mode), false) : m)
  const tree = lit(windy(snowy(bareCrowns(tintWhiteOnly(new THREE.MeshLambertMaterial({ vertexColors: true }))), 0.32, snowCaps()), 0.0011, 'tree'), 'plain')
  const foliage = (material: THREE.MeshLambertMaterial) =>
    lit(lodFade(windy(snowy(bareCrowns(tintWhiteOnly(material)), .32, snowCaps()), .0011, 'tree')))
  const treeLod = foliage(new THREE.MeshLambertMaterial({ vertexColors: true }))
  // One filtered lookup on the near canopy. Use the same pigment map as
  // v1 and keep the far cards and legacy comparison shaders untouched.
  if (!weather2Off() && !nightOff()) {
    for (const mat of [tree, treeLod]) {
      const previous = mat.onBeforeCompile
      const key = mat.customProgramCacheKey()
      mat.onBeforeCompile = (sh, renderer) => {
        previous.call(mat, sh, renderer)
        sh.uniforms.uLeafPaint = FX.texFoliage
        sh.vertexShader = 'varying vec3 vLeaf;\n' + sh.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvLeaf = vec3(position.xz * 0.22 + position.y * vec2(0.15, -0.09), max(aCrown, 0.0));',
        )
        sh.fragmentShader = 'uniform sampler2D uLeafPaint; varying vec3 vLeaf;\n' + sh.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec3 dye = texture2D(uLeafPaint, vLeaf.xy).rgb;
          float leafLight = smoothstep(0.38, 0.62, dye.r + (dye.g - 0.5) * 0.18);
          diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.83, 0.88, 0.96), vec3(1.34, 1.16, 0.88), leafLight), vLeaf.z);`,
        )
      }
      mat.customProgramCacheKey = () => key + '-leaf-paint'
    }
  }
  // Cutouts share one material between levels. The depth pass samples the
  // same mask and gust phase, so the gaps also break up the road shadow.
  const canopy = epic ? foliage(new THREE.MeshLambertMaterial({
    vertexColors: true, map: canopyAtlas(), alphaTest: .39, side: THREE.DoubleSide,
  })) : undefined
  if (canopy) {
    canopy.userData.shared = true
    const prior = canopy.onBeforeCompile
    const key = canopy.customProgramCacheKey()
    canopy.onBeforeCompile = (sh, renderer) => {
      prior.call(canopy, sh, renderer)
      // Sprays carry outward normals on both sides, like a volume of leaves.
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>',
        '#include <normal_fragment_begin>\nnormal *= faceDirection;')
      sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
        float leafLuma = dot(diffuseColor.rgb, vec3(.2126, .7152, .0722));
        diffuseColor.rgb = mix(diffuseColor.rgb, leafLuma * vec3(1.02, 1., .87), .17);`)
    }
    canopy.customProgramCacheKey = () => key + '-sprays'
  }
  const depth = bareDepth()
  const canopyDepth = canopy ? windy(bareDepth(), .0011, 'tree') : undefined
  if (canopyDepth) canopyDepth.userData.shared = true
  const card = lit(windy(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), 0.0011, 'card'), 'card')
  shapeTreeCards(card)
  for (const m of [tree, treeLod, depth, card]) m.userData.shared = true
  const geos = new Map<Species, THREE.BufferGeometry>()
  const lows = new Map<Species, THREE.BufferGeometry>()
  return {
    tree,
    treeLod,
    canopy,
    canopyDepth,
    depth,
    card,
    species: (sp) => {
      let g = geos.get(sp)
      if (!g) geos.set(sp, (g = canopy && hasCanopy(sp) ? canopyGeometry(sp) : speciesGeometry(sp)))
      return g
    },
    speciesLow: (sp) => {
      let g = lows.get(sp)
      if (!g) lows.set(sp, (g = canopy && hasCanopy(sp) ? canopyGeometry(sp, true) : speciesGeometryLow(sp, SPECIES[sp].needles)))
      return g
    },
    dispose: () => {
      tree.dispose()
      treeLod.dispose()
      canopy?.map?.dispose()
      canopy?.dispose()
      canopyDepth?.dispose()
      depth.dispose()
      card.dispose()
      for (const g of geos.values()) g.dispose()
      for (const g of lows.values()) g.dispose()
    },
  }
}

/** The colour of a tree now and whether it stands bare (leafless limbs) */
export type TreePaint = (t: TreeSite) => { c: THREE.Color; bare: number }

export interface CellTreesInfo {
  /** Full trees (each drawn at its full geometry within LOD_NEAR_M of the rider, at the far one beyond) */
  full: number
  cards: number
  /** Triangles with every full tree at its far geometry (what the cell draws away from the rider) */
  tris: number
  /** Triangles if every full tree were drawn at its full geometry */
  trisFull?: number
  calls: number
  species: Record<string, number>
}

export interface CellTrees {
  group: THREE.Group
  info: CellTreesInfo
  /** Rewrite the colours and bare flags (season, grids), in pieces */
  repaint(paint: TreePaint): Steps<void>
  /** J13b pass 3: the trees within LOD_NEAR_M of x z take their full geometry, the rest the far one; returns the full ones drawn */
  lod(x: number, z: number): number
  /** Around the clearance sweep: every full tree at its full geometry, then the dropped ones kept dropped through the LOD passes */
  sweepBegin(): void
  sweepEnd(): void
}

/**
 * The full trees' level of detail (J13b pass 3, the Zwift way: what is near is detailed, what is far is a silhouette), made
 * seamless in P16. A full tree is its species geometry (oak 220 triangles with the winter limbs) near the rider and the far
 * geometry of the SAME species (a decimated copy: same crown hull, height, trunk and colours; oak 38 triangles) beyond. There is no
 * swap: the share of the full geometry is a continuous function of the tree's distance, 1 inside R - LOD_FADE_M and 0 beyond R,
 * dithered pixel by pixel (lodFade, the far geometry takes the pixels the near one leaves), so a tree changes from one to the other
 * over LOD_FADE_M metres of the ride. R is LOD_NEAR_M, or less where a wood puts more than LOD_NEAR_CELL_MAX trees of the cell in
 * reach (the radius that holds exactly that many), and it moves by LOD_SLEW metres per metre ridden at most, so a tree entering the
 * cap never jumps. The far geometry is what lets the rider's road have v1's verge trees (15 within 60 m at Alpe km 9) in every cell
 */
export const LOD_NEAR_M = 150
export const LOD_FADE_M = 30
export const LOD_SLEW = 2
/** Full-geometry trees around the rider the world reserves triangles for (the ledger's world fixed) */
export const LOD_NEAR_RESERVE_TRIS = 16_000
/** FR1: the most full trees of one cell drawn at their full geometry (a wood has hundreds within LOD_NEAR_M; the rest wear the far one) */
export const LOD_NEAR_CELL_MAX = 80

/**
 * The radius of a cell's full-geometry trees at a rider position: LOD_NEAR_M, or the distance of the (cap+1)th nearest tree where
 * more than `cap` stand within LOD_NEAR_M (exactly `cap` trees are then nearer than it)
 */
export function nearRadius(dist: ArrayLike<number>, cap = LOD_NEAR_CELL_MAX): number {
  if (dist.length <= cap) return LOD_NEAR_M
  const within: number[] = []
  for (let i = 0; i < dist.length; i++) if (dist[i] <= LOD_NEAR_M) within.push(dist[i])
  if (within.length <= cap) return LOD_NEAR_M
  return within.sort((a, b) => a - b)[cap]
}

/** The species a cell draws: its MAX_SPECIES most numerous, the rest mapped to the most numerous of their leaf kind */
export function capSpecies(sites: readonly TreeSite[], max = MAX_SPECIES): Map<Species, Species> {
  const n = new Map<Species, number>()
  for (const t of sites) n.set(t.sp, (n.get(t.sp) ?? 0) + 1)
  const ranked = [...n.entries()].sort((a, b) => b[1] - a[1]).map(([sp]) => sp)
  const keep = ranked.slice(0, max)
  const map = new Map<Species, Species>()
  for (const sp of ranked) {
    if (keep.includes(sp)) {
      map.set(sp, sp)
      continue
    }
    const same = keep.find((k) => SPECIES[k].needles === SPECIES[sp].needles)
    map.set(sp, same ?? keep[0])
  }
  return map
}

/** What the painter reads of the ground look (GroundLookHandle satisfies it) */
export interface TreePaintLook {
  lookAt(x: number, z: number, se?: Season): SeasonLook
  readonly season: Season
  /** P12: the look cell's climate (a stable object per cell), null where phenology is out */
  climateAt?(x: number, z: number): { readonly info: { readonly tempC: ArrayLike<number> }; readonly lat: number } | null
  readonly baseAlt?: number
}

const PHENO_BAND_M = 25
/** P12: the phenology looks, per climate cell, season, species and 25 m band of height (shared by every painter and repaint) */
const phenoMemo = new WeakMap<object, Map<string, Map<number, TreeLook>>>()

/** The look of a tree: the phenology ramp at its own height in a spring or autumn pick (v1's treeLookAt), else the season table */
export function treeLookFor(look: TreePaintLook, t: TreeSite): TreeLook {
  const season = look.season
  const group = season === 'spring' || season === 'autumn' ? phenoGroupOf(t.sp) : null
  const c = group && look.climateAt ? look.climateAt(t.x, t.z) : null
  if (!c || !group) return treeLook(look.lookAt(t.x, t.z), season, t.sp)
  let m = phenoMemo.get(c)
  if (!m) phenoMemo.set(c, (m = new Map()))
  const mk = season + t.sp
  let bands = m.get(mk)
  if (!bands) m.set(mk, (bands = new Map()))
  const band = Math.round(t.y / PHENO_BAND_M)
  let lk = bands.get(band)
  if (!lk) {
    const r = phenology(c.info.tempC, band * PHENO_BAND_M, c.lat, MID_MONTH_DAY[monthForPick(season, c.lat)], group, look.baseAlt ?? 0)
    const looks = Object.fromEntries(SEASONS_ALL.map((se) => [se, treeLook(look.lookAt(t.x, t.z, se), se, t.sp)])) as SeasonTreeLooks
    bands.set(band, (lk = phenoTreeLook(r, looks, season)))
  }
  return lk
}

/** The painter over the ground look: the crown colours per species (season table, or the phenology look), bare share and spring blossom */
export function treePainter(look: TreePaintLook): TreePaint {
  const colours = new Map<string, THREE.Color>()
  const col = (hex: string) => {
    let c = colours.get(hex)
    if (!c) colours.set(hex, (c = new THREE.Color(hex)))
    return c
  }
  return (t) => {
    const lk = treeLookFor(look, t)
    const h = (t.k * 7.31 + t.rot * 0.37) % 1
    if (h < lk.bareShare) return { c: col(pickOf(lk.bare, t.k)), bare: 1 }
    if (t.y < 1100 && 1 - h < lk.blossomShare) return { c: col(pickOf(lk.blossom, (t.k * 100) % 1)), bare: 0 }
    return { c: col(pickOf(lk.colours, (t.k * 3) % 1)), bare: 0 }
  }
}

const UP = new THREE.Vector3(0, 1, 0)

/** Two crossed planes per tree. Cut the silhouette in local coordinates so
 * both planes have a grounded trunk, even when wind moves the crown. */
function shapeTreeCards(card: THREE.Material): void {
  const prior = card.onBeforeCompile
  const key = card.customProgramCacheKey()
  card.onBeforeCompile = (sh, renderer) => {
    prior.call(card, sh, renderer)
    sh.vertexShader = 'attribute vec3 aTreeForm; varying vec3 vForm;\n' + sh.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nvForm = aTreeForm;')
    sh.fragmentShader = 'varying vec3 vForm;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
{
  float x = vForm.x, y = vForm.y;
  float shape = abs(vForm.z);
  float crown;
  float light;
  if (vForm.z < 0.) {
    // Layered boughs, with the upper part of each tier catching light.
    float tier = fract((y - .12) * (3.4 + shape));
    crown = y < .12 ? -1. : (1. - y) * (1. - tier * .38) - abs(x);
    light = .81 + .26 * tier;
  } else {
    // Three overlapping, chamfered clusters. Short shrubs reach the ground.
    float base = shape > .1 ? .21 + .12 * shape : 0.;
    float h = (y - base) / (1. - base);
    vec2 p = vec2(abs(x + (shape - .6) * .34), abs(h - .65));
    float top = min(min(.60 - p.x, .35 - p.y), .77 - p.x - p.y);
    vec2 q = vec2(abs(abs(x) - .42), abs(h - .37 - x * (shape - .55) * .39));
    float sides = min(min(.53 - q.x, .36 - q.y), .73 - q.x - q.y);
    crown = max(top, sides);
    light = .77 + .17 * step(.0, top) + .13 * step(.49, h + x * .26);
  }
  if (crown < 0.) {
    if (abs(x) > .066 - .03 * y || y > .48) discard;
    diffuseColor.rgb = vec3(.125, .071, .038);
  } else diffuseColor.rgb *= light;
}`)
  }
  card.customProgramCacheKey = () => key + '|tree-form'
}

const cardVertCount = (t: TreeSite): number => (SPECIES[t.sp].needles ? 6 : 12)

/** Signed bytes store local width, height and a stable per-tree shape. */
function cardVerts(t: TreeSite, out: Float32Array, form: Int8Array, o: number): void {
  const info = SPECIES[t.sp]
  const h = info.height * t.s * 1.05
  const w = Math.max(0.5, info.crownR * t.s * (info.needles ? 0.95 : 1.2))
  const y0 = t.y - 0.3
  const c = Math.cos(t.rot), s = Math.sin(t.rot)
  const shape = info.height < 3 ? 0 : (info.needles ? -1 : 1) * (32 + Math.round(95 * t.k))
  for (let plane = 0; plane < 2; plane++) {
    const dx = (plane ? -s : c) * w, dz = (plane ? c : s) * w
    const vertex = (u: number, v: number) => {
      form[o] = u * 127
      form[o + 1] = v * 127
      form[o + 2] = shape
      out[o++] = t.x + u * dx
      out[o++] = y0 + v * h
      out[o++] = t.z + u * dz
    }
    vertex(-1, 0)
    vertex(1, 0)
    if (info.needles) vertex(0, 1)
    else {
      vertex(1, 1)
      vertex(-1, 0)
      vertex(1, 1)
      vertex(-1, 1)
    }
  }
}

/** Build a cell's trees: instanced for the full sites, one merged card mesh for the rest */
export function* buildCellTrees(sites: readonly TreeSite[], mats: TreeMats): Steps<CellTrees> {
  const group = new THREE.Group()
  const full = sites.filter((t) => t.full)
  const cardAll = sites.filter((t) => !t.full)
  const info: CellTreesInfo = { full: full.length, cards: cardAll.length, tris: 0, calls: 0, species: {} }
  const repaints: Array<(paint: TreePaint) => Steps<void>> = []
  const lods: Array<(x: number, z: number) => number> = []
  const sweeps: Array<{ all(): void; pull(): void }> = []
  let trisFull = 0
  let lowFull = 0
  const M = new THREE.Matrix4()
  const Q = new THREE.Quaternion()
  const P = new THREE.Vector3()
  const S = new THREE.Vector3()

  stepLabel.now = 'trees full'
  const map = capSpecies(full)
  // One full and one far mesh per species (the far geometry is that species' decimated copy: same hull, height, colours, so the
  // cross-fade between them only changes the triangle count and the fine shape)
  const nearSp: Species[] = []
  const counts = new Map<Species, number>()
  for (const t of full) {
    const sp = map.get(t.sp)!
    counts.set(sp, (counts.get(sp) ?? 0) + 1)
  }
  for (const sp of [...counts.keys()].sort((x, y) => counts.get(y)! - counts.get(x)!)) nearSp.push(sp)
  const n = full.length
  const mat = new Float32Array(n * 16)
  const colr = new Float32Array(n * 3).fill(1)
  const bareSrc = new Float32Array(n)
  const xs = new Float32Array(n)
  const zs = new Float32Array(n)
  /** The share of each tree drawn at its full geometry now (0 far .. 1 full) */
  const fade = new Float32Array(n)
  const spOf = new Uint8Array(n)
  let tp = performance.now()
  for (let i = 0; i < n; i++) {
    if (pause(i, 32) && performance.now() - tp > 3) {
      yield
      tp = performance.now()
    }
    const t = full[i]
    const sp = map.get(t.sp)!
    spOf[i] = nearSp.indexOf(sp)
    // Placement checked the original species' footprint. A cypress
    // replaced by a stone pine must not acquire its 4.4 m crown radius.
    // Use this same transform for both LODs and the final vertex sweep.
    const site = SPECIES[t.sp]
    const model = SPECIES[sp]
    const sc = t.s * site.crownR / model.crownR
    const sy = t.s * (.9 + t.k * .3) * site.height / model.height
    Q.setFromAxisAngle(UP, t.rot)
    P.set(t.x, t.y - 0.3, t.z)
    M.compose(P, Q, S.set(sc, sy, mats.canopy && hasCanopy(sp) ? sc * (.78 + .22 * t.k) : sc))
    M.toArray(mat, i * 16)
    xs[i] = t.x
    zs[i] = t.z
  }
  const make = (src: THREE.BufferGeometry, cap: number, lodKind: 'near' | 'far', bounds: Float32Array) => {
    // Its own geometry (shared vertex buffers) for the per-tree bare attribute
    const g = new THREE.BufferGeometry()
    for (const [name, a] of Object.entries(src.attributes)) g.setAttribute(name, a)
    if (crownLightOn()) g.setAttribute('aShade', shadeAttribute(src))
    if (src.index) g.setIndex(src.index)
    const bare = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1)
    g.setAttribute('aBare', bare)
    const fadeA = new THREE.InstancedBufferAttribute(new Float32Array(cap).fill(lodKind === 'near' ? 1 : -2), 1)
    g.setAttribute('aFade', fadeA)
    const surface = src.hasAttribute('uv') && mats.canopy ? mats.canopy : mats.treeLod
    const m = new THREE.InstancedMesh(g, surface, cap)
    m.userData.kind = 'trees'
    m.userData.lod = lodKind
    m.customDepthMaterial = surface === mats.canopy ? mats.canopyDepth : mats.depth
    m.matrixAutoUpdate = false
    m.frustumCulled = true
    m.setColorAt(0, new THREE.Color('#ffffff'))
    // The bounds over the instances this mesh may draw (the count changes, the sphere stays)
    const im = m.instanceMatrix.array as Float32Array
    im.set(bounds.subarray(0, cap * 16))
    m.count = cap
    m.computeBoundingSphere()
    group.add(m)
    return { m, bare, fadeA, g, k: 0 }
  }
  const pick = (want: (i: number) => boolean, src: Float32Array) => {
    const out = new Float32Array(n * 16)
    let k = 0
    for (let i = 0; i < n; i++) if (want(i)) out.set(src.subarray(i * 16, i * 16 + 16), 16 * k++)
    return { out, k }
  }
  const nearMeshes = nearSp.map((sp, j) => {
    const b = pick((i) => spOf[i] === j, mat)
    return make(mats.species(sp), b.k, 'near', b.out)
  })
  const farMeshes = nearSp.map((sp, j) => {
    const b = pick((i) => spOf[i] === j, mat)
    return make(mats.speciesLow(sp), b.k, 'far', b.out)
  })
  // Where each tree sits in its two lists (-1: not in it), so a fade change rewrites one float
  const nearSlot = new Int32Array(n).fill(-1)
  const farSlot = new Int32Array(n).fill(-1)
  yield
  // Write each mesh its share: a tree into its species' full mesh while its share is above 0 and into the far one while it is below 1
  // (both in the cross-fade); count = its share. The full mesh draws the pixels below the share, the far one the rest (lodFade)
  const lay = () => {
    for (const x of nearMeshes) x.k = 0
    for (const x of farMeshes) x.k = 0
    for (let i = 0; i < n; i++) {
      const f = fade[i]
      const src = mat.subarray(i * 16, i * 16 + 16)
      nearSlot[i] = -1
      farSlot[i] = -1
      for (const [list, on, slots, v] of [[nearMeshes, f > 0, nearSlot, f], [farMeshes, f < 1, farSlot, f - 2]] as const) {
        if (!on) continue
        const x = list[spOf[i]]
        ;(x.m.instanceMatrix.array as Float32Array).set(src, x.k * 16)
        ;(x.m.instanceColor!.array as Float32Array).set(colr.subarray(i * 3, i * 3 + 3), x.k * 3)
        x.bare.setX(x.k, bareSrc[i])
        x.fadeA.setX(x.k, v)
        slots[i] = x.k
        x.k++
      }
    }
    for (const x of [...nearMeshes, ...farMeshes]) {
      x.m.count = x.k
      x.m.visible = x.k > 0
      x.m.instanceMatrix.needsUpdate = true
      x.m.instanceColor!.needsUpdate = true
      x.bare.needsUpdate = true
      x.fadeA.needsUpdate = true
    }
  }
  let laid = false
  // The clearance sweep checks (and drops) the full geometry: every tree near, then the dropped ones (zero matrix) kept in the source
  sweeps.push({
    all: () => {
      fade.fill(1)
      lay()
    },
    pull: () => {
      const c = nearMeshes.map(() => 0)
      for (let i = 0; i < n; i++) {
        const j = spOf[i]
        const a = nearMeshes[j].m.instanceMatrix.array as Float32Array
        const o = c[j]++ * 16
        if (a[o] === 0 && a[o + 5] === 0 && a[o + 10] === 0) mat.fill(0, i * 16, i * 16 + 16)
      }
      fade.fill(0)
      laid = false
      lay()
    },
  })
  if (n) {
    // The radius state: where the rider was at the last pass and the radius then (-1: no pass yet)
    let radius = -1
    let lastX = 0
    let lastZ = 0
    const dist = new Float64Array(n)
    let cached = 0
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity
    for (let i = 0; i < n; i++) {
      x0 = Math.min(x0, xs[i])
      x1 = Math.max(x1, xs[i])
      z0 = Math.min(z0, zs[i])
      z1 = Math.max(z1, zs[i])
    }
    lods.push((px, pz) => {
      if (laid && px === lastX && pz === lastZ) return cached
      // An already distant stand cannot gain near members outside its
      // expanded box. Preserve the radius slew on re-entry.
      if (laid && !cached && radius === LOD_NEAR_M &&
        (px < x0 - LOD_NEAR_M || px > x1 + LOD_NEAR_M || pz < z0 - LOD_NEAR_M || pz > z1 + LOD_NEAR_M)) {
        lastX = px
        lastZ = pz
        return 0
      }
      for (let i = 0; i < n; i++) {
        const dx = xs[i] - px, dz = zs[i] - pz
        dist[i] = Math.sqrt(dx * dx + dz * dz)
      }
      const moved = radius < 0 ? Infinity : Math.hypot(px - lastX, pz - lastZ)
      lastX = px
      lastZ = pz
      const target = nearRadius(dist)
      // The radius follows the target at LOD_SLEW metres per metre ridden (a jump of the rider, a seek or a swap, snaps it)
      if (moved > 60) radius = target
      else {
        const step = LOD_SLEW * moved
        radius += Math.max(-step, Math.min(step, target - radius))
      }
      let members = !laid
      let blends = false
      let k = 0
      for (let i = 0; i < n; i++) {
        const f = Math.fround(Math.max(0, Math.min(1, (radius - dist[i]) / LOD_FADE_M)))
        const was = fade[i]
        if (f === was) {
          if (f > 0) k++
          continue
        }
        if (f > 0) k++
        if ((f > 0) !== (was > 0) || (f < 1) !== (was < 1)) members = true
        fade[i] = f
        blends = true
      }
      if (members) {
        lay()
        laid = true
      } else if (blends) {
        // Same lists, other shares: rewrite the fade of the trees that changed, in both lists
        for (let i = 0; i < n; i++) {
          const f = fade[i]
          if (nearSlot[i] >= 0) nearMeshes[spOf[i]].fadeA.setX(nearSlot[i], f)
          if (farSlot[i] >= 0) farMeshes[spOf[i]].fadeA.setX(farSlot[i], f - 2)
        }
        for (const x of [...nearMeshes, ...farMeshes]) x.fadeA.needsUpdate = true
      }
      cached = k
      return k
    })
  }
  const per = (geo: THREE.BufferGeometry) => (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3)
  for (let i = 0; i < n; i++) {
    const lowT = per(mats.speciesLow(nearSp[spOf[i]]))
    info.tris += lowT
    lowFull += lowT
    trisFull += per(mats.species(nearSp[spOf[i]]))
  }
  for (const sp of nearSp) info.species[sp] = counts.get(sp)!
  info.calls += farMeshes.length
  repaints.push(function* (pt) {
    let t0 = performance.now()
    for (let i = 0; i < n; i++) {
      if (pause(i, 32) && performance.now() - t0 > 3) {
        yield
        t0 = performance.now()
      }
      const p = pt(full[i])
      colr[i * 3] = p.c.r
      colr[i * 3 + 1] = p.c.g
      colr[i * 3 + 2] = p.c.b
      bareSrc[i] = p.bare
    }
    lay()
  })
  // Until the world's first LOD pass every tree is far
  lay()
  yield

  stepLabel.now = 'trees cards'
  for (const cardSites of bucketSectors(cardAll, (t) => t.x, (t) => t.z, SECTOR_M.cards)) {
    const n = cardSites.length
    // Each card's float offset (needle cards 18 floats, broadleaf 36)
    const at = new Uint32Array(n + 1)
    for (let i = 0; i < n; i++) at[i + 1] = at[i] + cardVertCount(cardSites[i]) * 3
    const pos = new Float32Array(at[n])
    const col = new Float32Array(at[n])
    const form = new Int8Array(at[n])
    // Height above the card's foot per vertex: the wind bends a card from there (windy 'card')
    const sway = new Float32Array(at[n] / 3)
    for (let i = 0; i < n; i++) {
      if (pause(i, 128)) yield
      cardVerts(cardSites[i], pos, form, at[i])
      const y0 = cardSites[i].y - 0.3
      for (let o = at[i]; o < at[i + 1]; o += 3) sway[o / 3] = pos[o + 1] - y0
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    // P3: every card's normal is straight up: one shared attribute (one GPU buffer) serves every card mesh
    g.setAttribute('normal', upNormals(at[n]))
    g.setAttribute('aTreeForm', new THREE.BufferAttribute(form, 3, true))
    g.setAttribute('aSway', new THREE.BufferAttribute(sway, 1))
    const colour = new THREE.BufferAttribute(col, 3)
    g.setAttribute('color', colour)
    g.computeBoundingSphere()
    const m = new THREE.Mesh(g, mats.card)
    m.matrixAutoUpdate = false
    m.userData.kind = 'treeCards'
    group.add(m)
    info.calls++
    info.tris += at[n] / 9
    repaints.push(function* (pt) {
      let t0 = performance.now()
      for (let i = 0; i < n; i++) {
        if (pause(i, 64) && performance.now() - t0 > 3) {
          yield
          t0 = performance.now()
        }
        const p = pt(cardSites[i])
        for (let o = at[i]; o < at[i + 1]; o += 3) {
          const k = form[o + 1] ? 1.05 : .72
          col[o] = p.c.r * k
          col[o + 1] = p.c.g * k
          col[o + 2] = p.c.b * k
        }
      }
      colour.needsUpdate = true
    })
  }
  yield
  info.tris = Math.round(info.tris)
  info.trisFull = Math.round(info.tris - lowFull + trisFull)
  return {
    group,
    info,
    sweepBegin() {
      for (const w of sweeps) w.all()
    },
    sweepEnd() {
      for (const w of sweeps) w.pull()
    },
    lod(x, z) {
      let k = 0
      for (const f of lods) k += f(x, z)
      return k
    },
    *repaint(pt) {
      for (const r of repaints) yield* r(pt)
    },
  }
}
