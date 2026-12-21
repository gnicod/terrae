// GP3 geomorph (EngineDebug.geomorph): an R0 cell that replaces an R1 cell does not pop in. At build time every R0 terrain vertex
// samples the outgoing R1 terrain under it (TerrainSampler over the R1 cell's triangles): the height difference, the R1 normal and
// the R1 ground colour go into three vertex attributes. The terrain material reads them against one world clock (seconds) and the
// cell's start time (a fourth float, written once when the cell swaps in): at the swap the R0 mesh lies on the R1 surface, with
// R1's light and colours, and it eases to its own shape over GEOMORPH_S (smoothstep, one weight for the whole cell).
//
// Why a swap-time morph and not a distance morph (CDLOD): the cells are irregular conforming triangulations (road rows, banks,
// shores, refine vertices) with no parent/child vertex relation, so there is no "odd vertex" to slide; and the plane crosses the
// R0 radius at up to 1000 km/h, where a distance band would be crossed in a second anyway. A time morph needs no new triangles,
// works for any vertex the planner made, and costs one vec4 + vec3 + rgb per R0 vertex and a few ALU in the vertex shader.
//
// Border vertices never move (they are shared with the neighbours, R0 or R1, and the J13b seams already agree there): no crack.
// The R0 terrain stays hidden until the swap (the R1 terrain under it is still drawn: two coincident surfaces would z-fight).
// The cell's road mesh follows the same offset (followMorph: the terrain's offset under each road vertex), so the asphalt stays on the
// easing ground. Not morphed: the shadow depth pass (the terrain's own shadow takes the R0 shape at once) and the cell's other
// meshes (trees, buildings, verges stand on R0 heights from the swap: a 1-2 m float for under a second, seen from the air).
import * as THREE from 'three'
import { pause, type Steps } from '../shared/steps'
import { TerrainSampler } from '../v2/terrain-sampler'
import type { CellBounds } from '../v2/cells'

/** The ease, seconds */
export const GEOMORPH_S = 0.8
/** Start time of a cell that has not swapped in yet: the weight stays 1 (the R1 shape) */
const NOT_YET = 1e9

/** The world clock the terrain shader reads (seconds since the world started); the frame sets it before drawing */
export const morphClock = { value: 0 }
let clockOverride: number | null = null
const t0 = performance.now()

/** The clock now (dev: a pinned clock lets the harness step the morph frame by frame) */
export function morphNow(): number {
  return clockOverride ?? (performance.now() - t0) / 1000
}

/** Dev: pin the morph clock (seconds), null = the wall clock again */
export function pinMorphClock(s: number | null): void {
  clockOverride = s
  morphClock.value = morphNow()
}

/** Called once per frame before the render */
export function tickMorphClock(): void {
  morphClock.value = morphNow()
}

/** The morph weight at a time: 1 = the R1 surface, 0 = the cell's own */
export function morphWeight(now: number, start: number): number {
  const t = Math.min(1, Math.max(0, (now - start) / GEOMORPH_S))
  return 1 - t * t * (3 - 2 * t)
}

const GLSL_HEAD = `attribute vec2 aMorph;
attribute vec3 aMorphN;
attribute vec3 aMorphC;
uniform float uMorphClock;
`

/** The terrain material's vertex shader eases from the R1 surface (aMorph.x: R1 height - own height, aMorph.y: swap time) */
export function withGeomorph<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uMorphClock = morphClock
    const s = `clamp((uMorphClock - aMorph.y) / ${GEOMORPH_S.toFixed(3)}, 0.0, 1.0)`
    sh.vertexShader = GLSL_HEAD + sh.vertexShader
      .replace('void main() {', `void main() {\n  float gpT = ${s};\n  float gpW = 1.0 - gpT * gpT * (3.0 - 2.0 * gpT);`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  objectNormal = normalize(mix(objectNormal, aMorphN, gpW));')
      .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_COLOR\n  vColor.rgb = mix(vColor.rgb, aMorphC, gpW);\n#endif')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed.y += aMorph.x * gpW;')
  }
  m.customProgramCacheKey = () => prevKey + '|morph'
  return m
}

