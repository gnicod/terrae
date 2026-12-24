// One road material for every road (asphalt by default; surfaces from lib/world3d/surface.ts): our route's geometry and the side roads painted into the
// terrain share the colour, a fine world-space grain, a slow tone variation and the sun
// sheen, all from the same GLSL, so the two read as one material at a junction mouth.

import * as THREE from 'three'
import type { PaintAtlas } from '../shared/road-paint'
import { PAGE_M, SLOT_TX, EDGE_RANGE_M, LAT_RANGE_M, ALONG_RANGE_M, DASH_HALF_W_M, SURF_SINGLE, SURF_TRACK_DIRT, SURF_TRACK_GRAVEL } from '../shared/road-paint'
import { ASPHALT, DIRT, GRAVEL } from '../shared/roads'
import { DASH, SHOULDER } from './road-mesh'
import type { SeasonLook } from '../shared/season'
import { LIFE_UNIFORMS, SNOW_UNIFORMS } from './gouache'
import { reviewSurface, SURFACE_BY_PAINT, SURFACE_ID } from '../shared/surface'

/** Side roads under the review override (?w3dsurface=<surface>; 'test' leaves them as painted): an id, or -1 */
function paintSurfaceOverride(): number {
  const o = reviewSurface()
  return o && o !== 'test' ? SURFACE_ID[o] : -1
}

/** Shared by the road materials: the sun direction in view space (updated each frame) */
/**
 * sunDirView: the sun in view space. wet: how wet the asphalt is after live rain (0 dry .. 1
 * soaked; High and up only, world-scene.ts), wetSky: the sky it mirrors
 */
export const ROAD_UNIFORMS = { sunDirView: { value: new THREE.Vector3(0, 1, 0) }, wet: { value: 0 }, wetSky: { value: new THREE.Color('#b8c4d0') } }

/** World-space grain (14 cm cells) times a slow tone variation (28 m), identical on every road surface */
const TONE_GLSL = `
float rpHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float rpNoise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(rpHash(i), rpHash(i + vec2(1.0, 0.0)), f.x), mix(rpHash(i + vec2(0.0, 1.0)), rpHash(i + vec2(1.0, 1.0)), f.x), f.y); }
float roadTone(vec2 w) { float gr = fract(sin(dot(floor(w * 7.0), vec2(12.9898, 78.233))) * 43758.5453);
  return (0.965 + gr * 0.07) * (0.965 + 0.07 * rpNoise(w / 28.0)); }
uniform float rdWet;
uniform vec3 rdWetSky;
// Wet asphalt: darker (water fills the grain), a grazing mirror of the sky and a long sun streak,
// patchy (puddles in the low spots, drier crowns): gl_FragColor = gl_FragColor * w.x + w.yzw
vec4 roadWet(vec3 n, vec2 w) {
  if (rdWet <= 0.0) return vec4(1.0, 0.0, 0.0, 0.0);
  float patchy = rdWet * mix(0.65, 1.0, smoothstep(0.35, 0.7, rpNoise(w / 6.0)));
  vec3 v = normalize(vViewPosition);
  float fres = pow(1.0 - max(dot(normalize(n), v), 0.0), 4.0);
  vec3 hv = normalize(sunDirView + v);
  float streak = pow(max(dot(normalize(n), hv), 0.0), 220.0) * 1.6 + pow(max(dot(normalize(n), hv), 0.0), 30.0) * 0.12;
  // Puddles: a few small mirrors of the sky in the low spots
  float pud = smoothstep(0.7, 0.77, rpNoise(w / 1.8 + 11.0)) * rdWet;
  vec3 add = (rdWetSky * (0.02 + 0.3 * fres * fres) + vec3(1.0, 0.95, 0.88) * streak) * patchy + rdWetSky * 0.22 * pud;
  return vec4(mix(1.0, 0.5, patchy) * mix(1.0, 0.55, pud), add);
}
vec3 roadSheen(vec3 n) { vec3 hv = normalize(sunDirView + normalize(vViewPosition)); float sp = pow(max(dot(normalize(n), hv), 0.0), 48.0); return vec3(1.0, 0.93, 0.8) * sp * 0.16; }
`

