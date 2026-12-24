// World v2 S4: a street names its region. One facade style per building (the painted biome row of its place, packed beside the window frame
// `aWin`, lib/world3d/facade-rules.ts), painted in the fragment stage over the wall: a shop band on the ground floor of a town core, balcony
// shadow and rail, shutters (shut over one window in four), an eave shadow; and the roof of the region (low tiles with a ridge on the earth
// and Mediterranean rows, steep slate with deep eaves on the alpine rows, the zinc mansard of a city block), drawn by the generator.
//
//   - 0 draw calls and no new attribute: the style, the floors, the core and geometry bits ride in the spare bits of the Int16 frame
//   - the box, the windowed twin and the geometry-window house of one building get the SAME decision (made once per building, handed to both
//     addHouse calls), so the P16 swap never changes the style; the window grid is not drawn on geometry walls, the facade is
//   - every colour comes from a palette row (PALETTES) times a scale; no literal colour lives in this file or in facade-rules.ts
//   - ?w3dfacade=off (w3ddev, or a dev build) returns today's shaders and roofs byte for byte (no define, no option, legacy patch)
//
// ALU per facade fragment over the P17 grid (S4b, counted from the source, scalar ops): the packed fields are decoded in the vertex stage and leave
// as two flat varyings (0 decode in the fragment); one bay hash serves shops (mod 3) and shutters (mod 4) and only runs on a core's ground floor
// or in a shutter bay's neighbourhood; the balcony shade only near a slab; the eave is a clamped ramp. A plain wall pixel (northern, alpine) is about
// +19, a Mediterranean wall pixel between the bays about +27, inside a shuttered bay about +45, a shop pixel about +60 (the boxes only run there).
import { PALETTES } from '../shared/biome-palette'
import { hexToLinear, type HouseFacade, type HouseKind, type HouseRoofOpt, type Rgb } from '../shared/buildings'
import { CORE_GRID_M, coreThreshold, FACADE_ROWS, facadeStyleOfBiome, SLATE_ROWS, TILE_ROWS, PARIS_MIN_FLOORS } from '../shared/facade-rules'
import { engineDebug } from '../engine/debug'

/** ?w3dfacade=off with the dev hooks on: today's shaders and roofs (read where the house material is built and where a cell's houses are chosen) */
export function facadeOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dfacade') === 'off' && (dev || q.has('w3ddev'))
}
export function facadeOff(): boolean {
  return engineDebug().facadeOff
}

// ---------- colours: rows times scales ----------

const chroma = (hex: string): number => {
  const n = parseInt(hex.replace('#', ''), 16)
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255
  return Math.max(r, g, b) - Math.min(r, g, b)
}
const scaled = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k]

/** The scales applied to row colours (the only numbers between a row and a facade colour) */
export const FACADE_SCALE = { fascia: 0.4, shutter: 0.7, slate: 0.5, zinc: 0.58, tileMix: 0.25, slateMix: 0.85 } as const

export interface FacadeColours {
  /** The awning stripe: the most chromatic of the row's meadow, conifer, broad, earth and rock */
  accentA: Rgb
  /** The pale stripe: the row's scree */
  accentB: Rgb
  /** The fascia over the shop window and the iron: the conifer, dark */
  fascia: Rgb
  /** Shutters: the broad-leaf, darkened */
  shutter: Rgb
}

/** The facade colours of a style id, derived from its palette row */
export function facadeColours(style: number): FacadeColours {
  const row = PALETTES[FACADE_ROWS[style]]
  const from = [row.meadow, row.conifer, row.broad, row.earth, row.rock]
  const best = from.reduce((a, b) => (chroma(b) > chroma(a) ? b : a))
  return { accentA: hexToLinear(best), accentB: hexToLinear(row.scree), fascia: scaled(hexToLinear(row.conifer), FACADE_SCALE.fascia), shutter: scaled(hexToLinear(row.broad), FACADE_SCALE.shutter) }
}