/** What a morphing cell keeps (group.userData.morph): the attribute to stamp at the swap, and the per-vertex offsets for probes */
export interface CellMorph {
  attr: THREE.BufferAttribute
  /** Other meshes' aMorph attributes that follow the terrain (the roads), stamped at the swap with it */
  follow: THREE.BufferAttribute[]
  /** R1 height - own height per vertex (0 where nothing was sampled) */
  dy: Float32Array
  /** The swap time (morphClock seconds), NOT_YET before */
  start: number
  /** Vertices that sampled an R1 surface */
  sampled: number
  /** Largest |dy|, metres */
  maxDy: number
  ms: number
}

/** The outgoing terrain as the morph reads it: a sampler over its triangles and its normal and colour attributes */
export interface OutgoingTerrain {
  sampler: TerrainSampler
  normal: ArrayLike<number>
  colour: ArrayLike<number> | null
}

/** A sampler over an R1 cell's terrain mesh (its own if the build kept one, else indexed now, in pieces) */
export function* outgoingTerrain(group: THREE.Object3D, bounds: CellBounds): Steps<OutgoingTerrain | null> {
  const mesh = group.userData.terrainMesh as THREE.Mesh | undefined
  if (!mesh) return null
  const g = mesh.geometry
  const pos = g.getAttribute('position') as THREE.BufferAttribute | undefined
  const nor = g.getAttribute('normal') as THREE.BufferAttribute | undefined
  const idx = g.getIndex()
  if (!pos || !nor || !idx) return null
  const col = g.getAttribute('color') as THREE.BufferAttribute | undefined
  const p = pos.array as ArrayLike<number>
  let sampler = group.userData.sampler as TerrainSampler | undefined
  if (!sampler) {
    const n = pos.count
    const xz = new Float32Array(2 * n)
    for (let i = 0; i < n; i++) {
      xz[2 * i] = p[3 * i]
      xz[2 * i + 1] = p[3 * i + 2]
    }
    sampler = new TerrainSampler(xz, (i) => p[3 * i + 1], idx.array as ArrayLike<number>, bounds, () => NaN)
    yield* sampler.index()
  }
  return { sampler, normal: nor.array as ArrayLike<number>, colour: col ? (col.array as ArrayLike<number>) : null }
}

/**
 * The morph attributes of an R0 terrain geometry: `xz` pairs, own heights in `position`, own normals and colours; `nBorder` first
 * vertices pinned. With no outgoing terrain the attributes are still set (zeros: no morph) so the material has them bound
 */
export function* morphAttributes(g: THREE.BufferGeometry, xz: ArrayLike<number>, nBorder: number, out: OutgoingTerrain | null): Steps<CellMorph> {
  const t = performance.now()
  const pos = g.getAttribute('position').array as ArrayLike<number>
  const nor = g.getAttribute('normal').array as ArrayLike<number>
  const col = g.getAttribute('color').array as ArrayLike<number>
  const n = pos.length / 3
  const am = new Float32Array(2 * n)
  const an = new Float32Array(3 * n)
  const ac = new Float32Array(3 * n)
  const dy = new Float32Array(n)
  // Default: own normal and colour (weight is moot when dy = 0, but the light and colour mix must not drift)
  an.set(nor as Float32Array)
  ac.set(col as Float32Array)
  let sampled = 0
  let maxDy = 0
  const hit = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < n; i++) {
    am[2 * i + 1] = out ? NOT_YET : 0
    if (!out || i < nBorder) continue
    if (pause(i, 2048)) yield
    const x = xz[2 * i]
    const z = xz[2 * i + 1]
    if (!out.sampler.locate(x, z, hit)) continue
    const [a, b, c, wa, wb, wc] = hit
    const y1 = wa * out.sampler.heightOf(a) + wb * out.sampler.heightOf(b) + wc * out.sampler.heightOf(c)
    if (!Number.isFinite(y1)) continue
    const d = y1 - pos[3 * i + 1]
    am[2 * i] = d
    dy[i] = d
    if (Math.abs(d) > maxDy) maxDy = Math.abs(d)
    sampled++
    for (let k = 0; k < 3; k++) {
      an[3 * i + k] = wa * out.normal[3 * a + k] + wb * out.normal[3 * b + k] + wc * out.normal[3 * c + k]
      if (out.colour) ac[3 * i + k] = wa * out.colour[3 * a + k] + wb * out.colour[3 * b + k] + wc * out.colour[3 * c + k]
    }
  }
  const attr = new THREE.BufferAttribute(am, 2)
  g.setAttribute('aMorph', attr)
  g.setAttribute('aMorphN', new THREE.BufferAttribute(an, 3))
  g.setAttribute('aMorphC', new THREE.BufferAttribute(ac, 3))
  return { attr, follow: [], dy, start: out ? NOT_YET : -NOT_YET, sampled, maxDy, ms: performance.now() - t }
}