/**
 * Road surfaces (lib/world3d/surface.ts ids): procedural, no textures. uv = (lateral metres from
 * the centre, metres along), halfW = half the carriageway, w = world x-z. Fine patterns fade to
 * their average colour where they would alias (far away), and so does the bump.
 *   0 asphalt (the vertex / paint colour), 1 concrete slabs with joints, 2 compacted gravel (ochre,
 *   two worn wheel tracks, a grassy crown, a frayed edge), 3 cobbles / setts (Roubaix rows across
 *   the road, stones by value, mortar, a domed bump), 4 town paving (running-bond pavers),
 *   5 unpaved path (dirt, one worn line, grass creeping in from the edges)
 */
const BRUSH_ASPHALT = `  if (id < 0.5) {
    // Brush patches run along the carriageway. Fade the narrow bands with distance.
    float brush = (rpNoise(uv * vec2(2.6, 0.16)) - 0.5) * rsFade(uv, vec2(.4, 6.));
    // Blend fine aggregate with a softer wash. A square grid of hash
    // samples alone reads like paving stones from the chase camera.
    float grain = (rpHash(floor(w * 39.0)) - 0.5) * rsFade(w, vec2(0.035)) * .42
      + (rpNoise(w * 3.7) - 0.5) * rsFade(w, vec2(.27)) * .55;
    // Paired tyre paths follow the bend. Narrow lanes share one pair.
    float wander = .24 * (rpNoise(w * .084) - .5);
    float lane = halfW * .5 * smoothstep(2.0, 2.7, halfW);
    float trackDist = abs(abs(abs(uv.x + wander) - lane) - min(.77, halfW * .43));
    float polish = (1. - smoothstep(.045,.41,trackDist + brush * .13))
      * rsFade(uv,vec2(.55,8.)) * (.68 + .32 * rpNoise(w * .28));
    // Occasional narrow resurfacing cuts, with a warmer feather of grit
    // where the asphalt meets the shoulder. Anchor them in road metres.
    float station = uv.y / 19.0;
    float key = rpHash(vec2(floor(station), 3.2));
    float centre = (fract(key * 47.0) - 0.5) * halfW * 1.58;
    vec2 dist = abs(vec2(uv.x - centre, fract(station) - 0.5));
    float seam = max(dist.x - .14 - fract(key * 29.) * .32, (dist.y - .053 - fract(key * 31.) * .09) * 19.);
    float edgeWidth = clamp(fwidth(uv.x) + fwidth(uv.y) * .08, .025, .24);
    float seal = (1.0 - smoothstep(-edgeWidth, edgeWidth, seam + grain * 0.065)) * step(0.77, key);
    float bead = (1.0 - smoothstep(.018, .018 + edgeWidth, abs(seam + brush * .07))) * step(.77, key);
    // A repaired longitudinal split bends twice inside a 19 m panel.
    // Fade down to its pixel coverage before the centreline shimmers.
    float splitY = fract(station);
    float jog = abs(fract(uv.y * .83 + key) - .5) - .25;
    float vein = abs(uv.x - centre - .14 * jog - .32 * abs(splitY - .58));
    float crack = (1. - smoothstep(.009, .015 + edgeWidth, vein))
      * smoothstep(.14,.28,.6 - dist.y) * step(.54, key) * (1. - step(.74, key))
      * (1. - smoothstep(.026,.11,edgeWidth));
    // Faded aggregate catches the sun beside the darker repair seam.
    float grit = (.085 + .17 * grain) * polish;
    float verge = smoothstep(halfW - 0.49, halfW, abs(uv.x) + 0.16 * brush + .084 * grain);
    float chipNear = 1.0 - smoothstep(10.0, 42.0, length(vViewPosition));
    float chipFade = rsFade(w, vec2(0.08)) * chipNear;
    if (chipFade > 0.01) {
      rsH = rpNoise(w * 11.0) * 0.65 + rpNoise(w * 23.0) * 0.35;
      rsBumpK = 0.28 * chipFade;
    }
    vec3 base = asph * vec3(.98, .955, .835) * (1.01 - .24 * polish + .10 * brush + grain * .35);
    return base * (1. - .16 * seal - .19 * bead + grit - .39 * crack)
      * mix(vec3(1.), vec3(.87,.83,.76) + grain * .26, verge);
  }`

