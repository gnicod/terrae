// LV3: cities that read from far (founder 2026-10-20: "can distinguish cities from long distance"). From the plane a town 5-50 km
// off is a few pixels high: its blocks are sub-pixel, so what reads is the GROUND: a pale mat with the town's real footprint
// against the green, the way a city looks from an airliner. This module holds the coarse built-up share (WSF 3D, GET /built-up
// in 0.8 degree boxes at 300 m, a box lattice so riders share the server's cache), its box-filtered lookup, the urban ground
// colour, and the far shader piece: a post-fog lift (the haze washes a colour step to nothing past ~15 km, as S8's contours
// found) and the city lights at night. Switch: EngineDebug.urbanFar (?w3dcities=on; on in the plane game).
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import { OUTSIDE, builtGridOf, cellHash, type BuiltGrid } from '../shared/city-far'
import type { LocalProjection } from '../shared/projection'
import { NIGHT_UNIFORMS } from './painted-night'
import { FAR_SEA_FN, FAR_SEA_PARS, FAR_SEA_UNIFORMS } from './far-sea'

export function urbanFarOn(): boolean {
  return engineDebug().urbanFar
}

/** LV7: far towns as a grain of sunlit and shaded blocks with a crisp edge (EngineDebug.cityGrain, needs urbanFar) */
export function cityGrainOn(): boolean {
  const d = engineDebug()
  return d.urbanFar && d.cityGrain
}

/** The coarse grid's cell (metres) and its boxes (degrees a side, the backend's MAX_BBOX_SPAN_DEG) */
export const URBAN_RES_M = 300
export const URBAN_BOX_DEG = 0.8
/** Boxes meeting the square of this half side around the build centre are asked, nearest first, at most URBAN_MAX_BOXES held */
export const URBAN_REACH_M = 55000
export const URBAN_MAX_BOXES = 6
/** Anonymous callers get 10 GETs a minute: a 429 waits this long, this many times */
const RETRY_429_MS = 8000
const RETRIES_429 = 5
const TIMEOUT_MS = 60000

/** Built share (0..1) where the ground starts and ends turning to town */
export const URBAN_FROM = 0.03
export const URBAN_FULL = 0.22
/** Share of the urban colour on full town ground (the rest is the ground under it: gardens, parks) */
export const URBAN_MIX = 0.95
/** Post-fog lift toward the pale town colour on full town ground, times the fog amount (S8's lesson: a colour step under the fog is gone past ~15 km) */
export const URBAN_POST = 0.5

/** The town's colours (linear RGB): pale stone and render, warm tile roofs, grey concrete and flat roofs */
const STONE = new THREE.Color(0.66, 0.6, 0.5)
const TILE = new THREE.Color(0.64, 0.4, 0.27)
const CONCRETE = new THREE.Color(0.6, 0.6, 0.58)
const TMP = new THREE.Color()

interface Held {
  g: BuiltGrid
  /** Summed-area table of the built share (0..1), (w + 1) x (h + 1) */
  sat: Float64Array
  /** The largest built share (percent) of each cell's 3 x 3: a village keeps a dot of town however wide the far filter is */
  peak: Uint8Array
}

/** A far vertex keeps this share of the largest nearby cell's built share (villages and hamlets read as small clusters) */
export const URBAN_PEAK_K = 0.6

/** The 3 x 3 maximum of a grid's built share (percent; outside counts 0) */
export function builtPeak(g: BuiltGrid): Uint8Array {
  const out = new Uint8Array(g.w * g.h)
  const at = (c: number, r: number) => {
    if (c < 0 || r < 0 || c >= g.w || r >= g.h) return 0
    const f = g.frac[r * g.w + c]
    return f === OUTSIDE ? 0 : f
  }
  for (let r = 0; r < g.h; r++) {
    for (let c = 0; c < g.w; c++) {
      let m = 0
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) m = Math.max(m, at(c + dc, r + dr))
      out[r * g.w + c] = m
    }
  }
  return out
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The box lattice's boxes meeting a lng/lat rectangle, nearest to (lng, lat) first */
export function urbanBoxes(lng: number, lat: number, halfLng: number, halfLat: number): Array<{ key: string; west: number; south: number }> {
  const d = URBAN_BOX_DEG
  const out: Array<{ key: string; west: number; south: number; dist: number }> = []
  for (let i = Math.floor((lng - halfLng) / d); i <= Math.floor((lng + halfLng) / d); i++) {
    for (let j = Math.floor((lat - halfLat) / d); j <= Math.floor((lat + halfLat) / d); j++) {
      const west = +(i * d).toFixed(4)
      const south = +(j * d).toFixed(4)
      const cx = Math.max(west, Math.min(west + d, lng))
      const cy = Math.max(south, Math.min(south + d, lat))
      out.push({ key: `${i}/${j}`, west, south, dist: Math.hypot((cx - lng) * Math.cos((lat * Math.PI) / 180), cy - lat) })
    }
  }
  return out.sort((a, b) => a.dist - b.dist)
}