/** The row colours the roofs of a style are taken toward (see decideFacade) */
export function roofOfStyle(style: number, kind: HouseRoofOpt['kind']): HouseRoofOpt {
  const row = PALETTES[FACADE_ROWS[style]]
  if (kind === 'zinc') return { kind, colour: scaled(hexToLinear(row.haze), FACADE_SCALE.zinc), mix: 1 }
  if (kind === 'slate') return { kind, colour: scaled(hexToLinear(row.rock), FACADE_SCALE.slate), mix: FACADE_SCALE.slateMix }
  return { kind, colour: hexToLinear(row.earth), mix: FACADE_SCALE.tileMix }
}

// ---------- the decision, once per building ----------

export interface FacadeAsk {
  /** The painted biome row of the place ('temperate' where the classifier left it) and its country */
  biome: string
  country: string | null
  core: boolean
  levels: number
  kind: HouseKind
}

/** Cities that raise zinc mansards (the Haussmann block): France only; other countries keep the roofs they have */
export const MANSARD_COUNTRIES: readonly string[] = ['FR']

export function decideFacade(a: FacadeAsk): HouseFacade {
  const style = facadeStyleOfBiome(a.biome)
  let roof: HouseRoofOpt | undefined
  if (a.kind !== 'shed') {
    if (a.core && a.levels >= PARIS_MIN_FLOORS && a.country !== null && MANSARD_COUNTRIES.includes(a.country)) roof = roofOfStyle(style, 'zinc')
    else if (SLATE_ROWS.includes(style)) roof = roofOfStyle(style, 'slate')
    else if (TILE_ROWS.includes(style)) roof = roofOfStyle(style, 'tile')
  }
  return { style, core: a.core, roof }
}

/** Triangles a regional roof adds to a plain box house at most (a ridge strip: 4; a zinc mansard over a gable: 14) */
export const ROOF_EXTRA_TRIS: Record<HouseRoofOpt['kind'], number> = { tile: 4, slate: 4, zinc: 14 }
/** The most extra roof triangles one cell takes before the rest keep today's roofs (the brief: at most +10k tris per dense cell) */
export const ROOF_EXTRA_CAP = 9000

// ---------- what a cell tells (info.facade) and what the harness reads (sky.info().facade) ----------

export interface FacadeInfo {
  /** Houses by facade style id (FACADE_ROWS order) */
  styles: number[]
  /** Houses in a town core */
  core: number
  roofs: { tile: number; slate: number; zinc: number }
  /** The extra roof triangles over today's roofs (estimated per roof kind) */
  roofTris: number
}

export const emptyFacadeInfo = (): FacadeInfo => ({ styles: FACADE_ROWS.map(() => 0), core: 0, roofs: { tile: 0, slate: 0, zinc: 0 }, roofTris: 0 })

/** The live cells' facades summed: kept for sky.info().facade, and returned as the harness attribute text */
export const FACADE_STATE: FacadeInfo = emptyFacadeInfo()

export function facadeTally(cells: Iterable<FacadeInfo | undefined>): string {
  const t = emptyFacadeInfo()
  for (const c of cells) {
    if (!c) continue
    c.styles.forEach((n, i) => (t.styles[i] += n))
    t.core += c.core
    t.roofs.tile += c.roofs.tile
    t.roofs.slate += c.roofs.slate
    t.roofs.zinc += c.roofs.zinc
    t.roofTris += c.roofTris
  }
  Object.assign(FACADE_STATE, t)
  return `styles=${t.styles.join('/')} core=${t.core} roofs=${t.roofs.tile}t/${t.roofs.slate}s/${t.roofs.zinc}z +${t.roofTris}tris`
}

// ---------- the city-core test ----------

export interface CoreIndex {
  /** Footprints on a 80 m grid by first vertex */
  at(x: number, z: number): number
  /** Footprints in the 3 x 3 block of grid cells around a point */
  around(x: number, z: number): number
}

export function coreIndex(rings: ReadonlyArray<{ ring: ReadonlyArray<readonly [number, number]> }>): CoreIndex {
  const cnt = new Map<number, number>()
  const key = (gx: number, gz: number) => gx * 100_003 + gz
  for (const b of rings) {
    const k = key(Math.floor(b.ring[0][0] / CORE_GRID_M), Math.floor(b.ring[0][1] / CORE_GRID_M))
    cnt.set(k, (cnt.get(k) ?? 0) + 1)
  }
  return {
    at: (x, z) => cnt.get(key(Math.floor(x / CORE_GRID_M), Math.floor(z / CORE_GRID_M))) ?? 0,
    around: (x, z) => {
      const gx = Math.floor(x / CORE_GRID_M)
      const gz = Math.floor(z / CORE_GRID_M)
      let n = 0
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) n += cnt.get(key(gx + i, gz + j)) ?? 0
      return n
    },
  }
}