const DRYING_TONE = TONE_GLSL.replace(
  'float patchy = rdWet * mix(0.65, 1.0, smoothstep(0.35, 0.7, rpNoise(w / 6.0)));',
  `float soak = smoothstep(0.35, 0.7, rpNoise(w / 6.0));
  float patchy = rdWet * mix(0.65, 1.0, soak) * mix(rdWet, 1.0, soak);`,
).replace('vec3(1.0, 0.95, 0.88) * streak', 'vec3(1.0, 0.91, 0.76) * streak')
  .replace('rdWetSky * 0.22 * pud', 'rdWetSky * (.15 + .19 * fres) * pud')

const SURFACE_GLSL = `
uniform vec3 rsGrassK;
uniform vec3 rsEdgeK;
float rsH = 0.0;
float rsBumpK = 0.0;
float rsMatte = 0.0;
float rsFade(vec2 uv, vec2 cell) { vec2 fw = fwidth(uv) / cell; return 1.0 - smoothstep(0.3, 0.9, max(fw.x, fw.y)); }
vec3 roadSurface(float id, vec2 uv, float halfW, vec3 asph, vec2 w) {
  if (id < 0.5) return asph;
  float ax = abs(uv.x);
  if (id < 1.5) {
    vec3 c = vec3(0.47, 0.455, 0.42);
    float slab = rpHash(vec2(step(0.0, uv.x), floor(uv.y / 6.0)));
    c *= 0.95 + slab * 0.08;
    float dj = min(abs(fract(uv.y / 6.0 + 0.5) - 0.5) * 6.0, ax);
    float joint = (1.0 - smoothstep(0.012, 0.03, dj)) * rsFade(uv, vec2(0.06));
    return mix(c, c * 0.5, joint);
  }
  if (id < 2.5) {
    rsMatte = 1.0;
    vec3 c = vec3(0.43, 0.31, 0.15);
    float track = exp(-pow((ax - 0.85) / 0.32, 2.0));
    float crown = 1.0 - smoothstep(0.25, 0.5, ax);
    float fp = rsFade(w, vec2(0.08));
    float peb = (rpHash(floor(w * 12.0)) - 0.5) * fp;
    c *= 1.0 + peb * mix(0.3, 0.1, track);
    c = mix(c, c * 1.18 + 0.015, track * 0.8);
    c = mix(c, mix(c * 0.8, vec3(0.16, 0.22, 0.07) * rsGrassK, 0.35 + 0.3 * rpNoise(w * 2.5)), crown * 0.7);
    float fray = smoothstep(halfW - 0.7, halfW + 0.05, ax + (rpNoise(w * 1.7) - 0.5) * 0.7);
    return mix(c, mix(c * 0.75, vec3(0.2, 0.25, 0.09) * rsEdgeK, 0.5), fray);
  }
  if (id < 3.5) {
    vec2 sz = vec2(0.24, 0.15);
    float row = floor(uv.y / sz.y);
    vec2 g = vec2(uv.x / sz.x + 0.5 * mod(row, 2.0) + (rpHash(vec2(row, 3.1)) - 0.5) * 0.3, uv.y / sz.y);
    vec2 cell = floor(g);
    vec2 f = fract(g);
    float d = min(min(f.x, 1.0 - f.x) * sz.x, min(f.y, 1.0 - f.y) * sz.y);
    float fade = rsFade(uv, sz * 0.5);
    float v = rpHash(cell);
    vec3 stone = vec3(0.30, 0.285, 0.26) * (0.72 + 0.56 * v) * mix(vec3(1.0), vec3(1.06, 1.0, 0.92), rpHash(cell + 7.0));
    // Wet (rdWet, live or picked rain): mud fills the joints and splashes over the stones toward
    // the edges, the Roubaix look; dry cobbles keep their clean mortar
    float mortar = 1.0 - smoothstep(0.008 + 0.012 * rdWet, 0.02 + 0.014 * rdWet, d);
    rsH = smoothstep(0.0, 0.05, d) * fade;
    rsBumpK = fade;
    vec3 mud = vec3(0.17, 0.12, 0.075);
    vec3 c = mix(stone, mix(vec3(0.14, 0.13, 0.115), mud, rdWet), mortar);
    float splash = rdWet * smoothstep(0.55, 0.8, rpNoise(w * 1.3)) * smoothstep(halfW - 1.2, halfW, ax);
    c = mix(c, mud * (0.9 + 0.2 * rpHash(cell)), splash * 0.85);
    return mix(mix(vec3(0.24, 0.225, 0.2), mud * 1.1, rdWet * 0.4), c, fade);
  }
  if (id < 4.5) {
    vec2 sz = vec2(0.2, 0.1);
    float row = floor(uv.x / sz.y);
    vec2 g = vec2(uv.y / sz.x + 0.5 * mod(row, 2.0), uv.x / sz.y);
    vec2 f = fract(g);
    float d = min(min(f.x, 1.0 - f.x) * sz.x, min(f.y, 1.0 - f.y) * sz.y);
    float fade = rsFade(uv, sz * 0.5);
    vec3 c = vec3(0.37, 0.33, 0.27) * (0.88 + 0.24 * rpHash(floor(g)));
    float joint = 1.0 - smoothstep(0.004, 0.012, d);
    rsH = smoothstep(0.0, 0.02, d) * fade * 0.5;
    rsBumpK = fade * 0.5;
    return mix(vec3(0.38, 0.34, 0.28), mix(c, vec3(0.5, 0.47, 0.4), joint), fade);
  }
  rsMatte = 1.0;
  vec3 c = vec3(0.33, 0.22, 0.11) * (0.9 + 0.2 * rpNoise(w * 3.0));
  float worn = exp(-pow(uv.x / 0.45, 2.0));
  c = mix(c, c * 1.2 + 0.01, worn * 0.7);
  float grass = smoothstep(halfW * 0.35, halfW + 0.1, ax + (rpNoise(w * 2.2) - 0.5) * 0.9);
  return mix(c, vec3(0.15, 0.24, 0.07) * rsEdgeK * (0.85 + 0.3 * rpNoise(w * 5.0)), grass * 0.85);
}
// Derivative bump (no tangents): the surface height h tilts the normal, view space
vec3 rsBumpN(vec3 n, vec3 p, float h, float k) {
  vec3 dpx = dFdx(p); vec3 dpy = dFdy(p);
  vec3 r1 = cross(dpy, n); vec3 r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  vec3 g = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - k * g);
}
`