/**
 * A mesh of the same cell rides the terrain's offset (the road mesh): each vertex takes the morph offset of the terrain triangle under
 * it (`sampler`: the cell's own terrain). Own normals and colours (the mix toward them is the identity)
 */
export function* followMorph(g: THREE.BufferGeometry, m: CellMorph, sampler: TerrainSampler): Steps<void> {
  const t = performance.now()
  const pos = g.getAttribute('position').array as ArrayLike<number>
  const nor = g.getAttribute('normal') as THREE.BufferAttribute | undefined
  const col = g.getAttribute('color') as THREE.BufferAttribute | undefined
  const n = pos.length / 3
  const am = new Float32Array(2 * n)
  const hit = [0, 0, 0, 0, 0, 0, 0]
  for (let i = 0; i < n; i++) {
    am[2 * i + 1] = m.start
    if (pause(i, 2048)) yield
    if (!sampler.locate(pos[3 * i], pos[3 * i + 2], hit)) continue
    am[2 * i] = hit[3] * m.dy[hit[0]] + hit[4] * m.dy[hit[1]] + hit[5] * m.dy[hit[2]]
  }
  const attr = new THREE.BufferAttribute(am, 2)
  g.setAttribute('aMorph', attr)
  g.setAttribute('aMorphN', nor ? new THREE.BufferAttribute((nor.array as Float32Array).slice(), 3) : new THREE.BufferAttribute(new Float32Array(3 * n), 3))
  // Own colours: the shader mixes toward aMorphC, so zeros would paint the asphalt black at the swap
  g.setAttribute('aMorphC', new THREE.BufferAttribute(col ? (col.array as Float32Array).slice() : new Float32Array(3 * n), 3))
  m.follow.push(attr)
  m.ms += performance.now() - t
}

/** The cell swapped in: its morph starts now (one attribute upload). Returns the start time */
export function startMorph(m: CellMorph, now = morphNow()): number {
  m.start = now
  for (const at of [m.attr, ...m.follow]) {
    const a = at.array as Float32Array
    for (let i = 1; i < a.length; i += 2) a[i] = now
    at.needsUpdate = true
  }
  return now
}

/** Dev: the offset the shader adds at a point of a morphing cell now (barycentric over its own triangles) */
export function morphOffsetAt(m: CellMorph, sampler: TerrainSampler, x: number, z: number, now = morphNow()): number {
  const w = morphWeight(now, m.start)
  if (w <= 0) return 0
  const hit = [0, 0, 0, 0, 0, 0, 0]
  if (!sampler.locate(x, z, hit)) return 0
  return w * (hit[3] * m.dy[hit[0]] + hit[4] * m.dy[hit[1]] + hit[5] * m.dy[hit[2]])
}
