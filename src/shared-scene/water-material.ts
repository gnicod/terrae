// The water surface: stylised low-poly, cheap on phones (one draw, no extra pass, no reflection
// render, no texture lookup). Per vertex: depth (surface minus terrain), shore distance (metres to
// the real shore), sea or not, and wFlow (a river's downstream velocity, m/s, x-z; still water
// has none and drifts with the wind; z: this body may freeze at its edges in winter). The
// fragment does the rest:
//   depth tint in three soft bands: turquoise shallows, a teal shelf, deep blue. Terrain DEMs
//     read most lakes flat, so the distance to the shore stands in for the depth there, wobbled so
//     the bands never run parallel to the bank; a lighter band and a soft foam line at the shore
//   low-poly facets: a triangle lattice, each facet tilted its own way and rocking slowly, so the
//     flat surface reads as cut into flat-shaded panes that catch the sky differently
//   banded toon ripples from two noise octaves; on a river they run downstream round every bend
//     (a two-phase flow map) and stretch into streaks, with white water where the river is steep
//   a fresnel toward a three-stop sky (horizon, mid, zenith), its strength per light (dawn and dusk
//     mirror the warm sky, midday shows the water's own colour)
//   the sun's sheen and faceted glints: small facets that flash whole when they face the sun,
//     a narrow lobe at midday, a long road of light toward a low sun; above 1 so the post stack's
//     bright pass blooms them into soft points
//   winter: plates of faceted ice at the edges of small mountain lakes
//   small waves running in to the shore (strong on the sea, faint on lakes), a gentle swell on
//     the open sea that flattens at the shore
// It writes depth and linear colour like everything else, so the post stack tone maps (ACES),
// grades, blooms, hazes and god-rays it with the rest of the world.

import * as THREE from 'three'
import { FX, WIND_DIR, type Light } from './gouache'
import { WATER_COLOUR_IDS, WATER_TINTS } from '../shared/water-palette'

/** time: seconds (slowed under reduced motion, held for paced review shots: lib/world3d/motion.ts); flow: the scene's wind, x-z */
export const WATER_UNIFORMS = { time: { value: 0 }, flow: { value: new THREE.Vector2(WIND_DIR.x, WIND_DIR.y).normalize() } }

const VERT = `#define WC_N ${WATER_COLOUR_IDS.length}

attribute float wDepth;
attribute float wSea;
attribute float wShore;
attribute vec3 wFlow;
attribute float wClass;
uniform float time;
uniform vec2 flow;
uniform vec3 wcS[WC_N];
uniform vec3 wcD[WC_N];
uniform float wcA[WC_N];
uniform float wcM[WC_N];
varying vec3 vWcS;
varying vec3 vWcD;
varying float vWcA;
varying float vWcM;
varying float vDepth;
varying float vSea;
varying float vShore;
varying vec3 vFlow;
varying vec3 vW;
varying vec2 vSlope;
#include <fog_pars_vertex>
void main(){
  vec3 transformed = position;
  // The swell: open sea only, gone at the shore, so the waterline stays where the level puts it
  float swell = wSea * smoothstep(6.0, 60.0, wShore);
  // A slow rolling swell along the wind (two long waves), and its slope for the shading
  float a1 = dot(position.xz, flow) * 0.045 - time * 0.6;
  float a2 = dot(position.xz, vec2(-flow.y, flow.x)) * 0.03 + dot(position.xz, flow) * 0.02 - time * 0.42;
  transformed.y += swell * (sin(a1) * 0.32 + sin(a2) * 0.18);
  vSlope = swell * (flow * cos(a1) * 0.32 * 0.045 + (vec2(-flow.y, flow.x) * 0.03 + flow * 0.02) * cos(a2) * 0.18) * 6.0;
  vDepth = wDepth;
  vSea = wSea;
  vShore = wShore;
  vFlow = wFlow;
  // The water's colour class (water-palette.ts): its shallow and deep tints and their pull
  int wc = clamp(int(wClass + 0.5), 0, WC_N - 1);
  vWcS = wcS[wc];
  vWcD = wcD[wc];
  vWcA = wcA[wc];
  vWcM = wcM[wc];
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  vW = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`