/**
 * Winter on our road's edges (shoulders and skirts; the carriageway stays clear): snow banks above
 * the snow line, a pale frost below it, with a ragged edge where the bank meets the asphalt
 */
// Shoulders carry -(2 + asphalt half-width), separate from skirts,
// junction openings and traffic islands, which retain the -1 sentinel.
const ROAD_MARGIN = `
if (vRoadUv.z < -2. && vSurf < 1.5) {
  float side = abs(vRoadUv.x) + vRoadUv.z + 2.;
  float spread = max(.01, fwidth(side));
  float dust = rpHash(floor(vRoadW.xz * 12.)) - .5;
  float pebbles = dust * rsFade(vRoadW.xz, vec2(.11));
  float seam = smoothstep(.0,.15,side);
  float wash = rpNoise(vRoadW.xz * 1.4) - .5;
  float verge = smoothstep(.21,.89,side + pebbles * .32 + wash * .64);
  float gutter = 1. - smoothstep(.008,.025 + spread,abs(side - .16));
  float transverse = min(fract(vRoadUv.y / 2.4),1. - fract(vRoadUv.y / 2.4)) * 2.4;
  float joint = (1. - smoothstep(.008,.024 + spread,transverse)) * rsFade(vRoadUv.xy,vec2(.26));
  vec3 bank = mix(vec3(.74, .71, .66),vec3(.30,.39,.19),verge);
  diffuseColor.rgb *= bank * (.59 + .32 * seam + .47 * pebbles + .32 * wash - .21 * gutter - .18 * joint);
  #ifdef RP_STONE
  if (vStone.x > .01) {
    float seamWidth = .06 + .24 * rpNoise(vRoadW.xz * 5.) + .06 * pebbles;
    float roadEdge = smoothstep(seamWidth - .1, seamWidth + .1, side);
    float grain = .68 * rpNoise(vRoadW.xz * 2.7) + .32 * rpNoise(vRoadW.xz * 13.8);
    vec3 chips = vStone.yzw / vStone.x * vec3(.44,.45,.54);
    vec3 gravel = mix(vec3(.125,.12,.115), chips, roadEdge) * (.5 + grain * .98 + .40 * pebbles);
    diffuseColor.rgb = mix(diffuseColor.rgb, gravel, vStone.x);
  }
  #endif
}`