/** The summed-area table of a grid's built share */
export function builtSat(g: BuiltGrid): Float64Array {
  const W = g.w + 1
  const sat = new Float64Array(W * (g.h + 1))
  for (let r = 0; r < g.h; r++) {
    let row = 0
    for (let c = 0; c < g.w; c++) {
      const f = g.frac[r * g.w + c]
      row += f === OUTSIDE ? 0 : f / 100
      sat[(r + 1) * W + c + 1] = sat[r * W + c + 1] + row
    }
  }
  return sat
}

/** Mean built share of a grid over the cells [c0, c1) x [r0, r1) (clamped), 0 when empty */
function boxMean(h: Held, c0: number, r0: number, c1: number, r1: number): number {
  const { g, sat } = h
  c0 = Math.max(0, Math.min(g.w, c0))
  c1 = Math.max(0, Math.min(g.w, c1))
  r0 = Math.max(0, Math.min(g.h, r0))
  r1 = Math.max(0, Math.min(g.h, r1))
  const n = (c1 - c0) * (r1 - r0)
  if (n <= 0) return 0
  const W = g.w + 1
  return (sat[r1 * W + c1] - sat[r0 * W + c1] - sat[r1 * W + c0] + sat[r0 * W + c0]) / n
}

/** The coarse built-up share around the far rings */
export class UrbanGrids {
  private readonly held = new Map<string, Held | null>()
  private readonly api: string
  private readonly proj: Pick<LocalProjection, 'toLngLat'>
  private readonly fetchImpl: typeof fetch
  /** Moves when a grid lands (the far colours repaint) */
  version = 0
  calls = 0
  failed = 0
  /** Boxes being asked for now (the render scripts wait for 0) */
  busy = 0

  constructor(api: string, proj: Pick<LocalProjection, 'toLngLat'>, fetchImpl: typeof fetch = (...a) => fetch(...a)) {
    this.api = api
    this.proj = proj
    this.fetchImpl = fetchImpl
  }

  /** Ask for the boxes around (x, z) not held, one at a time (the anonymous limit is shared with the R2 cells' asks) */
  async ensure(x: number, z: number, signal: AbortSignal): Promise<void> {
    const [lng, lat] = this.proj.toLngLat(x, z)
    const halfLat = URBAN_REACH_M / 111320
    const halfLng = halfLat / Math.max(0.2, Math.cos((lat * Math.PI) / 180))
    const want = urbanBoxes(lng, lat, halfLng, halfLat).slice(0, URBAN_MAX_BOXES)
    const keep = new Set(want.map((b) => b.key))
    for (const k of [...this.held.keys()]) if (!keep.has(k)) this.held.delete(k)
    for (const b of want) {
      if (signal.aborted) return
      if (this.held.has(b.key)) continue
      this.busy++
      const g = await this.ask(b.west, b.south, signal).finally(() => this.busy--)
      if (signal.aborted) return
      this.held.set(b.key, g ? { g, sat: builtSat(g), peak: builtPeak(g) } : null)
      if (g) this.version++
    }
  }

  private async ask(west: number, south: number, signal: AbortSignal): Promise<BuiltGrid | null> {
    const d = URBAN_BOX_DEG
    const q = `bbox=${west.toFixed(4)},${south.toFixed(4)},${(west + d - 1e-4).toFixed(4)},${(south + d - 1e-4).toFixed(4)}&res=${URBAN_RES_M}`
    for (let k = 0; k <= RETRIES_429; k++) {
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
      const stop = () => ctrl.abort()
      signal.addEventListener('abort', stop)
      this.calls++
      try {
        const res = await this.fetchImpl(`${this.api}/built-up?${q}`, { signal: ctrl.signal, credentials: 'omit' })
        if (res.status === 429 && k < RETRIES_429) {
          await new Promise((r) => setTimeout(r, RETRY_429_MS))
          continue
        }
        if (!res.ok) break
        return builtGridOf(await res.json())
      } catch {
        break
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
      }
    }
    if (!signal.aborted) this.failed++
    return null
  }