const FRAG = `#define WC_N ${WATER_COLOUR_IDS.length}

uniform float time;
uniform vec3 sunDir;
uniform vec3 sunColor;
uniform vec3 skyTop;
uniform vec3 skyMid;
uniform vec3 skyLow;
uniform vec3 shallow;
uniform vec3 midTone;
uniform vec3 deep;
uniform vec3 shoreTint;
uniform vec3 foamColor;
uniform vec3 iceColor;
uniform float fresAmt;
uniform float ice;
uniform float uStyleMode;
uniform vec2 flow;
varying vec3 vWcS;
varying vec3 vWcD;
varying float vWcA;
varying float vWcM;
varying float vDepth;
varying float vSea;
varying float vShore;
varying vec3 vFlow;
varying vec3 vW;
varying vec2 vSlope;
#include <fog_pars_fragment>
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y); }
// A facet of a triangle lattice (squares skewed to equilateral, split on the diagonal):
// xy its tilt, rocking slowly with a phase of its own; z a random value per facet
vec3 facet(vec2 p, float rate){
  vec2 s = vec2(p.x - p.y * 0.57735, p.y * 1.1547);
  vec2 c = floor(s);
  float t = step(fract(s.y), fract(s.x));
  vec2 id = c + vec2(t * 0.37, t * 0.71);
  float h1 = hash(id);
  float h2 = hash(id + 19.19);
  float a = time * rate * (0.6 + h1) + h2 * 6.2832;
  return vec3(sin(a), cos(a * 0.83 + h1 * 3.0), h1);
}
void main(){
  vec3 toCam = cameraPosition - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  // Detail calms down with distance (no shimmer at the horizon), facets sooner than ripples
  float near = 1.0 - smoothstep(250.0, 2500.0, dist);
  float close = 1.0 - smoothstep(120.0, 900.0, dist);
  vec2 vel = vFlow.xy;
  float speed = length(vel);
  float river = step(0.05, speed);
  // Ripples bend the normal up close only: further out they read as white blotches of sky. A
  // river keeps them: a flat far ribbon running toward the sun mirrors it along its whole length
  float ripN = mix(1.0 - smoothstep(60.0, 700.0, dist), near, river);
  float n1;
  float n2;
  float streak = 0.0;
  if (speed > 0.05) {
    // A river: ripples stretched along the current and carried downstream. Two phases of the
    // same pattern take turns (each fades out before it jumps back), so nothing smears in a bend
    vec2 d = vel / speed;
    vec2 q = vec2(dot(vW.xz, d), dot(vW.xz, vec2(-d.y, d.x)));
    float ph0 = fract(time * 0.2);
    float ph1 = fract(time * 0.2 + 0.5);
    float wa = 1.0 - abs(1.0 - 2.0 * ph0);
    vec2 qa = q - vec2(speed * ph0 * 5.0, 0.0);
    vec2 qb = q - vec2(speed * ph1 * 5.0, 0.0) + vec2(3.7, 1.3);
    n1 = mix(vnoise(qb * vec2(0.09, 0.3)), vnoise(qa * vec2(0.09, 0.3)), wa);
    n2 = mix(vnoise(qb * vec2(0.22, 0.6)), vnoise(qa * vec2(0.22, 0.6)), wa);
    // White water only where it is really steep (riverFlow: a torrent over about 6 %)
    streak = smoothstep(0.7, 0.82, n2) * smoothstep(2.2, 2.6, speed);
  } else {
    // Still water: two scales running with the wind, the fine set crossing at an angle
    vec2 cross2 = vec2(flow.x * 0.8 - flow.y * 0.6, flow.y * 0.8 + flow.x * 0.6);
    n1 = vnoise(vW.xz * 0.07 - flow * time * 0.11);
    n2 = vnoise(vW.xz * 0.19 - cross2 * time * 0.23);
  }
  float n = n1 * 0.6 + n2 * 0.4;
  // Winter ice: faceted plates out from the bank of a small mountain lake
  float wobS = (vnoise(vW.xz * 0.035) - 0.5) * 9.0;
  float iced = ice * vFlow.z * (1.0 - smoothstep(5.0, 9.0, vShore + wobS * 0.8 + (n1 - 0.5) * 4.0));
  float open = 1.0 - iced;
  // Low-poly panes (about 9 m) tilt the normal (disabled in smooth painterly/PBR modes, moderated in Diorama)
  vec3 fc = facet(vW.xz * 0.11, 0.35);
  float paneK = uStyleMode > 0.5 && (uStyleMode < 1.5 || uStyleMode > 2.5) ? 0.0 : uStyleMode > 1.5 && uStyleMode < 2.5 ? 0.65 : 1.0;
  vec2 tilt = fc.xy * 0.07 * close * open * paneK;
  vec3 N = normalize(vec3(((n1 - 0.5) * 0.24 * ripN + tilt.x) * open - vSlope.x, 1.0, ((n2 - 0.5) * 0.24 * ripN + tilt.y) * open - vSlope.y));
  // Depth in three soft bands: the real depth where the DEM has it, else the distance to the bank
  // (a river's banks are its own edges, a few metres apart: no wobble there)
  float sh = max(0.0, vShore + wobS * (1.0 - river));
  float dk = max(smoothstep(0.3, 7.0, vDepth), smoothstep(4.0, 46.0, sh));
  // This water's class pulls the tuned bands toward its own colours (glacier milk, peat, silt...)
  vec3 midC = mix(midTone, mix(vWcS, vWcD, 0.45), vWcA);
  vec3 col = mix(mix(shallow, vWcS, vWcA), midC, smoothstep(0.16, 0.3, dk));
  col = mix(col, mix(deep, vWcD, vWcA), smoothstep(0.6, 0.8, dk));
  // A lighter band along the bank (clear shallows over sand and pebbles), a thin one on a river
  col = mix(col, mix(shoreTint, mix(vWcS, shoreTint, 0.5), vWcA), (1.0 - smoothstep(0.6, mix(4.5 + vSea * 3.0, 1.4, river), sh)) * mix(0.55, 0.4, river));
  // Sunlit coastal underwater caustic dapples in clear shallows
  float cWave = abs(sin((vW.x * 0.22 + vW.z * 0.14) + time * 0.8 + n1 * 4.5) * cos((vW.z * 0.24 - vW.x * 0.11) - time * 0.65 + n2 * 4.0));
  float caustic = smoothstep(0.62, 0.94, 1.0 - cWave) * (1.0 - smoothstep(0.08, 0.48, dk)) * (1.0 - river) * near * open;
  col += vec3(0.06, 0.18, 0.16) * caustic;
  // Diorama crystal-resin depth tint + subtle warm sand translucency (never pale Voronoi milk!)
  if (uStyleMode > 1.5 && uStyleMode < 2.5) {
    vec3 resinBed = vec3(0.46, 0.52, 0.38) * (0.86 + 0.22 * vnoise(vW.xz * 0.55));
    float shallowBed = (1.0 - smoothstep(0.08, 0.28, dk)) * 0.24 * open;
    col = mix(col, vec3(0.06, 0.64, 0.64), (1.0 - smoothstep(0.08, 0.52, dk)) * 0.52 * open);
    col = mix(col, resinBed, shallowBed);
    col = mix(col, vec3(0.04, 0.34, 0.52), smoothstep(0.52, 0.95, dk) * 0.34 * open);
    col += vec3(0.05, 0.14, 0.12) * caustic;
  }
  // Ligne Claire stratified graphic turquoise-jade bands + crisp horizontal wave dashes
  if (uStyleMode > 2.5 && uStyleMode < 3.5) {
    vec3 lcShallow = vec3(0.26, 0.74, 0.68);
    vec3 lcMid = vec3(0.18, 0.58, 0.62);
    vec3 lcDeep = vec3(0.24, 0.52, 0.64);
    vec3 lcCol = mix(lcShallow, lcMid, smoothstep(0.18, 0.32, dk));
    lcCol = mix(lcCol, lcDeep, smoothstep(0.58, 0.76, dk));
    col = mix(col, lcCol, 0.62 * open);
    float wDash = step(0.82, vnoise(vec2(vW.x * 0.09, vW.z * 0.45 + time * 0.12))) * near * open;
    float wDark = step(0.84, vnoise(vec2(vW.x * 0.07 + 4.3, vW.z * 0.38 - time * 0.08))) * near * open;
    col = mix(col, vec3(0.88, 0.95, 0.93), wDash * 0.34);
    col = mix(col, vec3(0.10, 0.34, 0.44), wDark * 0.22);
  }
  // PBR Realistic deep sapphire-navy sea grading into translucent emerald coastal coves
  if (uStyleMode > 3.5) {
    float ripVar = (n - 0.5) * 0.14;
    vec3 pbrSh = vec3(0.09, 0.56, 0.56);
    vec3 pbrDp = vec3(0.04, 0.24, 0.44);
    col = mix(col, mix(pbrSh, pbrDp, smoothstep(0.14, 0.82, clamp(dk + ripVar, 0.0, 1.0))), 0.48 * open);
  }
  // Panes a shade lighter or darker, and toon ripple bands
  col *= 1.0 + (fc.z - 0.5) * 0.08 * close * open * paneK;
  col *= 1.0 + (0.08 * step(0.63, n) - 0.05 * step(n, 0.32)) * close * open;
  // Fresnel toward the sky: horizon, mid and zenith colours by the reflected ray's height
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  vec3 R = reflect(-V, N);
  // (the zenith only for a steep look down: a warm mid sky and a blue top never mix into lavender)
  vec3 sky = mix(skyLow, skyMid, smoothstep(0.0, 0.3, R.y));
  sky = mix(sky, skyTop, smoothstep(0.4, 0.85, R.y));
  // (a river mirrors less: a narrow ribbon of pale sky reads as a white strip from above)
  float fresK = uStyleMode > 1.5 && uStyleMode < 2.5 ? 0.48 : 1.0;
  col = mix(col, sky, clamp(0.06 + fres * fresAmt * mix(1.0, 0.3, river), 0.0, 0.7) * fresK * (1.0 - iced * 0.6));
  // Sunlit headlands split the shallows into broad, faceted turquoise shelves.
  // Reuse the normal field and the bathymetry already sampled for foam.
  if (uStyleMode > 0.5 && uStyleMode < 1.5 && vSea > 0.5) {
    float shelf = sh + (fc.z - 0.5) * 4.0;
    vec3 bay = mix(shallow, midTone, smoothstep(12.0, 17.0, shelf));
    bay = mix(bay, deep, smoothstep(28.0, 68.0, shelf));
    col = mix(col, bay * (0.90 + 0.18 * n1), 0.64 * open * smoothstep(0.16, 0.53, sunDir.y));
  }
  // Ice: pale panes, each a shade of its own
  col = mix(col, iceColor * (0.93 + fc.z * 0.12 + fres * 0.08), iced);
  // The sun: a soft sheen and, with a low sun, a broad path of light toward it
  vec3 L = normalize(sunDir);
  float low = 1.0 - smoothstep(0.12, 0.6, L.y);
  float s = max(dot(R, L), 0.0);
  vec3 Rg = reflect(-V, normalize(vec3((n2 - 0.5) * 0.35, 1.0, (n1 - 0.5) * 0.35)));
  float sg = max(dot(Rg, L), 0.0);
  // (a river looked along toward a low sun: a few glints on the ribbon, not a white strip)
  float dioGlare = uStyleMode > 1.5 && uStyleMode < 2.5 ? 0.25 : 1.0;
  col += sunColor * ((pow(s, 120.0) * 1.2 + pow(s, 18.0) * 0.1 * dioGlare) * mix(1.0, 0.12, river) + pow(sg, mix(8.0, 24.0, river)) * 0.2 * low * dioGlare) * open;
  // Diorama glossy resin specular ripple glint boost (crisp tight wave highlights without blown white bay!)
  if (uStyleMode > 1.5 && uStyleMode < 2.5) {
    col += sunColor * (pow(s, 120.0) * 0.45 + pow(sg, 36.0) * 0.14 * n1) * open;
    col = col / (vec3(1.0) + max(col - vec3(0.75), vec3(0.0)) * 0.65);
  }
  // PBR Realistic sparkling Mediterranean sun-diamond glints
  if (uStyleMode > 3.5) {
    col += sunColor * (pow(s, 180.0) * 1.45 + pow(sg, 42.0) * 0.35) * mix(1.0, 0.2, river) * open;
  }
  // Faceted glints: small panes (about 1.5 m) that flash whole when they face the sun as they
  // rock; only along the sun's path (narrow at midday, a long road of light toward a low sun)
  vec3 gf = facet(vW.xz * 0.68 - (speed > 0.05 ? vec2(0.0) : flow * time * 0.5), 1.6);
  vec3 Ng = normalize(vec3(gf.x * 0.16, 1.0, gf.y * 0.16));
  float sf = max(dot(reflect(-V, Ng), L), 0.0);
  // (a river looked along toward the sun lies in the path for its whole length: a quarter of its
  // panes flash, and they fade with the facets, so the far ribbon keeps its colour)
  float glint = smoothstep(mix(0.993, 0.975, low), mix(0.998, 0.99, low), sf) * step(mix(0.45, 0.75, river), gf.z) * mix(1.0, close, river);
  // (narrower on a river: a short run of glints on the ribbon, not a white strip)
  float path = smoothstep(mix(mix(0.97, 0.87, low), mix(0.985, 0.955, low), river), 0.998, sg);
  float dioGlintK = uStyleMode > 1.5 && uStyleMode < 2.5 ? 0.35 : 1.0;
  col += sunColor * glint * path * (1.6 + 2.6 * low) * dioGlintK * mix(1.0, 0.6, river) * mix(0.3, 1.0, near) * open;
  // Shore: a soft foam line that breathes, and small waves running in (sea strong, lakes faint)
  float wob = (vnoise(vW.xz * 0.25 + time * 0.05) - 0.5) * 0.9;
  float d = max(0.0, vShore + wob);
  float ghibliFoam = uStyleMode > 0.5 && uStyleMode < 1.5 ? 1.0 : 0.0;
  float dioTight = uStyleMode > 1.5 && uStyleMode < 2.5 ? 1.0 : 0.0;
  float foam = 1.0 - smoothstep(0.15, mix(1.1 + vSea * (1.3 + 0.8 * ghibliFoam) * (1.0 - 0.55 * dioTight), 0.5, river), d);
  foam *= 0.55 + 0.45 * sin(time * (1.2 + vSea) + (vW.x + vW.z) * 0.13);
  float wave = fract(d / mix(4.0, 7.0, vSea) + time * mix(0.12, 0.2, vSea));
  float crest = smoothstep(0.62, 0.9, wave) * (1.0 - smoothstep(0.9, 1.0, wave));
  // (still water only: a river's banks get the foam line and its streaks, no waves running in)
  crest *= (1.0 - smoothstep(3.0, mix(9.0, 20.0 + 4.0 * ghibliFoam, vSea), d)) * step(0.35, vnoise(vW.xz * 0.12 + vec2(0.0, time * 0.1))) * step(speed, 0.05);
  float shoreAmt = max(max(foam * (0.75 + 0.14 * ghibliFoam), crest * mix(0.22, 0.4 + 0.05 * ghibliFoam, vSea) * (1.0 - 0.75 * dioTight)), streak * 0.5) * near * open;
  col = mix(col, foamColor, shoreAmt);
  // How much this water mirrors the world, for the post pass's reflections (High and up): alpha
  // 1 - mirror / 2 (everything else writes 1). Calm open water most, rivers, foam and ice little
  float mirror = clamp(0.3 + fres * 0.7, 0.0, 1.0) * mix(1.0, 0.35, river) * (1.0 - iced) * (1.0 - shoreAmt) * open;
  gl_FragColor = vec4(col, 1.0 - 0.5 * mirror);
  #include <fog_fragment>
  #include <colorspace_fragment>
}`