const WINTER_VERGE = `
if (vRoadUv.z < 0.0 && lifeSeason > 7.5 && lifeSeason < 8.5) {
  float rag = rpNoise(vRoadW.xz * 1.3) * 0.6 + rpNoise(vRoadW.xz * 4.0) * 0.4;
  float bank = smoothstep(snowY - 40.0, snowY + 40.0, vRoadW.y) * smoothstep(0.25, 0.55, rag + 0.25);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.92, 0.96), bank * 0.95);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.81, 0.83), (1.0 - bank) * smoothstep(0.35, 0.7, rag) * 0.45);
}
`

/**
 * Road geometry (our route, bridge decks): the shared grain, tone and sheen on the whole
 * surface material (the magenta lines and dashes stay clean, on their own material)
 */
export function roadShading<M extends THREE.MeshLambertMaterial>(m: M, painted = true): M {
  const surface = painted ? SURFACE_GLSL.replace('  if (id < 0.5) return asph;', BRUSH_ASPHALT) : SURFACE_GLSL
  const prev = m.onBeforeCompile
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.sunDirView = ROAD_UNIFORMS.sunDirView
    sh.uniforms.rdWet = ROAD_UNIFORMS.wet
    sh.uniforms.rdWetSky = ROAD_UNIFORMS.wetSky
    sh.uniforms.snowY = SNOW_UNIFORMS.snowY
    sh.uniforms.lifeSeason = LIFE_UNIFORMS.lifeSeason
    sh.uniforms.rsGrassK = ROAD_PAINT.grassK
    sh.uniforms.rsEdgeK = ROAD_PAINT.edgeK
    sh.vertexShader = 'attribute vec3 aRoad;\nattribute float aSurf;\nvarying vec3 vRoadW;\nvarying vec3 vRoadUv;\nvarying float vSurf;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvRoadW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvRoadUv = aRoad;\nvSurf = aSurf;')
    sh.fragmentShader = 'varying vec3 vRoadW;\nvarying vec3 vRoadUv;\nvarying float vSurf;\nuniform vec3 sunDirView;\nuniform float snowY;\nuniform float lifeSeason;\n' + sh.fragmentShader.replace('void main() {', (painted ? DRYING_TONE : TONE_GLSL) + surface + 'void main() {')
      // The surface look on the carriageway only (half width > 0); shoulders and skirts keep their colour
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vRoadUv.z > 0.0) diffuseColor.rgb = roadSurface(floor(vSurf + 0.5), vRoadUv.xy, vRoadUv.z, diffuseColor.rgb, vRoadW.xz);\n' + (painted ? ROAD_MARGIN : '') + WINTER_VERGE)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nif (rsBumpK > 0.0) normal = rsBumpN(normal, -vViewPosition, rsH, 0.012 * rsBumpK);')
      .replace(
        '#include <dithering_fragment>',
        '{ gl_FragColor.rgb *= roadTone(vRoadW.xz); gl_FragColor.rgb += roadSheen(normal) * (1.0 - rsMatte); if (vRoadUv.z > 0.0) { vec4 rw = roadWet(normal, vRoadW.xz); gl_FragColor.rgb = gl_FragColor.rgb * rw.x + rw.yzw * (1.0 - rsMatte); } }\n#include <dithering_fragment>',
      )
  }
  m.customProgramCacheKey = () => painted ? 'fx-road10' : 'fx-road6'
  return m
}