  /** Mean built share (0..1) over a square of half side rM about (x, z); 0 where no grid is held */
  density(x: number, z: number, rM: number): number {
    if (!this.held.size) return 0
    const [lng, lat] = this.proj.toLngLat(x, z)
    for (const h of this.held.values()) {
      if (!h) continue
      const g = h.g
      const c = (lng - g.west) / g.dLng
      const r = (g.north - lat) / g.dLat
      if (c < 0 || r < 0 || c >= g.w || r >= g.h) continue
      const half = rM / g.res
      if (half <= 0.75) {
        // Bilinear on the cell centres
        const cx = c - 0.5
        const rx = r - 0.5
        const c0 = Math.floor(cx)
        const r0 = Math.floor(rx)
        const fc = cx - c0
        const fr = rx - r0
        const v = (cc: number, rr: number) => boxMean(h, cc, rr, cc + 1, rr + 1)
        return (v(c0, r0) * (1 - fc) + v(c0 + 1, r0) * fc) * (1 - fr) + (v(c0, r0 + 1) * (1 - fc) + v(c0 + 1, r0 + 1) * fc) * fr
      }
      const mean = boxMean(h, Math.round(c - half), Math.round(r - half), Math.round(c + half), Math.round(r + half))
      return Math.max(mean, (URBAN_PEAK_K * h.peak[Math.floor(r) * g.w + Math.floor(c)]) / 100)
    }
    return 0
  }

  /** The held boxes' grids (the skyline reads their built share and heights) */
  grids(): BuiltGrid[] {
    const out: BuiltGrid[] = []
    for (const h of this.held.values()) if (h) out.push(h.g)
    return out
  }

  stats(): { held: number; calls: number; failed: number; version: number; busy: number } {
    let held = 0
    for (const h of this.held.values()) if (h) held++
    return { held, calls: this.calls, failed: this.failed, version: this.version, busy: this.busy }
  }
}

/** The filter half side for a far vertex this far from the build centre: about the far mesh's own spacing there */
export const urbanRadius = (distM: number): number => Math.max(150, Math.min(1400, distM * 0.022))

/** How much of a far vertex is town (0..1) from its built share */
export const urbanAmount = (d: number): number => smooth(URBAN_FROM, URBAN_FULL, d)

/**
 * The ground colour turned to town by its built share: pale stone and render, with warm tiles and grey concrete in patches of
 * about 600 m (a hash of the lattice cell, so the same on every rebuild)
 */
export function urbanTint(out: THREE.Color, d: number, x: number, z: number): THREE.Color {
  const k = urbanAmount(d)
  if (k <= 0) return out
  const ix = Math.floor(x / 600)
  const iz = Math.floor(z / 600)
  const a = cellHash(ix, iz, 71)
  const b = cellHash(ix, iz, 72)
  TMP.copy(STONE).lerp(TILE, a * 0.55).lerp(CONCRETE, b * b * 0.6 * Math.min(1, d * 2))
  return out.lerp(TMP, k * URBAN_MIX)
}

/** The far urban uniforms: the pale lift colour (output space, set by the sky each frame is not needed: a fixed warm white) */
/** LV5: the dimmest plot of the town's mat (times the pale colour), the brightest is 2 - this */
const MAT_LO = 0.7
const LIFT_DAY = 'vec3(0.88, 0.82, 0.72)'
const LIGHTS = 'vec3(1.0, 0.62, 0.28)'
/** The coast line: ground this few metres over the sea turns to beach and surf (wider with distance, so it stays about a pixel) */
const SHORE_FROM_M = 1.0
const SHORE_TO_M = 5.0
const SHORE_WIDEN = 0.0015
/** Past the rider's own beach (the near cells draw the real one) */
const SHORE_NEAR_M = 1500
const SHORE = 'vec3(0.86, 0.83, 0.74)'
const SHORE_LIFT = 'vec3(0.97, 0.95, 0.9)'
const SHORE_POST = 0.55
/** LV4: shallow water along the coast (the sea side of the ring's shore triangles: -2 m at the sea vertex up to 0 at the line) turns pale turquoise, a clear edge where a city meets the sea */
const SURF = 'vec3(0.5, 0.78, 0.8)'
const SURF_K = 0.6
/** Ground this little over the sea's level is sea (the DEM's sea is flat at 0) */
const SEA_PAINT_M = 0.3
/** The cells' painted sea gives way to the far sea from this far from the camera */
const SEA_CUT_M = 1500

/** LV7: the town's edge (built share where the mat starts and is full: steeper than LV3's, the edge reads against the hills) and its post-fog lift */
export const GRAIN_FROM = 0.05
export const GRAIN_FULL = 0.16
export const GRAIN_POST = 0.62
/** LV8: the post-fog lift of a plot seen as facades (the haze cuts less of a lit white wall run than of a mat) */
export const GRAIN_FACADE_POST = 0.86
/**
 * LV7: the mat of a dense centre is not a pale wash: between the blocks are streets in shade and the odd park, so the denser the plot
 * the more of it is a warm shadow grey (the blocks standing on it are the bright part), and the edge plots stay a little paler (gardens, villas)
 */