/** The class of the nearest place within this distance names the cell's settlement (null: none near) */
export const PLACE_REACH_M = 1200

export function nearestPlaceClass(places: ReadonlyArray<{ cls: string; x: number; z: number }>, x: number, z: number): string | null {
  let best: string | null = null
  let bd = PLACE_REACH_M
  for (const p of places) {
    const d = Math.hypot(p.x - x, p.z - z)
    if (d < bd) {
      bd = d
      best = p.cls
    }
  }
  return best
}

/** A building is in a town core when enough footprints stand around it for its settlement's class; villages and hamlets never have one */
export function inCore(index: CoreIndex, places: ReadonlyArray<{ cls: string; x: number; z: number }>, x: number, z: number): boolean {
  return index.around(x, z) >= coreThreshold(nearestPlaceClass(places, x, z))
}

// ---------- the shader ----------

/** Constant tables of the colours by style id, baked into the fragment source (the rows are static) */
function tableGlsl(): string {
  const v = (c: Rgb) => `vec3(${c.map((x) => x.toFixed(4)).join(', ')})`
  const t = (name: string, pick: (c: FacadeColours) => Rgb) =>
    `const vec3 ${name}[${FACADE_ROWS.length}] = vec3[${FACADE_ROWS.length}](${FACADE_ROWS.map((_r, i) => v(pick(facadeColours(i)))).join(', ')});`
  return [t('FC_ACA', (c) => c.accentA), t('FC_ACB', (c) => c.accentB), t('FC_FAS', (c) => c.fascia), t('FC_SHU', (c) => c.shutter)].join('\n')
}

/** Coverage of an anti-aliased box (centre c, half size h) at p, with the pixel size w in the same units */
const FC_FUNCS = `
float fcBox(vec2 p, vec2 c, vec2 h, vec2 w) {
  vec2 e = (h - abs(p - c)) / w;
  return clamp(min(e.x, e.y) + 0.5, 0.0, 1.0);
}
`

let declCache: string | null = null
/** Globals the facade stage needs ahead of main(): the colour tables and the box test */
export function facadeDecl(): string {
  return (declCache ??= `${tableGlsl()}\n${FC_FUNCS}`)
}

/**
 * The vertex stage: decode the packed fields of the frame once per vertex (z > 0 only: a glass pane, an attic pane and a bare vertex keep their
 * tags). Everything the fragment needs per house leaves as two FLAT varyings (no interpolation, no rounding, no decode in the fragment):
 * vFac = (floors, style, core, geo), vFax = (shutter row, balcony row, Paris block, pitch at 1/32 m)
 */
export const FACADE_VERT_GLSL = `
float fcZ = aWin.z;
float fcOn = step(0.5, fcZ);
float fcGeo = step(16384.0, fcZ);
fcZ -= 16384.0 * fcGeo;
float fcFl = floor(fcZ / 512.0);
float fcPr = fcZ - 512.0 * fcFl;
float fcW = aWin.w;
float fcCore = step(16384.0, fcW);
fcW -= 16384.0 * fcCore;
float fcSt = floor(fcW / 2048.0);
fcW -= 2048.0 * fcSt;
vWin = vec4(aWin.xy * 0.031250, mix(aWin.z * 0.031250, fcPr * 0.031250, fcOn), mix(aWin.w, fcW, fcOn));
vFac = vec4(fcFl, fcSt, fcCore, fcGeo) * fcOn;
vFax = vec4(step(1.5, fcSt) * step(fcSt, 5.5), step(abs(fcSt - 3.0), 0.5) + step(abs(fcSt - 6.0), 0.5), fcCore * step(4.5, fcFl), fcPr) * fcOn;`