/** The two textures of a baked paint atlas, ready for the terrain material */
export interface PaintTextures {
  ind: THREE.DataTexture
  atlas: THREE.DataTexture
  grid: THREE.Vector4
  size: THREE.Vector2
  dispose(): void
}

export function paintTextures(a: PaintAtlas): PaintTextures {
  const ind = new THREE.DataTexture(a.ind, a.cellsX, a.cellsZ, THREE.RGBAFormat, THREE.UnsignedByteType)
  ind.minFilter = THREE.NearestFilter
  ind.magFilter = THREE.NearestFilter
  ind.generateMipmaps = false
  ind.flipY = false
  ind.needsUpdate = true
  const atlas = new THREE.DataTexture(a.atlas, a.atlasW, a.atlasH, THREE.RGBAFormat, THREE.UnsignedByteType)
  atlas.minFilter = THREE.LinearFilter
  atlas.magFilter = THREE.LinearFilter
  atlas.generateMipmaps = false
  atlas.flipY = false
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping
  atlas.needsUpdate = true
  return {
    ind,
    atlas,
    grid: new THREE.Vector4(a.originX, a.originZ, a.cellsX, a.cellsZ),
    size: new THREE.Vector2(a.atlasW, a.atlasH),
    dispose() {
      ind.dispose()
      atlas.dispose()
    },
  }
}

const lin = (hex: string) => new THREE.Color(hex)

/**
 * The terrain with the side roads painted in (road-paint.ts): asphalt, gravel or dirt,
 * shoulders, centre dashes, with the shared grain, tone and sheen on the paint. Apply
 * before facetted(): the facet shimmer stays off the painted roads. `dash`: the centre dash colour
 * (yellow in the Americas, road-markings.ts)
 */
/** Shared by every painted terrain: the side roads' shoulder colour (the biome's laterite in the tropics) */
const EU_GRASS = new THREE.Color('#5a843a')
const EU_VERGE = new THREE.Color('#5a843a').lerp(new THREE.Color('#7a6a4a'), 0.35)

/**
 * The unpaved looks' grass and edge factors for a look: the biome's grass (and verge: laterite
 * in the tropics) over the European summer greens the surface GLSL is written in; null in
 * Europe's tuned zones (unchanged)
 */
export function unpavedFactors(look: Pick<SeasonLook, 'grass' | 'verge' | 'tuned'>): { grass: THREE.Vector3; edge: THREE.Vector3 } | null {
  if (look.tuned !== false) return null
  const g = new THREE.Color(look.grass.low)
  const e = new THREE.Color(look.grass.low).lerp(new THREE.Color(look.verge ?? look.grass.low), look.verge ? 0.6 : 0)
  const k = (c: THREE.Color, ref: THREE.Color) => new THREE.Vector3(c.r / ref.r, c.g / ref.g, c.b / ref.b)
  return { grass: k(g, EU_GRASS), edge: k(e, EU_VERGE) }
}