const GRAIN_MAT_GLSL = `  urbMat = mix(urbMat, vec3(0.5, 0.48, 0.47) * (0.85 + 0.3 * urbQg), smoothstep(0.25, 0.6, urbShareV) * 0.45 * (1.0 - urbFc));
`
/**
 * LV8: far off a town is seen edge on (2 degrees down at 40 km from 1500 m): the ray to a plot hits a facade long before the street,
 * the more so the denser the plot (1 - exp(-share * H/L * cot), H/L about a street's height over a block's depth), so the mat turns
 * into the facades' colour: warm white, lit as walls facing the eye are lit by the sun (bright with the sun behind, a softer
 * shade against it, never the street's grey). Faded in from GRAIN_FACADE_M so the near cells keep their own streets
 */
export const GRAIN_FACADE_M: readonly [number, number] = [6000, 16000]
const GRAIN_FACADE_K = 0.45
const GRAIN_FACADE_GLSL = `  float urbFc = 0.0;
  vec3 urbFac = vec3(1.0);
  {
    vec3 urbV = normalize(vViewPosition);
    float urbCv = clamp(abs(dot(normalize(normal), urbV)), 0.02, 1.0);
    urbFc = (1.0 - exp(-urbShareV * ${GRAIN_FACADE_K.toFixed(2)} * sqrt(1.0 - urbCv * urbCv) / urbCv)) * smoothstep(${GRAIN_FACADE_M[0].toFixed(1)}, ${GRAIN_FACADE_M[1].toFixed(1)}, length(vViewPosition));
    vec3 urbUp = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
    vec3 urbNf = urbV - urbUp * dot(urbV, urbUp);
    urbNf = urbNf / max(length(urbNf), 1e-4);
    float urbSn = 0.0;
#if NUM_DIR_LIGHTS > 0
    urbSn = dot(urbNf, directionalLights[0].direction);
#endif
    vec3 urbHue = mix(vec3(1.0, 0.97, 0.93), vec3(1.0, 0.88, 0.74), urbQg * 0.8);
    urbFac = urbHue * mix(vec3(0.64, 0.64, 0.67), vec3(1.12, 1.08, 1.0), clamp(0.62 + 0.75 * urbSn, 0.0, 1.0)) * (0.92 + 0.16 * urbQh);
  }
`

/** The town colours in GLSL (the near map's piece tints the ground in the shader, the far meshes on the CPU: urbanTint) */
const glslRgb = (c: THREE.Color) => `vec3(${c.r.toFixed(3)}, ${c.g.toFixed(3)}, ${c.b.toFixed(3)})`

/**
 * The town piece of a Lambert ground: the city lights at night (a speckle of lit 80 m plots near, their mean far off) and, after
 * the fog, the lift toward the pale town colour by day and toward the lights' warm glow by night. `share` is the GLSL of the built
 * share (0..1) and `pars` its declarations; `tint` also paints the ground's own colour (the far meshes have it in their vertex colours)
 */