/** The fragment stage, injected after color_fragment in place of P17's grid: the same names (fwMask, fwAvg, fwGeo) for the dusk glow */
export const FACADE_FRAG_GLSL = `
float fwMask = 0.0;
float fwAvg = 0.0;
float fwGeo = step(abs(vWin.z + 1.0), 0.1);
vec2 fwW = max(fwidth(vWin.xy), vec2(1e-4));
// Paint fine joinery on the existing quads. Fade it by projected size
// and distance so the windowed twin can blend back into the plain wall.
if (vWin.z < -.5 && (vWin.z > -2.5 || vWin.z < -4.5)) {
  float trim = (1. - smoothstep(.042, .11, max(fwW.x, fwW.y))) *
               (1. - smoothstep(56., 96., length(vViewPosition)));
  vec2 p = vWin.xy;
  vec2 edge = min(p, 1. - p);
  if (vWin.z > -2.5) {
    // Reflected sky above a darker interior and a painted cross sash.
    vec2 d = abs(p - vec2(.5, .61));
    vec2 sash = 1. - smoothstep(vec2(.014), vec2(.026) + fwW * .65, d);
    float rim = 1. - smoothstep(.023, .044 + fwW.x, min(edge.x, edge.y * 1.25));
    float bars = max(rim, max(sash.x, sash.y)) * trim;
    float sky = smoothstep(.34, .88, p.y + (p.x - .5) * .36);
    float diagGlint = smoothstep(.70, .92, 1.0 - abs(p.y * .78 + p.x * .62 - .82)) * .45;
    diffuseColor.rgb += (vec3(.11, .24, .42) * sky + vec3(.22, .34, .48) * diagGlint) * trim;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.84, .80, .72), bars * .90);
    fwGeo *= 1. - bars;
  } else if (vWin.z > -5.5) {
    float panel = fcBox(vec2(p.x, fract(p.y * 2.)), vec2(.5), vec2(.355, .385), fwW * vec2(1., 2.));
    float knob = fcBox(p, vec2(.86, .47), vec2(.046, .022), fwW);
    diffuseColor.rgb *= 1. + trim * (.18 - panel * .47);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(.87, .55, .14), trim * knob);
  } else {
    float slat = 1. - smoothstep(.02, .10, fwW.y);
    float inset = fcBox(p, vec2(.5), vec2(.38, .44), fwW);
    float hinge = fcBox(vec2(p.x, abs(p.y - .5)), vec2(.5, .32), vec2(.44, .021), fwW);
    diffuseColor.rgb *= 1. + trim * (.13 - inset * (.15 + slat * .38 * step(.67, fract(p.y * 9.))) - hinge * .58);
  }
}
// Field walls use the spare negative tags (-3 face, -4 coping). Their
// courses follow the crest on slopes and fade before the seams alias.
if (vWin.z < -2.5 && vWin.z > -4.5) {
  float depth = vWin.y;
  float px = max(fwW.x, fwW.y);
  float keep = 1. - smoothstep(.035, .20, px);
  float course = floor((depth - .145) * 4.);
  float cap = 1. - step(.145, depth);
  float size = mix(.5, 1., cap);
  float u = vWin.x / size + .5 * mod(course, 2.);
  float tone = fract(dot(vec2(mod(floor(u), 256. / size), course), vec2(.618, .382)));
  float joint = abs(fract(u + .5) - .5) * size;
  float bed = abs(fract((depth - .145) * 4. + .5) - .5) * .25;
  float seam = 1. - smoothstep(.002, .018 + px, mix(min(joint, bed), joint, cap));
  float lip = 1. - smoothstep(.01, .045 + px, abs(depth - .16));
  float patina = smoothstep(.46, .84, depth);
  diffuseColor.rgb *= mix(vec3(1., .94, .81), vec3(.55, .57, .49), patina);
  diffuseColor.rgb *= 1. + keep * (.32 * (tone - .5) - .27 * seam - .23 * lip + .15 * cap);
}
// Negative metres are below the door threshold. Use the existing
// wall frame for staggered stone courses on both meshes, with no
// extra texture reads. Keep the cellar lights out of the glow mask.
if (vWin.z > 0.0 && vWin.y < 0.0 && vFac.x > .5) {
  float depthM = -vWin.y;
  vec3 stone = diffuseColor.rgb;
  if (vFac.w < .5) stone *= vec3(.64, .62, .60);
  float px = max(fwW.x, fwW.y);
  if (px < .21) {
    vec2 grid = vec2(vWin.x * 1.25, (depthM - .2) * 2.5);
    grid.x += .5 * mod(floor(grid.y), 2.0);
    float tone = fract(dot(floor(grid), vec2(.382, .723)));
    vec2 joint = (.5 - abs(fract(grid) - .5)) * vec2(.8, .4);
    float seam = 1.0 - smoothstep(.0, .018 + px, min(joint.x, joint.y));
    float keep = 1.0 - smoothstep(.045, .21, px);
    stone *= 1.0 + keep * (.18 * (tone - .5) - .24 * seam);
    vec2 cellar = vec2((fract(vWin.x / vWin.z) - .5) * vWin.z, depthM - .67);
    float rim = fcBox(cellar, vec2(0.), vec2(.50, .355), fwW);
    float pane = fcBox(cellar, vec2(0.), vec2(.42, .28), fwW);
    float bar = fcBox(cellar, vec2(0.), vec2(.026, .28), fwW);
    stone *= 1.0 + keep * (.22 * rim - .98 * pane + .47 * bar);
    // The downhill side of a house can expose a whole lower storey.
    // Recess tall windows below the vents, aligned with the upper bays.
    // Between the arches, let the original masonry show through.
    if (depthM > 1.1 && depthM < 3.55 && vWin.z > 2.12) {
      vec2 bay = vec2(cellar.x, depthM - 2.42);
      float crown = max(0., -bay.y - .30);
      float x2 = bay.x * bay.x;
      float shape = mix(abs(bay.x), sqrt(x2 + crown * crown), vFax.x);
      float inset = max(shape - .54, max(bay.y - .74, -bay.y - .84));
      float opening = 1. - smoothstep(-px, px, inset);
      float surround = 1. - smoothstep(.10 - px, .10 + px, inset);
      float upright = 1. - smoothstep(.015, .048 + px, abs(bay.x));
      float crossbar = 1. - smoothstep(.018, .052 + px, abs(bay.y + .28));
      float sill = fcBox(bay, vec2(0., .80), vec2(.72,.067), fwW);
      float bars = max(upright, crossbar);
      stone *= 1. + keep * (.26 * surround + .23 * sill - opening * (1.01 - .39 * bars));
    }
  }
  float coping = 1.0 - smoothstep(.20 - fwW.y, .20 + fwW.y, depthM);
  float shade = 1.0 - smoothstep(.20, .41, depthM);
  diffuseColor.rgb = stone * (1.0 + .50 * coping - .24 * shade);
}
if (vWin.z > 0.0 && vWin.y >= 0.0) {
  float fwCode = floor(vWin.w + 0.5);
  float fwDoor = floor(fwCode / 256.0) - 1.0;
  float fwFl = (fwCode - 256.0 * (fwDoor + 1.0)) / 16.0;
  float fwK = floor(vWin.x / vWin.z);
  float fwF = floor(vWin.y / fwFl);
  vec2 fwC = vec2(vWin.x - (fwK + 0.5) * vWin.z, vWin.y - fwF * fwFl - 1.475);
  vec2 fwE = (vec2(0.50, 0.625) - abs(fwC)) / fwW;
  float fwIn = clamp(min(fwE.x, fwE.y) + 0.5, 0.0, 1.0);
  float fwPx = min(1.00 / fwW.x, 1.25 / fwW.y);
  float fwKeep = smoothstep(1.5, 3.0, fwPx);
  float fwHas = (fwF < 0.5 && abs(fwK - fwDoor) < 0.5) ? 0.0 : 1.0;
  float fcFl = vFac.x;
  float fcCv = vWin.y - fwF * fwFl;
  vec2 fcP = vec2(vWin.x - (fwK + 0.5) * vWin.z, fcCv);
  // the window's neighbourhood: only here (or when the grid is a far average) does a shutter hash run
  float fcReg = step(abs(fcP.x), 1.0) * step(abs(fcCv - 1.475), 0.75);
  float fcShop = 0.0;
  float fcShut = 0.0;
  if (fwHas > 0.5 && fcFl > 0.5) {
    float fcGround = vFac.z * (1.0 - step(0.5, fwF));
    float fcGate = vFax.x * max(fcReg, 1.0 - step(0.99, fwKeep));
    if (fcGround + fcGate > 0.5) {
      // one hash of the bay for both: a shop in one bay of three on a core's ground floor, a shut window in one of four
      float fcH = fwK * 5.0 + fwF * 11.0 + vFax.w * 7.0 + fcFl * 3.0;
      if (fcGround > 0.5) fcShop = step(mod(fcH, 3.0), 0.5);
      if (fcGate * (1.0 - fcShop) > 0.5) fcShut = step(mod(fcH, 4.0), 0.5);
    }
  }
  float fcPaint = max(fcShop, fcShut);
  float fcGrid = fwHas * (1.0 - fcPaint) * (1.0 - vFac.w);
  float fwShare = 1.250 / (vWin.z * fwFl);
  fwMask = fwIn * fwKeep * fcGrid;
  fwAvg = fwShare * (1.0 - fwKeep) * fcGrid;
  vec3 fcWall = diffuseColor.rgb;
  vec3 fcPane = fcWall * 0.2 + vec3(0.010, 0.016, 0.028);
  if (fcFl > 0.5) {
    vec3 fcCol = fcWall;
    // the eave shadow under the cornice (a linear ramp over the top 0.55 m; towers of 31 floors and more have none)
    float fcShade = clamp(1.0 - (fcFl * fwFl - vWin.y) * 1.82, 0.0, 1.0) * 0.36 * step(fcFl, 30.5);
    fcShade += (1.0 - smoothstep(0.0, 0.85, vWin.y)) * 0.24;
    // the shadow under a balcony slab and its rail: every floor above the ground on the balcony rows, the 2nd and 5th in a Paris block
    float fcBalHere = 0.0;
    if (vFax.y + vFax.z > 0.5 && (fcCv < 1.0 || fcCv > fwFl - 0.5)) {
      float fcBalNext;
      if (vFax.z > 0.5) {
        fcBalHere = step(abs(fwF - 1.0), 0.5) + step(abs(fwF - 4.0), 0.5);
        fcBalNext = step(abs(fwF), 0.5) + step(abs(fwF - 3.0), 0.5);
      } else {
        fcBalHere = step(0.5, fwF);
        fcBalNext = step(fwF + 1.5, fcFl);
      }
      fcShade += fcBalNext * smoothstep(fwFl - 0.5, fwFl - 0.05, fcCv) * 0.3 + fcBalHere * (1.0 - step(0.1, fcCv)) * 0.4;
    }
    fcCol *= 1.0 - fcShade;
    // The same stone reveal and shadow for painted windows and the
    // glass on the near mesh. Fade subpixel trim before it can shimmer.
    if (fcReg > .5 && fwHas > .5 && fcPaint < .5 && fwPx > 2.6) {
      float frame = fcBox(fcP, vec2(0.0, 1.475), vec2(.60, .73), fwW);
      float sill = fcBox(fcP, vec2(0.0, .79), vec2(.68, .08), fwW);
      float trim = smoothstep(2.6, 7.5, fwPx);
      fcCol = mix(fcCol, fcWall * vec3(.58, .56, .56), trim * frame);
      fcCol = mix(fcCol, fcWall * vec3(1.16, 1.11, 1.04), trim * sill);
    }
    // the window grid: luminous glazed sky-reflecting panes with diagonal glint & painted cross-mullions
    float fwCov = fwMask + fwAvg;
    float fwSkyK = smoothstep(-0.62, 0.58, fwC.y);
    float fwDiagG = smoothstep(0.66, 0.90, 1.0 - abs(fwC.y * 0.85 + fwC.x * 0.72 - 0.18)) * 0.42;
    vec3 fcGlassBase = mix(vec3(0.04, 0.08, 0.15), vec3(0.22, 0.40, 0.60), fwSkyK) + vec3(0.16, 0.26, 0.38) * fwDiagG;
    vec3 fcGlassCol = mix(fcCol * 0.16 + vec3(0.02, 0.04, 0.08), fcGlassBase, smoothstep(1.8, 4.5, fwPx) * fwMask + (1.0 - fwMask) * 0.35);
    float fcMullion = 0.0;
    if (fwMask > 0.01 && fwPx > 3.5) {
      float mV = 1.0 - smoothstep(0.02, 0.042 + fwW.x, abs(fwC.x));
      float mH = 1.0 - smoothstep(0.02, 0.042 + fwW.y, abs(fwC.y - 0.08));
      fcMullion = max(mV, mH) * smoothstep(3.5, 7.5, fwPx) * fwMask;
      fcGlassCol = mix(fcGlassCol, vec3(0.84, 0.80, 0.72), fcMullion * 0.88);
    }
    fcCol = mix(fcCol, fcGlassCol, fwCov);
    int fcI = int(vFac.y);
    if (fcShop > 0.5) {
      float hb = vWin.z * 0.5;
      float gl = fcBox(fcP, vec2(0.0, 1.1), vec2(hb - 0.3, 0.85), fwW);
      float aw = fcBox(fcP, vec2(0.0, 2.2), vec2(hb - 0.15, 0.25), fwW);
      float fa = fcBox(fcP, vec2(0.0, 2.6), vec2(hb - 0.15, 0.15), fwW);
      vec3 awC = mix(FC_ACB[fcI], FC_ACA[fcI], step(0.5, fract(vWin.x / 0.36))) * 0.92;
      vec3 faC = FC_FAS[fcI];
      vec3 mean = (fcPane + awC + faC) * 0.3333;
      float cov = clamp(gl + aw + fa, 0.0, 1.0);
      fcCol = mix(fcCol, fcPane, gl * fwKeep);
      fcCol = mix(fcCol, awC, aw * fwKeep);
      fcCol = mix(fcCol, faC, fa * fwKeep);
      fcCol = mix(fcCol, mean, cov * (1.0 - fwKeep) * 0.8);
    } else if (vFax.x * fwHas * fcReg > 0.5) {
      // shutters: two leaves beside the window (the pixels between the bays never run the boxes)
      float region = fcBox(fcP, vec2(0.0, 1.475), vec2(0.98, 0.625), fwW);
      float inner = fcBox(fcP, vec2(0.0, 1.475), vec2(0.54, 0.7), fwW);
      float cov = region * (1.0 - (1.0 - fcShut) * inner);
      // One paint mix per facade, stable across the detailed twin,
      // with horizontal slats that fade before they become subpixel.
      float variant = fract(vFax.w * .38197 + vFac.x * .27);
      float slat = step(.58, fract(fcCv * 6.)) * (1. - smoothstep(.03, .10, fwW.y));
      vec3 shC = mix(FC_SHU[fcI], FC_ACB[fcI] * .64, .48 * variant) * (1. - .18 * slat);
      float gap = 1. - smoothstep(.008,.025 + fwW.x,abs(fcP.x));
      float seam = max(gap * fcShut, step(.566, abs(fcP.y - 1.475)));
      shC *= 1. - seam * .45 * smoothstep(5., 12., fwPx);
      fcCol = mix(fcCol, shC, cov * fwKeep);
    }
    // the balcony rail (thin: it fades with the windows)
    if (fcBalHere > 0.5 && fcCv < 1.1) {
      float railing = fcBox(fcP, vec2(0.0, 0.94), vec2(vWin.z, 0.04), fwW);
      if (vFax.y > .5 && fwPx > 5.) {
        float post = abs(fract(vWin.x * 4.) - .5) * .25;
        float iron = (1. - smoothstep(.012,.026 + fwW.x,post)) * step(.12,fcCv) * step(fcCv,.93);
        railing = max(railing, iron * smoothstep(5., 14., fwPx));
      }
      fcCol = mix(fcCol, FC_FAS[fcI] * .53, railing * fwKeep);
    }
    diffuseColor.rgb = fcCol;
  } else {
    float fwCov = fwMask + fwAvg;
    float fwSkyF = smoothstep(-0.62, 0.58, fwC.y);
    vec3 fwGlassF = mix(vec3(0.04, 0.08, 0.15), vec3(0.20, 0.36, 0.56), fwSkyF);
    diffuseColor.rgb = mix(diffuseColor.rgb, fwGlassF, fwCov);
  }
}
`