/** The shader sources, for the v2-only variant (components/world-v2/water-v2.ts patches copies of them; these stay as they are) */
export const WATER_VERT = VERT
export const WATER_FRAG = FRAG

const SHELF = new THREE.Color('#4cc3bd')
const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
/** The tuned midday water the class colours were picked against (gouache.ts WATER_BY_LIGHT midday) */
const REF_SHALLOW_LUM = lum(new THREE.Color('#36cdbf'))
const REF_DEEP_LUM = lum(new THREE.Color('#145c9e'))
const SAND = new THREE.Color('#e8eccf')
const ICE = new THREE.Color('#dde9ef')
const FOAM = new THREE.Color('#f4f2ec')

/** Shared live-water finish. Keep the unmodified source available for
 * the World v2 comparison switch and the legacy shader fixture. */
export function withCoastalLight(src: string): string {
  return src
    .replace('  // Ice: pale panes', `  // Keep the morning horizon reflected in the sea while letting the
  // submerged shelf read through it. Reuse the existing wave field.
  if (vSea > .5 && uStyleMode < .5) {
    vec3 bed = mix(mix(shallow, vWcS, vWcA), mix(deep, vWcD, vWcA), smoothstep(.0, .92, dk));
    col = mix(col, bed * (.83 + .21 * n), .42 * open);
  }
  // Ice: pale panes`)
    .replace('  col = mix(col, foamColor, shoreAmt);', `  // Three shoreline vertices can span a cove. With zero shore
  // distance across that face, foam would paint the whole inlet.
  vec2 span = fwidth(vW.xz);
  float shoreSlope = fwidth(vShore) / max(.0001, length(span));
  if (vSea > .5 && uStyleMode < 1.5) {
    float pool = (1.0 - smoothstep(.02, .26, shoreSlope)) * (1.0 - smoothstep(.15, 2.8, vShore));
    shoreAmt *= 1.0 - .95 * pool;
    // A broad inlet shares the sky at grazing angles. Let the depth and
    // wind strokes soften the flat triangles without another noise lookup.
    vec3 shoal = mix(shallow, vWcS, vWcA);
    vec3 channel = mix(deep, vWcD, vWcA);
    float depthMix = smoothstep(.08, .95, dk + .12 * (n1 - .5));
    vec3 waterBody = mix(shoal, channel, .24 + .66 * depthMix);
    float horizon = smoothstep(.18, .98, fres);
    vec3 tide = mix(waterBody, sky, .08 + .18 * horizon);
    float wind = smoothstep(.55, .81, .38 * n1 + .62 * n2);
    float light = .81 + .26 * n + .15 * wind * close;
    col = mix(col, tide * light, (.33 + .48 * pool) * open);
    col = mix(col, vec3(dot(col, vec3(.213,.715,.072))), .13 * open);
    shoreAmt *= mix(.69, .93, wind);
    float peak = max(col.r, max(col.g, col.b));
    col /= 1.0 + max(0.0, peak - .58) * .86;
  }
  col = mix(col, foamColor, shoreAmt);`)
}