function urbanPiece<M extends THREE.MeshLambertMaterial>(m: M, key: string, vs: { pars: string; main: string }, fs: { pars: string; share: string; fade: string }, tint: boolean, cut: boolean, grain = false): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uUrbNight = NIGHT_UNIFORMS.night
    Object.assign(sh.uniforms, URBAN_MAP_UNIFORMS)
    Object.assign(sh.uniforms, FAR_SEA_UNIFORMS)
    sh.vertexShader = vs.pars + 'varying vec3 vUrbP;\nvarying vec3 vUrbW;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvUrbP = position;\n${vs.main}`)
      .replace('#include <project_vertex>', '#include <project_vertex>\nvUrbW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    let f = sh.fragmentShader
    f = f.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
float urbShareV = ${fs.share};
float urbDist = length(vUrbP.xz - cameraPosition.xz);
float urbK = smoothstep(${(grain ? GRAIN_FROM : URBAN_FROM).toFixed(3)}, ${(grain ? GRAIN_FULL : URBAN_FULL).toFixed(3)}, urbShareV) * (${fs.fade});
${tint ? `{
  vec2 urbP6 = floor(vUrbP.xz / 600.0);
  float urbA = fract(sin(dot(urbP6, vec2(12.9898, 78.233))) * 43758.5453);
  float urbB = fract(sin(dot(urbP6 + 17.0, vec2(12.9898, 78.233))) * 43758.5453);
  vec3 urbC = mix(mix(${glslRgb(STONE)}, ${glslRgb(TILE)}, urbA * 0.55), ${glslRgb(CONCRETE)}, urbB * urbB * 0.6 * min(1.0, urbShareV * 2.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, urbC, urbK * ${URBAN_MIX.toFixed(3)});
}` : ''}
// The coast line: the last metres above the sea are beach, shingle and surf, a pale line along the shore past the rider's own
float urbSeaH = vUrbP.y - uUrbSeaY;
float urbShore = (1.0 - smoothstep(${SHORE_FROM_M.toFixed(1)}, ${SHORE_TO_M.toFixed(1)} + urbDist * ${SHORE_WIDEN.toFixed(4)}, urbSeaH)) * step(-1.5, urbSeaH) * smoothstep(${SHORE_NEAR_M.toFixed(1)}, ${(SHORE_NEAR_M * 2).toFixed(1)}, urbDist);
diffuseColor.rgb = mix(diffuseColor.rgb, ${SHORE}, urbShore * 0.85);`,
    )
    f = f.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
{
  vec2 urbC = floor(vUrbP.xz / 80.0);
  float urbH = fract(sin(dot(urbC, vec2(12.9898, 78.233))) * 43758.5453);
  float urbShare = clamp(urbShareV * 1.6, 0.0, 1.0);
  // LV4: a city's seafront is a string of lights at night (a lit promenade, the port)
  totalEmissiveRadiance += ${LIGHTS} * (urbShore * smoothstep(0.05, 0.5, urbShareV) * uUrbNight * 0.9);
  float urbLit = step(1.0 - urbShare, urbH) * (0.55 + 0.9 * fract(urbH * 7.13));
  // Far off the points melt into a glow by the built share squared: the dense cores carry it, the hillside villas stay dim
  float urbL = mix(urbLit, urbShare * urbShare * 0.8, smoothstep(2500.0, 9000.0, urbDist));
  totalEmissiveRadiance += ${LIGHTS} * (urbL * urbK * uUrbNight * 0.85);
}`,
    )
    // The sea painted into the ground. The cells (R1 paints its sea into the terrain) leave it to the far sea under them past the
    // rider's own water: one material and one haze for the whole sea, no seam where the cells end and no fight at the same height.
    // The ring takes the open sea's own colour, unlit, as the water and the far sea draw it
    f = f.replace(
      '#include <opaque_fragment>',
      cut ? `if (urbSeaH < ${SEA_PAINT_M.toFixed(2)} && urbDist > ${SEA_CUT_M.toFixed(1)}) discard;\n#include <opaque_fragment>` : `if (urbSeaH < ${SEA_PAINT_M.toFixed(2)}) {
  outgoingLight = rpFarSea(vUrbW);
  outgoingLight = mix(outgoingLight, ${SURF}, smoothstep(-2.0, -0.2, urbSeaH) * ${SURF_K.toFixed(2)} * smoothstep(${SHORE_NEAR_M.toFixed(1)}, ${(SHORE_NEAR_M * 2).toFixed(1)}, urbDist) * (1.0 - uUrbNight));
}
#include <opaque_fragment>`,
    )
    f = f.replace(
      '#include <fog_fragment>',
      `#include <fog_fragment>
#ifdef USE_FOG
{
  // LV5: the town's mat is a patchwork, not a wash: 240 m plots of roof and street lit and shaded alike (mean 1.0), the odd bright roof
  vec2 urbQ = floor(vUrbW.xz / 240.0);
  float urbQh = fract(sin(dot(urbQ, vec2(12.9898, 78.233))) * 43758.5453);
  float urbQg = fract(sin(dot(urbQ + 31.0, vec2(39.346, 11.135))) * 43758.5453);
  vec3 urbMat = ${LIFT_DAY} * (${MAT_LO.toFixed(2)} + ${(2 * (1 - MAT_LO)).toFixed(2)} * urbQh) * mix(vec3(1.0), vec3(1.0, 0.94, 0.86), urbQg);
  urbMat = mix(urbMat, vec3(1.0, 0.98, 0.94), step(0.94, urbQh) * 0.6);
${grain ? GRAIN_FACADE_GLSL + GRAIN_MAT_GLSL + '  urbMat = mix(urbMat, urbFac, urbFc);\n' : ''}  gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(urbMat, ${LIGHTS} * 0.9, uUrbNight), urbK * fogFactor * ${grain ? `mix(${GRAIN_POST.toFixed(3)}, ${GRAIN_FACADE_POST.toFixed(3)}, urbFc)` : URBAN_POST.toFixed(3)} * (1.0 - 0.8 * uUrbNight));
}
gl_FragColor.rgb = mix(gl_FragColor.rgb, ${SHORE_LIFT}, urbShore * fogFactor * ${SHORE_POST.toFixed(3)} * (1.0 - uUrbNight));
#endif`,
    )
    sh.fragmentShader = 'uniform float uUrbNight;\nuniform float uUrbSeaY;\nvarying vec3 vUrbP;\nvarying vec3 vUrbW;\n' + FAR_SEA_PARS + FAR_SEA_FN + fs.pars + f
  }
  m.customProgramCacheKey = () => `${prevKey}|${key}`
  return m
}