export const ROAD_PAINT = {
  shoulder: { value: SHOULDER.clone() },
  // The unpaved looks' grass (a track's crown) and their frayed edges, as a factor over the
  // European greens: the biome's grass and verge in the dry places and the tropics (world-scene)
  grassK: { value: new THREE.Vector3(1, 1, 1) },
  edgeK: { value: new THREE.Vector3(1, 1, 1) },
}

// Far terrain shares the land lighting and cloud wash, without allocating an
// empty road atlas or running the surface shader for every mountain pixel.
export function unpaintedGround<M extends THREE.MeshLambertMaterial>(m: M): M {
  m.userData.paintLand = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.fragmentShader = '#define RP_FACET 0.0\n' + sh.fragmentShader
  }
  m.customProgramCacheKey = () => prevKey + '-unpainted'
  return m
}

export function paintedGround<M extends THREE.MeshLambertMaterial>(m: M, tex: PaintTextures, dash: THREE.Color = DASH): M {
  m.userData.paintLand = true
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, {
      sunDirView: ROAD_UNIFORMS.sunDirView,
      rpInd: { value: tex.ind },
      rpAtlas: { value: tex.atlas },
      rpGrid: { value: tex.grid },
      rpAtlasSize: { value: tex.size },
      rpAsphalt: { value: lin(ASPHALT) },
      rpGravel: { value: lin(GRAVEL) },
      rpDirt: { value: lin(DIRT) },
      rpShoulder: ROAD_PAINT.shoulder,
      rsGrassK: ROAD_PAINT.grassK,
      rsEdgeK: ROAD_PAINT.edgeK,
      rpDash: { value: dash.clone() },
      rpSurfOverride: { value: paintSurfaceOverride() },
    })
    sh.vertexShader = 'varying vec3 vPaintW;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvPaintW = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    const f = (v: number) => v.toFixed(4)
    const head = `varying vec3 vPaintW;
uniform vec3 sunDirView;
uniform sampler2D rpInd;
uniform sampler2D rpAtlas;
uniform vec4 rpGrid;
uniform vec2 rpAtlasSize;
uniform vec3 rpAsphalt;
uniform vec3 rpGravel;
uniform vec3 rpDirt;
uniform vec3 rpShoulder;
uniform vec3 rpDash;
uniform float rpSurfOverride;
float rpMask = 0.0;
float rpFacet = 0.0;
float rpSurfId = ${SURFACE_BY_PAINT}.0;
#define RP_FACET rpFacet
`
    const paint = `
{
  vec4 t = vec4(1.0, 1.0, 1.0, 0.5);
  vec2 g = (vPaintW.xz - rpGrid.xy) / ${f(PAGE_M)};
  vec2 c = floor(g);
  if (c.x >= 0.0 && c.y >= 0.0 && c.x < rpGrid.z && c.y < rpGrid.w) {
    vec4 ind = texelFetch(rpInd, ivec2(c), 0);
    rpSurfId = floor(ind.a * 255.0 + 0.5);
    float sz = floor(ind.b * 255.0 + 0.5);
    if (sz > 0.5) {
      vec2 slot = floor(ind.rg * 255.0 + 0.5);
      float n = ${f(SLOT_TX)} * sz;
      vec2 at = slot * ${f(SLOT_TX)} + 1.0 + (g - c) * (n - 2.0);
      t = textureLod(rpAtlas, at / rpAtlasSize, 0.0);
    }
  }
  float dE = (t.r - 0.5) * ${f(2 * EDGE_RANGE_M)};
  float lat = (t.g - 0.5) * ${f(2 * LAT_RANGE_M)};
  float al = (t.b - 0.5) * ${f(2 * ALONG_RANGE_M)};
  float su = t.a;
  float aaE = clamp(fwidth(dE), 0.004, 1.5) * 0.75;
  float aaL = clamp(fwidth(lat), 0.003, 1.0) * 0.75;
  float aaA = clamp(fwidth(al), 0.003, 1.0) * 0.75;
  // Derivatives stay outside the branch. Even the widest shoulder with
  // antialiasing and edge noise ends before 3 m (1.2 + 1.125 + 0.35).
  if (dE < 3.0) {
    float paved = smoothstep(0.47, 0.53, su);
    // Unpaved looks by band (road-paint.ts SURF_*): tracks (gravel, dirt) and singletrack
    float trk = max(1.0 - smoothstep(0.02, 0.05, abs(su - ${f(SURF_TRACK_GRAVEL)})), 1.0 - smoothstep(0.02, 0.05, abs(su - ${f(SURF_TRACK_DIRT)})));
    float single = 1.0 - smoothstep(0.015, 0.04, abs(su - ${f(SURF_SINGLE)}));
    // Frayed edges: grass and earth eat into an unpaved way (a singletrack more)
    dE += (rpNoise(vPaintW.xz * 1.6) - 0.5) * (1.0 - paved) * mix(0.45, 0.7, single);
    float aaS = mix(0.3 + aaE, aaE, paved);
    float asph = 1.0 - smoothstep(-aaS, aaS, dE);
    // A track's grass middle between the wheel ruts (the ground shows through)
    float mid = 1.0 - smoothstep(0.16, 0.42, abs(lat) + (rpNoise(vPaintW.xz * 2.3) - 0.5) * 0.12);
    asph *= 1.0 - mid * trk * 0.9;
    float shW = max(0.0, (su - 0.5) * 2.4);
    float sh = (1.0 - smoothstep(shW - aaE, shW + aaE, dE)) * (1.0 - asph) * paved;
    vec3 surf = mix(mix(rpGravel, rpDirt, clamp(su * 2.2, 0.0, 1.0)), rpAsphalt, paved);
    // Ruts a little darker and smoother, a singletrack's worn line a little lighter
    surf *= 1.0 - 0.12 * trk * exp(-pow((abs(lat) - 0.75) / 0.25, 2.0));
    surf *= 1.0 + 0.1 * single * exp(-pow(lat / 0.3, 2.0));
    // A surface id for this page (lib/world3d/surface.ts; ${SURFACE_BY_PAINT}: the A channel decides as above), or the review override
    float sid = rpSurfOverride >= 0.0 ? rpSurfOverride : rpSurfId;
    if (sid < ${(SURFACE_BY_PAINT - 0.5).toFixed(1)} && asph > 0.0) { surf = roadSurface(sid, vec2(lat, 0.0) + vec2(0.0, dot(vPaintW.xz, vec2(0.7071))), max(abs(lat) - dE, 0.5), surf, vPaintW.xz); }
    float dash = (1.0 - smoothstep(${f(DASH_HALF_W_M)} - aaL, ${f(DASH_HALF_W_M)} + aaL, abs(lat))) * (1.0 - smoothstep(-aaA, aaA, al)) * asph * paved;
    dash *= 1.0 - smoothstep(140.0, 300.0, length(vViewPosition));
    diffuseColor.rgb = mix(diffuseColor.rgb, rpShoulder, sh);
    diffuseColor.rgb = mix(diffuseColor.rgb, surf, asph);
    diffuseColor.rgb = mix(diffuseColor.rgb, rpDash, dash);
    rpMask = (asph + sh) * (1.0 - dash);
    rpFacet = min(1.0, asph + sh);
  }
}
`
    sh.fragmentShader = head + sh.fragmentShader
      .replace('void main() {', DRYING_TONE + SURFACE_GLSL + 'void main() {')
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + paint)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nif (rsBumpK > 0.0) normal = rsBumpN(normal, -vViewPosition, rsH, 0.012 * rsBumpK * rpMask);')
      .replace(
        '#include <dithering_fragment>',
        'if (rpMask > 0.0) { gl_FragColor.rgb *= mix(1.0, roadTone(vPaintW.xz), rpMask); gl_FragColor.rgb += roadSheen(normal) * rpMask * (1.0 - rsMatte); }\n#include <dithering_fragment>',
      )
  }
  m.customProgramCacheKey = () => prevKey + '-paint'
  return m
}