/** The water material for a light (sky, sun and fog colours follow the time of day: setWaterLight) */
// Bright broken strokes along the wind on the open-world coves. Reuse
// both existing wave scales, the half-vector glint and the sun colour so
// the streaks follow the time of day without a reflection pass.
export function withInletGlitter(src: string) {
  return src.replace('  // How much this water mirrors', `
  float directional = .23 + .77 * smoothstep(.2, .95, sg);
  float ripple = sin(dot(vW.xz, vec2(.32,1.03)) * 2.8 + n1 * 21. + n2 * 13. + time * 1.65);
  float breakup = smoothstep(.49, .85, gf.z + n1 * .32);
  float foamEdge = smoothstep(.38, .92, ripple) * smoothstep(.46, .74, n2);
  float shine = smoothstep(.69, .97, ripple) * smoothstep(.40, .79, gf.z);
  float distanceFade = 1. - smoothstep(90., 460., length(vW.xz-cameraPosition.xz));
  col += sunColor * open * distanceFade * (.27 * foamEdge + .61 * shine) * directional * breakup;
  // How much this water mirrors`)
}

export function makeWater(L: Light, coastal = true, inlets = false): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: inlets ? withInletGlitter(withCoastalLight(FRAG)) : coastal ? withCoastalLight(FRAG) : FRAG,
    fog: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        sunDir: { value: new THREE.Vector3(0, 1, 0) },
        sunColor: { value: new THREE.Color() },
        skyTop: { value: new THREE.Color() },
        skyMid: { value: new THREE.Color() },
        skyLow: { value: new THREE.Color() },
        shallow: { value: new THREE.Color() },
        midTone: { value: new THREE.Color() },
        deep: { value: new THREE.Color() },
        shoreTint: { value: new THREE.Color() },
        foamColor: { value: FOAM.clone() },
        iceColor: { value: ICE.clone() },
        fresAmt: { value: 0.8 },
        ice: { value: 0 },
        flow: { value: new THREE.Vector2(1, 0) },
        wcS: { value: WATER_COLOUR_IDS.map(() => new THREE.Color()) },
        wcD: { value: WATER_COLOUR_IDS.map(() => new THREE.Color()) },
        wcA: { value: WATER_COLOUR_IDS.map((id) => WATER_TINTS[id].amt) },
        wcM: { value: WATER_COLOUR_IDS.map((id) => WATER_TINTS[id].mirror ?? 1) },
      },
    ]),
  })
  const el = (L.el * Math.PI) / 180
  const az = (L.az * Math.PI) / 180
  m.uniforms.sunDir.value.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
  setWaterLight(m, L)
  return m
}