/** LV4: a far block's height is exaggerated by up to this much (times 0.7 .. 1.2 by place rank) from 3 km to 28 km off, so a skyline of 30-60 m
 * blocks still stands a few pixels above the town's mat at 30 km */
export const SKY_EXAG = 3.2
/** Post-fog lift of a block toward the pale colour, by place rank (a village 0.12 .. a city 0.5), times the fog amount */
export const SKY_LIFT_MIN = 0.15
export const SKY_LIFT_MAX = 0.6
/** LV5: the haze-proof face colours of the far blocks (sunlit wall, shaded wall, roof) and how far the lift reaches them */
const SKY_SUN = 'vec3(1.0, 0.92, 0.78)'
const SKY_SHADE = 'vec3(0.68, 0.64, 0.62)'
const SKY_ROOF = 'vec3(1.0, 0.98, 0.94)'
export const SKY_FACE_K = 1.25

const FACE_GLSL = `  // LV5: the haze keeps the blocks' light and shade: sunlit walls turn warm and bright, shaded walls a cool grey, roofs stay white,
  // by the fog amount (the faces' contrast is what tells a town from a pale patch at 40 km), instead of one pale colour for all
  float cSun = 0.0;
#if NUM_DIR_LIGHTS > 0
  cSun = dot(normalize(normal), directionalLights[0].direction);
#endif
  vec3 cFace = mix(${SKY_SHADE}, ${SKY_SUN}, smoothstep(-0.25, 0.55, cSun));
  vec3 cTgt = mix(cFace, ${SKY_ROOF}, vCityTop);
  float cK = mix(${SKY_LIFT_MIN.toFixed(2)}, ${SKY_LIFT_MAX.toFixed(2)}, vCityRk) * fogFactor;
  gl_FragColor.rgb = mix(gl_FragColor.rgb, cTgt, cK * (1.0 - uRankNight) * ${SKY_FACE_K.toFixed(2)});`

/** LV7: each block's die (0..1) from its instance's place, so a rebuild paints it the same */
const GRAIN_DIE_GLSL = `
#ifdef USE_INSTANCING
vCityDie = fract(sin(dot(floor((modelMatrix * instanceMatrix[3]).xz / 7.0), vec2(12.9898, 78.233))) * 43758.5453);
#else
vCityDie = 0.5;
#endif`

/**
 * LV7: the haze-proof colour of a block is its own: a render colour by its die (white, cream, ochre, salmon, the odd grey concrete),
 * HDR-bright on the sunlit faces, a cool sky-lit shade on the others (about a third: the step a real wall in shade makes), terracotta or
 * pale flat roofs. The bigger the place the more of the haze it cuts (a city's white blocks read at 40 km on a clear day). Rotated
 * blocks (far-skyline.ts) catch the sun on different faces, so a town is a grain of lit and shaded blocks, not one tone
 */
export const GRAIN_LIFT: readonly [number, number] = [0.7, 1.2]
export const GRAIN_LIFT_MAX = 0.9
/** LV8: camera distance (m) over which the far look (wider lit share, lifted shade, facade-covered mat) comes in */
export const GRAIN_FAR_M: readonly [number, number] = [24000, 38000]
/** LV8: a far block's share of its own haze-proof colour */
export const GRAIN_FAR_LIFT = 0.88
const GRAIN_FACE_GLSL = `  float cSun = 0.0;
#if NUM_DIR_LIGHTS > 0
  cSun = dot(normalize(normal), directionalLights[0].direction);
#endif
  float cD = vCityDie;
  vec3 cHue = cD < 0.36 ? vec3(1.0, 0.97, 0.92) : cD < 0.6 ? vec3(1.0, 0.9, 0.74) : cD < 0.74 ? vec3(0.98, 0.76, 0.5) : cD < 0.86 ? vec3(0.98, 0.75, 0.64) : vec3(0.84, 0.85, 0.86);
  // LV8: past ~30 km a block is a pixel or less: what reaches the eye is the mean of a street's facades, most of them catching some sun and
  // the shaded ones filled by the bright sky and the haze, so the lit share widens and the shade lifts (a white band, not a blue-grey dot)
  float cFar = smoothstep(${GRAIN_FAR_M[0].toFixed(1)}, ${GRAIN_FAR_M[1].toFixed(1)}, length(vViewPosition));
  // and the mean of a street's walls is paler than any one of them: the palette eases toward a warm white
  cHue = mix(cHue, vec3(1.0, 0.97, 0.92), 0.55 * cFar);
  float cLit = smoothstep(mix(-0.05, -0.4, cFar), mix(0.5, 0.3, cFar), cSun);
  vec3 cFace = mix(cHue * mix(vec3(0.36, 0.39, 0.46), vec3(0.64, 0.64, 0.66), cFar), cHue * (1.05 + 0.25 * fract(cD * 17.0)) * (1.0 + 0.12 * cFar), cLit);
  vec3 cRoof = fract(cD * 5.3) < 0.4 ? vec3(0.84, 0.52, 0.38) : vec3(1.05, 1.02, 0.97);
  // seen edge on a roof is a sliver of the wall's top: far off it takes the wall's colour, a hint of tile left
  cRoof = mix(cRoof, cFace, 0.7 * cFar);
  vec3 cTgt = mix(cFace, cRoof * mix(mix(0.6, 1.0, cFar), 1.1, smoothstep(0.2, 0.8, cSun)), vCityTop);
  // Far off the block's own colour is what tells it from the hills (the haze in front of it is a thin veil on a lit white wall, not half
  // of it): the lift no longer waits for the fog amount there
  float cK = mix(min(fogFactor * mix(${GRAIN_LIFT[0].toFixed(2)}, ${GRAIN_LIFT[1].toFixed(2)}, vCityRk), ${GRAIN_LIFT_MAX.toFixed(2)}), ${GRAIN_FAR_LIFT.toFixed(2)}, cFar);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, cTgt, cK * (1.0 - uRankNight));`

/**
 * LV4: the distant blocks' place rank (aRank, 0..1 per instance): taller with distance (the skyline), lifted toward the pale town
 * colour after the fog by the rank (bigger places read brighter than villages), and aglow at night in step with the rank
 */
export function withCityRank<M extends THREE.MeshLambertMaterial>(m: M, grain = false): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uRankNight = NIGHT_UNIFORMS.night
    const grow = 'transformed.y = transformed.y * cityGrow'
    if (!sh.vertexShader.includes(grow)) throw new Error('far-urban: city grow anchor missing')
    sh.vertexShader = `attribute vec3 aRank;\nvarying float vCityRk;\n${grain ? 'varying float vCityDie;\n' : ''}` + sh.vertexShader
      .replace(grow, `${grow} * (1.0 + ${SKY_EXAG.toFixed(2)} * smoothstep(3000.0, 28000.0, length(cityD)) * (0.7 + 0.5 * aRank.x) * aRank.y * (1.0 - aRank.z))`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvCityRk = aRank.x;${grain ? GRAIN_DIE_GLSL : ''}`)
    const post = grain ? GRAIN_FACE_GLSL : FACE_GLSL
    sh.fragmentShader = `uniform float uRankNight;\nvarying float vCityRk;\n${grain ? 'varying float vCityDie;\n' : ''}` + sh.fragmentShader
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance += ${LIGHTS} * (vCityRk * vCityRk * (1.0 - vCityTop) * uRankNight * 0.5);`,
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
#ifdef USE_FOG
{
${post}
  gl_FragColor.rgb = mix(gl_FragColor.rgb, ${LIGHTS} * 0.9, cK * uRankNight * 0.3);
}
#endif`,
      )
  }
  m.customProgramCacheKey = () => `${prevKey}|city-rank${grain ? '-grain' : ''}`
  return m
}

/** The far ground's and ring's town piece (needs the aUrban attribute, the vertex's built share; the colour is in the vertex colours) */
export function withUrbanFar<M extends THREE.MeshLambertMaterial>(m: M, grain = false): M {
  if (!grain) return urbanPiece(m, 'urban-far', { pars: 'attribute float aUrban;\nvarying float vUrban;\n', main: 'vUrban = aUrban;' }, { pars: 'varying float vUrban;\n', share: 'vUrban', fade: '1.0' }, false, false)
  // LV7: the share from the fine map where it reaches (a crisp town edge, 150 m texels, mipmapped), the vertex's own beyond; the
  // town colour is laid here too (far-rings.ts leaves it out of the vertex colours with the grain on)
  return urbanPiece(
    m,
    'urban-far-grain',
    { pars: 'attribute float aUrban;\nvarying float vUrban;\n', main: 'vUrban = aUrban;' },
    {
      pars: 'varying float vUrban;\nuniform sampler2D uUrbMap;\nuniform vec4 uUrbMapO;\n',
      share: `mix(vUrban, texture2D(uUrbMap, (vUrbW.xz - uUrbMapO.xy) / (uUrbMapO.z * uUrbMapO.w)).r, ${MAP_INSIDE('vUrbW')})`,
      fade: '1.0',
    },
    true,
    false,
    true,
  )
}

/** 1 inside the near map, easing to 0 over its last 4 texels (GLSL; `p` is the world position) */
const MAP_INSIDE = (p: string) => `smoothstep(0.0, uUrbMapO.z * 4.0, min(min(${p}.x - uUrbMapO.x, ${p}.z - uUrbMapO.y), uUrbMapO.z * uUrbMapO.w - max(${p}.x - uUrbMapO.x, ${p}.z - uUrbMapO.y)))`