/** Follow a light: the sky it reflects, the sun's colour, the tints pulled toward the fog and sky */
export function setWaterLight(m: THREE.ShaderMaterial, L: Light): void {
  const u = m.uniforms
  const w = L.water
  // Glitter strength per light (gouache.ts Light.water): the sun colour only drives sheen and glints
  u.sunColor.value.copy(L.sun).multiplyScalar(w.glitter)
  u.skyTop.value.copy(L.top)
  u.skyMid.value.copy(L.mid).lerp(L.top, 0.25)
  // The horizon it mirrors at grazing angles leans toward the mid sky: a low camera over a lake
  // sees blue (gold at golden hour), not the pale haze line
  u.skyLow.value.copy(L.bot).lerp(L.mid, 0.45).lerp(L.fog, 0.2)
  // The water's own colour first (founder, 2026-10-07: it read pale): only a touch of the sky
  u.shallow.value.copy(w.shallow).lerp(L.fog, 0.05)
  u.deep.value.copy(w.deep).lerp(L.top, 0.05)
  // The shelf between: a clear teal, toward the light's own water so dusk and winter stay in key
  u.midTone.value.copy(w.shallow).lerp(w.deep, 0.45).lerp(SHELF, 0.35 * w.clarity).lerp(L.fog, 0.08)
  // The band at the bank: the shallows lit through, toward pale sand
  u.shoreTint.value.copy(w.shallow).lerp(SAND, 0.4).lerp(L.sun, 0.1)
  // The classes' colours at this light: as bright as the light's own water, a touch of its sky
  const ks = lum(u.shallow.value) / REF_SHALLOW_LUM
  const kd = lum(u.deep.value) / REF_DEEP_LUM
  WATER_COLOUR_IDS.forEach((id, i) => {
    const t = WATER_TINTS[id]
    ;(u.wcS.value as THREE.Color[])[i].set(t.shallow).multiplyScalar(ks).lerp(L.fog, 0.05)
    ;(u.wcD.value as THREE.Color[])[i].set(t.deep).multiplyScalar(kd).lerp(L.top, 0.05)
  })
  u.fresAmt.value = w.fresnel
  u.ice.value = w.ice
  u.iceColor.value.copy(ICE).lerp(L.top, 0.12).lerp(L.sun, 0.08)
  // Foam takes a little of the light's colour (warm at dawn and golden hour)
  u.foamColor.value.copy(FOAM).lerp(L.sun, 0.15)
}

/**
 * Hook the shared uniforms after creation (UniformsUtils.merge clones): time, valley haze, and
 * the scene's own sun direction (it follows the light, Auto's real sun included)
 */
export function bindWater(m: THREE.ShaderMaterial, sunDir?: THREE.Vector3): THREE.ShaderMaterial {
  m.uniforms.time = WATER_UNIFORMS.time
  m.uniforms.flow = WATER_UNIFORMS.flow
  m.uniforms.hFog = FX.hFog
  m.uniforms.uStyleMode = FX.styleMode
  if (sunDir) m.uniforms.sunDir = { value: sunDir }
  return m
}