/** The near map: the built share on a square about the far build's centre, for the cells' ground (R0 / R1 terrain) */
export const URBAN_MAP_N = 320
export const URBAN_MAP_CELL_M = 125
/** The cells' ground turns to town from this far from the camera (the rider's own streets keep their ground) */
export const URBAN_MAP_FROM_M = 1800
export const URBAN_MAP_FULL_M = 4500
/** LV7: with the grain on the map reaches the whole far reach (115 km a side at 150 m: the far ground's town edge comes from it) */
export const GRAIN_MAP_N = 768
export const GRAIN_MAP_CELL_M = 150
/** LV8: the town map's anisotropic filter with the grain on (one 768 px R8 texture, read by the far ground only past the near cells) */
export const GRAIN_MAP_ANISO = 8

export const URBAN_MAP_UNIFORMS = {
  uUrbMap: { value: blankMap() },
  /** x0, z0 of the map's corner, the texel size, the texels a side */
  uUrbMapO: { value: new THREE.Vector4(0, 0, URBAN_MAP_CELL_M, 1) },
  /** The sea's level in the scene (FarRings' seaY) for the coast line */
  uUrbSeaY: { value: 0 },
}

function blankMap(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(1), 1, 1, THREE.RedFormat, THREE.UnsignedByteType)
  t.needsUpdate = true
  return t
}

let mapBytes: Uint8Array | null = null

/** Fill the near map about (cx, cz) from the held boxes, in slices; swapped in whole when done */
export function* fillUrbanMap(urban: UrbanGrids, cx: number, cz: number, grain = false): Generator<void, void, unknown> {
  const N = grain ? GRAIN_MAP_N : URBAN_MAP_N
  const cell = grain ? GRAIN_MAP_CELL_M : URBAN_MAP_CELL_M
  const x0 = cx - (N * cell) / 2
  const z0 = cz - (N * cell) / 2
  const bytes = new Uint8Array(N * N)
  for (let j = 0; j < N; j++) {
    if (j % 16 === 15) yield
    const z = z0 + (j + 0.5) * cell
    for (let i = 0; i < N; i++) bytes[j * N + i] = Math.round(255 * Math.min(1, urban.density(x0 + (i + 0.5) * cell, z, 150)))
  }
  const u = URBAN_MAP_UNIFORMS
  let t = u.uUrbMap.value
  if (!mapBytes || t.image.width !== N) {
    mapBytes = bytes
    t = new THREE.DataTexture(mapBytes, N, N, THREE.RedFormat, THREE.UnsignedByteType)
    // LV7: the far ground reads the map at grazing angles too: mipmapped there, so the town edge does not shimmer
    t.minFilter = grain ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter
    t.magFilter = THREE.LinearFilter
    t.generateMipmaps = grain
    // LV8: a far town is seen two degrees down: a plain mip blurs its 150 m texels over the 2 km a pixel spans in depth (a dense centre
    // reads as a thin suburb), the anisotropic one keeps the share across (the hardware clamps it to what it has; off without the grain)
    if (grain) t.anisotropy = GRAIN_MAP_ANISO
    t.unpackAlignment = 1
    u.uUrbMap.value.dispose()
    u.uUrbMap.value = t
  } else {
    mapBytes.set(bytes)
  }
  t.needsUpdate = true
  u.uUrbMapO.value.set(x0, z0, cell, N)
}

/** The cells' ground (R0 / R1 terrain) turned to town from the near map, past URBAN_MAP_FROM_M from the camera; far cities on only */
export function withUrbanMap<M extends THREE.MeshLambertMaterial>(m: M, grain = false): M {
  return urbanPiece(
    m,
    grain ? 'urban-map-grain' : 'urban-map',
    { pars: '', main: '' },
    {
      pars: 'uniform sampler2D uUrbMap;\nuniform vec4 uUrbMapO;\n',
      share: 'texture2D(uUrbMap, (vUrbP.xz - uUrbMapO.xy) / (uUrbMapO.z * uUrbMapO.w)).r * step(0.0, min(min(vUrbP.x - uUrbMapO.x, vUrbP.z - uUrbMapO.y), uUrbMapO.z * uUrbMapO.w - max(vUrbP.x - uUrbMapO.x, vUrbP.z - uUrbMapO.y)))',
      fade: `smoothstep(${URBAN_MAP_FROM_M.toFixed(1)}, ${URBAN_MAP_FULL_M.toFixed(1)}, urbDist)`,
    },
    true,
    true,
    grain,
  )
}

/** withUrbanMap when far cities are on, else the material as it is (the ride's default) */
export const urbanGround = <M extends THREE.MeshLambertMaterial>(m: M): M => (urbanFarOn() ? withUrbanMap(m, cityGrainOn()) : m)
