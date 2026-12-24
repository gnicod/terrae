// Post-processing for the 3D world, phone first. A small hand-made pipeline (no
// EffectComposer) so a phone pays for one full-screen pass:
//   scene -> half-float colour + depth
//   [full]         depth crease AO at half resolution
//   [full, light]  bright pass at quarter resolution: highlights, plus the sky around the sun
//                  (the halo that spills over ridges); the route's magenta never blooms. Its alpha
//                  holds the sun-lit sky mask for the rays
//   [full, light]  god rays at quarter resolution, only while the sun is low and in front:
//                  a radial march toward the sun over the sky mask (shafts over ridges and through trees)
//   [full, light]  separable blur of the bright pass at quarter resolution; [full] a wide halo at an eighth
//   combine:       layered distance haze (linear distance plus height, toward the sky's horizon and
//                  warmer toward the sun), rays, bloom, exposure, ACES tone mapping (the horizon
//                  never clips), then a display-space grade (warm highlights, soft cool shadows,
//                  contrast around mid grey so nothing goes darker), a whisper of vignette and grain
//   [full]         FXAA
// No depth of field: the drone and the chase stay sharp. Quality: 'full' (desktop), 'light'
// (phones), 'off' (plain render, the old path). The auto mode steps down when the measured frame
// time stays over budget and back up when it recovers.

import * as THREE from 'three'
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js'
import { DEFAULT_WORLD_THEME, type WorldTheme } from '../shared/world-theme'
import { FX, type Light } from './gouache'
import { createWorldThemeUniforms, themeModeOf, withWorldThemeFrag } from './world-theme-shader'

export type PostQuality = 'full' | 'light' | 'off'

const FULLSCREEN_VERT = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }'

// BB1-2: a NaN or an Infinity in the half-float scene target must never reach the blur (one texel becomes a
// black rectangle through the separable passes, and the final clamp turns it to black on Adreno). `sane` is the
// NaN-proof test GLSL ES 1.0 compilers keep (a comparison with a NaN is false, so `!(x <= big)` catches NaN and
// Infinity alike) plus a cap well above any real pixel (the sun's disc and glints are a few units)
const SANE_GLSL = `
// BB1-3: the S23 still showed the box after the comparison-only test: Adreno's compiler assumes no NaN (fast math), and
// folds !(x <= big) into x > big, which is false for a NaN, so the NaN went on to the final clamp. The exponent bits
// cannot be folded away: all ones = NaN or Infinity (GLSL ES 3.00, three 0.186 is WebGL2 only). The comparison stays as a second net
bool badf(float x){ return (floatBitsToUint(x) & 0x7f800000u) == 0x7f800000u; }
bool badv(vec3 c){ return badf(c.r) || badf(c.g) || badf(c.b); }
vec3 sane(vec3 c, vec3 fallback, float cap){
  if (badv(c) || !(c.r <= 1e30) || !(c.g <= 1e30) || !(c.b <= 1e30)) return fallback;
  return min(max(c, vec3(0.0)), vec3(cap));
}`

const AO_FRAG = `
uniform sampler2D tDepth; uniform vec2 texel; uniform float cNear; uniform float cFar; uniform int aoTaps;
varying vec2 vUv;
float lin(float d){ float z = d * 2.0 - 1.0; return (2.0 * cNear * cFar) / (cFar + cNear - z * (cFar - cNear)); }
void main(){
  float d = lin(texture2D(tDepth, vUv).r);
  float occ = 0.0;
  // 4 directions at one radius (High, Ultra); Epic: 8 directions over two radii at full resolution
  for (int i = 0; i < 8; i++) {
    if (i >= aoTaps) break;
    float a = float(i) * 0.785398 * (aoTaps > 4 ? 0.5 : 1.0) + (i >= 4 ? 0.3927 : 0.0);
    vec2 o = vec2(cos(a), sin(a)) * texel * (i >= 4 ? 6.0 : 3.0);
    // A pair of opposite neighbours both nearer than this pixel: a concave crease (a foot on the
    // ground, an eave, a road edge). A flat or slanted plane averages out and stays unoccluded
    float s1 = lin(texture2D(tDepth, vUv + o).r);
    float s2 = lin(texture2D(tDepth, vUv - o).r);
    float diff = (d - 0.5 * (s1 + s2)) / max(d, 1.0);
    occ += smoothstep(0.001, 0.015, diff) * (1.0 - smoothstep(0.03, 0.15, diff));
  }
  gl_FragColor = vec4(vec3(1.0 - occ / float(aoTaps) * 0.4), 1.0);
}`

// Bright pass (quarter resolution). rgb: what blooms (highlights, and the sky near the sun as a
// halo); a: the sun-lit sky that feeds the rays. Course magenta (route lines, helmet) is held out
const BRIGHT_FRAG = SANE_GLSL + `
uniform sampler2D tColor; uniform sampler2D tDepth; uniform float threshold;
uniform vec3 sunScreen; uniform float aspect; uniform float halo;
varying vec2 vUv;
void main(){
  vec3 c = sane(texture2D(tColor, vUv).rgb, vec3(0.0), 64.0);
  float sky = step(0.99999, texture2D(tDepth, vUv).r);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec2 dv = (vUv - sunScreen.xy) * vec2(aspect, 1.0);
  float r2 = dot(dv, dv);
  // Sky light around the sun: a tight core and a broad skirt, faded when the sun is behind us
  float near = (exp(-r2 * 90.0) * 0.7 + exp(-r2 * 14.0) * 0.3) * sunScreen.z;
  float w = max(smoothstep(threshold, threshold + 0.6, l), sky * near * halo * 0.6);
  // Magenta-pink (red dominant, green the lowest, saturated): ours, never a glow
  float mag = smoothstep(0.55, 0.75, (c.r - c.g) / max(c.r, 1e-4)) * step(c.g, c.b);
  gl_FragColor = vec4(c * w * (1.0 - mag), sky * (0.1 + 0.9 * near));
}`

// God rays (quarter resolution): march from each pixel toward the sun over the sky mask; what
// reaches the pixel through the gaps between ridges, crowns and houses becomes a shaft
const RAYS_FRAG = `
uniform sampler2D tMask; uniform vec3 sunScreen; uniform int taps; uniform float aspect;
varying vec2 vUv;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main(){
  vec2 delta = (sunScreen.xy - vUv) * (0.9 / float(taps));
  vec2 p = vUv + delta * hash(vUv * 512.0);
  float acc = 0.0; float decay = 1.0; float wsum = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= taps) break;
    acc += texture2D(tMask, clamp(p, 0.0, 1.0)).a * decay;
    wsum += decay;
    decay *= 0.95;
    p += delta;
  }
  // Brightest next to the sun, fading out across the frame
  vec2 dv = (vUv - sunScreen.xy) * vec2(aspect, 1.0);
  float fall = 1.0 - smoothstep(0.0, 0.8, length(dv));
  gl_FragColor = vec4(vec3(acc / wsum * fall), 1.0);
}`

const BLUR_FRAG = `
uniform sampler2D tInput; uniform vec2 dir; uniform int taps; varying vec2 vUv;
void main(){
  vec3 s = texture2D(tInput, vUv).rgb * 0.3;
  float w = 0.3;
  for (int i = 1; i <= 6; i++) {
    if (i > taps) break;
    float k = exp(-float(i * i) / (taps > 4 ? 12.0 : 6.0));
    s += (texture2D(tInput, vUv + dir * float(i)).rgb + texture2D(tInput, vUv - dir * float(i)).rgb) * k;
    w += 2.0 * k;
  }
  gl_FragColor = vec4(s / w, 1.0);
}`

export const COMBINE_FRAG = SANE_GLSL + `
uniform sampler2D tColor; uniform sampler2D tDepth; uniform sampler2D tBloom; uniform sampler2D tBloomWide; uniform sampler2D tAO; uniform sampler2D tRays;
uniform float useAO; uniform float useWide; uniform float rayAmt;
uniform mat4 invProj; uniform mat4 camWorld;
uniform vec3 sunDirW; uniform vec3 sunColor;
uniform vec3 hazeColor; uniform vec3 hazeSun; uniform vec4 haze;
uniform vec4 deck; uniform vec3 deckCol; uniform float heat; uniform vec4 cap;
uniform float ssr; uniform mat4 proj; uniform mat4 viewM;
uniform vec3 shadowTint; uniform vec3 highlightTint;
uniform float saturation; uniform float contrast; uniform float exposure; uniform float bloomAmt;
uniform float vignette; uniform float grain; uniform float time;
varying vec2 vUv;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
// ACES filmic (Hill's RRT + ODT fit, as three's ACESFilmicToneMapping): a long shoulder, so the
// bright horizon and the sun roll off to white instead of clipping
vec3 rrtOdt(vec3 v){ vec3 a = v * (v + 0.0245786) - 0.000090537; vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081; return a / b; }
vec3 aces(vec3 c){
  const mat3 IN = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 OUT = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  return clamp(OUT * rrtOdt(IN * (c / 0.6)), 0.0, 1.0);
}
// (pow of the clamped value: mix() multiplies the unused branch by 0, and a NaN from pow(0 or less) would survive that)
vec3 toSRGB(vec3 c){ return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main(){
  float rawD = texture2D(tDepth, vUv).r;
  vec2 cuv = vUv;
  // Heat shimmer (Epic, hot deserts by day): the far, low ground wobbles in the rising air
  if (heat > 0.0 && rawD < 0.99999) {
    vec4 hp = invProj * vec4(vUv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
    vec3 hv = hp.xyz / hp.w;
    float hy = (mat3(camWorld) * normalize(hv)).y;
    float hmask = heat * smoothstep(1500.0, 5000.0, length(hv)) * (1.0 - smoothstep(0.0, 0.07, abs(hy)));
    cuv += vec2(sin(vUv.y * 900.0 + time * 7.0) * 0.0009, sin(vUv.x * 700.0 + time * 5.0) * 0.0005) * hmask;
  }
  vec4 col4 = texture2D(tColor, cuv);
  // A bad pixel of the scene (NaN, Infinity) shows as the haze colour, never as black
  vec3 col = sane(col4.rgb, hazeColor, 1024.0);
  // Water mirrors the world (High and up): march the reflected ray through the depth buffer and
  // take the colour where it passes behind the ground; off screen or into the sky the water keeps
  // its own sky reflection. Water writes how much it mirrors in its alpha (water-material.ts)
  if (ssr > 0.5 && col4.a < 0.995 && rawD < 0.99999) {
    float refl = (1.0 - col4.a) * 2.0;
    vec4 wp = invProj * vec4(vUv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
    vec3 P = wp.xyz / wp.w;
    vec3 Nv = normalize(mat3(viewM) * vec3(0.0, 1.0, 0.0));
    vec3 Rv = reflect(normalize(P), Nv);
    float t = 4.0;
    vec3 hitCol = vec3(0.0);
    float hit = 0.0;
    for (int i = 0; i < 22; i++) {
      vec3 Q = P + Rv * t;
      vec4 c = proj * vec4(Q, 1.0);
      if (c.w <= 0.0) break;
      vec2 ruv = c.xy / c.w * 0.5 + 0.5;
      if (ruv.x < 0.0 || ruv.x > 1.0 || ruv.y < 0.0 || ruv.y > 1.0) break;
      float d = texture2D(tDepth, ruv).r;
      if (d < 0.99999) {
        vec4 s = invProj * vec4(ruv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        float sz = s.z / s.w;
        // Behind the surface there (view z runs negative ahead), and not far behind (a thin edge)
        if (sz > Q.z && sz - Q.z < t * 0.5 + 15.0) {
          vec4 h = texture2D(tColor, ruv);
          if (h.a > 0.995) {
            vec2 e = abs(ruv * 2.0 - 1.0);
            hit = 1.0 - smoothstep(0.8, 1.0, max(e.x, e.y));
            hitCol = sane(h.rgb, hazeColor, 1024.0);
          }
          break;
        }
      }
      t *= 1.33;
    }
    // A mirror a little darker than the world (water absorbs), tinted by the water's own colour
    col = mix(col, hitCol * mix(vec3(0.82), col / max(dot(col, LUMA), 0.05) * 0.5, 0.25), hit * refl * 0.85);
  }
  float sky = step(0.99999, rawD);
  if (useAO > 0.5) col *= texture2D(tAO, vUv).r;
  // Layered distance: linear distance thickened in low ground, toward the horizon sky (warmer
  // toward the sun). Each ridge sits at its own depth, so the hills step back in layers
  vec4 vp = invProj * vec4(vUv * 2.0 - 1.0, rawD * 2.0 - 1.0, 1.0);
  vec3 vpos = vp.xyz / vp.w;
  float dist = length(vpos);
  vec3 wdir = normalize(mat3(camWorld) * vpos);
  float wy = camWorld[3].y + wdir.y * dist;
  float hm = exp(-max(wy - haze.w, 0.0) / haze.z);
  // Clear midground (the first ~900 m, lakes and the valley floor stay crisp), then layer by layer
  float f = (1.0 - exp(-max(dist - 900.0, 0.0) / haze.x)) * mix(0.55, 1.0, hm) * haze.y * (1.0 - sky);
  float sw = pow(max(dot(wdir, sunDirW), 0.0), 5.0);
  float l0 = dot(col, LUMA);
  col = mix(col, mix(hazeColor, hazeSun, sw), f);
  // Haze softens value, not colour: give back the chroma it took, so far ridges stay rich
  float l1 = dot(col, LUMA);
  col = max(mix(vec3(l1), col, 1.0 + 0.6 * f), 0.0);
  // Valley fog (autumn and winter mornings in humid country): a bright deck fills the valleys up
  // to deck.y. From above, how much deck the ray crosses before the ground (a sea of cloud from
  // a col); from inside, a soft mist that pales the distance (the sky through it too)
  if (deck.x > 0.0) {
    float camY = camWorld[3].y;
    float path;
    if (camY > deck.y) {
      path = sky > 0.5 ? 0.0 : max(deck.y - wy, 0.0) / max(-wdir.y, 0.04);
      path = min(path, dist);
    } else {
      float exitD = wdir.y > 0.0 ? (deck.y - camY) / wdir.y : 1e6;
      path = min(sky > 0.5 ? 1e6 : dist, exitD);
    }
    // (inside it is a light morning mist, not a wall: the ride stays readable)
    float fd = deck.x * (camY > deck.y ? 1.0 - exp(-path / deck.z) : 0.55 * (1.0 - exp(-path / deck.w)));
    // Lit from above: brighter and warmer toward the sun
    col = mix(col, deckCol * (1.0 + 0.25 * sw), fd);
  }
  // Low cloud on the hills (cap.y: the cloud base): from below, what of the ray is above the base
  // fades into grey cloud (the tops vanish); from inside, a thick but readable mist
  if (cap.x > 0.0) {
    float camY = camWorld[3].y;
    float far = sky > 0.5 ? 1e6 : dist;
    float path;
    if (camY < cap.y) {
      path = wdir.y > 0.0 ? max(0.0, far - (cap.y - camY) / wdir.y) : 0.0;
    } else {
      path = wdir.y < 0.0 ? min(far, (camY - cap.y) / -wdir.y) : far;
    }
    float fc = cap.x * (camY < cap.y ? 1.0 - exp(-path / cap.z) : 0.7 * (1.0 - exp(-path / cap.w)));
    col = mix(col, hazeColor * 1.04, fc);
  }
  // God rays and the halo they carry around a low sun
  if (rayAmt > 0.0) {
    // Concentrated toward the sun and screened (bright parts gain less), so it lights, never veils
    float ry = clamp(texture2D(tRays, vUv).r, 0.0, 1.0);
    col += sunColor * ry * ry * rayAmt * 1.0 * (1.0 - clamp(dot(col, LUMA), 0.0, 1.0));
  }
  vec3 bl = sane(texture2D(tBloom, vUv).rgb, vec3(0.0), 64.0);
  if (useWide > 0.5) bl = bl * 0.6 + sane(texture2D(tBloomWide, vUv).rgb, vec3(0.0), 64.0) * 0.6;
  col += bl * bloomAmt;
  col = aces(col * exposure);
  // Display-space grade (perceptual, so the contrast pivots at mid grey and darkens nothing)
  // ACES's toe sinks the shade: a gentle lift gives it back, so the frame is never darker than the plain render
  col = pow(toSRGB(col), vec3(0.93));
  float l = dot(col, LUMA);
  // Split tone with luminance kept: soft cool shadows, warm light
  vec3 st = shadowTint / max(dot(shadowTint, LUMA), 0.01);
  vec3 ht = highlightTint / max(dot(highlightTint, LUMA), 0.01);
  col = mix(col, l * st, (1.0 - smoothstep(0.02, 0.32, l)) * 0.12);
  col = mix(col, l * ht, smoothstep(0.5, 1.0, l) * 0.12);
  col = mix(vec3(l), col, saturation);
  col = (col - 0.45) * contrast + 0.45;
  // Blacks never crush: windows and the rider's shorts keep a little detail
  col = col * 0.98 + 0.018;
  // Barely a vignette (corners only), a whisper of grain against banding
  vec2 q = vUv - 0.5;
  col *= 1.0 - vignette * smoothstep(0.45, 0.95, length(q * vec2(1.1, 1.0)));
  col += (hash(vUv * 1024.0 + time) - 0.5) * grain;
  // (a NaN that came from the grade itself: the haze colour, never the black the clamp would give on Adreno)
  vec3 outc = badv(col) ? clamp(hazeColor, 0.0, 1.0) : clamp(col, 0.0, 1.0);
  gl_FragColor = vec4(outc, 1.0);
}`

function fsMaterial(frag: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({ vertexShader: FULLSCREEN_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false })
}

/**
 * How strong the god rays are for a sun: only low suns (dawn, golden hour, dusk) in front of
 * the camera and near the frame. `sunY`: the sun direction's up component; `facing`: its dot with
 * the view direction; `sx`, `sy`: the sun's screen position (0..1 on screen)
 */
export function rayGate(sunY: number, facing: number, sx: number, sy: number): number {
  const low = 1 - smoothstep(0.22, 0.5, sunY)
  const front = smoothstep(0.1, 0.5, facing)
  const off = Math.max(0, -sx, sx - 1, -sy, sy - 1)
  const near = 1 - smoothstep(0.1, 0.6, off)
  return low * front * near
}

function smoothstep(a: number, b: number, v: number): number {
  const t = Math.max(0, Math.min(1, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The haze colours for a light: the horizon sky, and the warm glow toward the sun */
export function hazeColours(light: Light): { base: THREE.Color; sun: THREE.Color } {
  // The horizon sky leaned toward the sun's colour: warm at low sun, never a white veil
  const base = light.bot.clone().lerp(light.fog, 0.35).lerp(light.sun, 0.15)
  return { base, sun: base.clone().lerp(light.sun, 0.45) }
}

export class PostPipeline {
  quality: PostQuality
  private readonly renderer: THREE.WebGLRenderer
  private sceneRT: THREE.WebGLRenderTarget
  private aoRT: THREE.WebGLRenderTarget
  private bloomA: THREE.WebGLRenderTarget
  private bloomB: THREE.WebGLRenderTarget
  private raysRT: THREE.WebGLRenderTarget
  private wideA: THREE.WebGLRenderTarget
  private wideB: THREE.WebGLRenderTarget
  private ldrRT: THREE.WebGLRenderTarget
  private readonly quad: THREE.Mesh
  private readonly qScene = new THREE.Scene()
  private readonly qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  private readonly ao: THREE.ShaderMaterial
  private readonly bright: THREE.ShaderMaterial
  private readonly rays: THREE.ShaderMaterial
  private readonly blur: THREE.ShaderMaterial
  private readonly combine: THREE.ShaderMaterial
  private readonly fxaa: THREE.ShaderMaterial
  private readonly sunWorld = new THREE.Vector3()
  private readonly camDir = new THREE.Vector3()
  private godRays = 0
  private t = 0
  /** Epic detail (opt-in): full-resolution AO with 8 taps, 4x MSAA on the scene, half-resolution bloom, longer rays */
  private epic = false
  /** The light's haze distance (m) and the thin-air stretch on it (setAir) */
  private hazeBaseM = 9000
  private airK = 1
  private baseBloomAmt = 0.3
  private reflections = false
  private size = { w: 2, h: 2, pr: 1 }
  private readonly themeU = createWorldThemeUniforms()
  /** Called right after the scene pass, before the post passes (World v2 reads the scene pass's draw counts there) */
  onScene: (() => void) | null = null

  /**
   * `variant` (World v2 S6, painted rain): another combine source and the uniforms it adds; absent = the plain pass, v1's source untouched
   */
  constructor(renderer: THREE.WebGLRenderer, light: Light, quality: PostQuality, variant?: { frag: string; uniforms: Record<string, THREE.IUniform> }) {
    this.renderer = renderer
    this.quality = quality
    const mk = (w: number, h: number, depth = false) => {
      const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, depthBuffer: depth })
      if (depth) rt.depthTexture = new THREE.DepthTexture(w, h)
      return rt
    }
    this.sceneRT = mk(2, 2, true)
    this.aoRT = mk(2, 2)
    this.bloomA = mk(2, 2)
    this.bloomB = mk(2, 2)
    this.raysRT = new THREE.WebGLRenderTarget(2, 2)
    this.wideA = mk(2, 2)
    this.wideB = mk(2, 2)
    this.ldrRT = new THREE.WebGLRenderTarget(2, 2)
    const sunScreen = new THREE.Vector3()
    this.ao = fsMaterial(AO_FRAG, { tDepth: { value: null }, texel: { value: new THREE.Vector2() }, cNear: { value: 0.3 }, cFar: { value: 60000 }, aoTaps: { value: 4 } })
    this.bright = fsMaterial(BRIGHT_FRAG, { tColor: { value: null }, tDepth: { value: null }, threshold: { value: 1.25 }, sunScreen: { value: sunScreen }, aspect: { value: 1 }, halo: { value: 0 } })
    this.rays = fsMaterial(RAYS_FRAG, { tMask: { value: null }, sunScreen: { value: sunScreen }, taps: { value: 16 }, aspect: { value: 1 } })
    this.blur = fsMaterial(BLUR_FRAG, { tInput: { value: null }, dir: { value: new THREE.Vector2() }, taps: { value: 4 } })
    this.combine = fsMaterial(withWorldThemeFrag(variant?.frag ?? COMBINE_FRAG), {
      tColor: { value: null }, tDepth: { value: null }, tBloom: { value: null }, tBloomWide: { value: null }, tAO: { value: null }, tRays: { value: null },
      useAO: { value: 0 }, useWide: { value: 0 }, rayAmt: { value: 0 },
      invProj: { value: new THREE.Matrix4() }, camWorld: { value: new THREE.Matrix4() },
      sunDirW: { value: new THREE.Vector3(0, 1, 0) }, sunColor: { value: new THREE.Color() },
      hazeColor: { value: new THREE.Color() }, hazeSun: { value: new THREE.Color() }, haze: { value: new THREE.Vector4(9000, 0.35, 380, 0) },
      deck: { value: new THREE.Vector4(0, -1e6, 140, 3500) }, cap: { value: new THREE.Vector4(0, 1e6, 250, 900) }, ssr: { value: 0 }, proj: { value: new THREE.Matrix4() }, viewM: { value: new THREE.Matrix4() }, deckCol: { value: new THREE.Color(0.85, 0.86, 0.88) }, heat: { value: 0 },
      shadowTint: { value: new THREE.Color() }, highlightTint: { value: new THREE.Color() },
      saturation: { value: 1 }, contrast: { value: 1 }, exposure: { value: 1 }, bloomAmt: { value: 0.3 },
      vignette: { value: 0.03 }, grain: { value: 0 }, time: { value: 0 },
      ...this.themeU,
      ...variant?.uniforms,
    })
    this.fxaa = new THREE.ShaderMaterial({ ...FXAAShader, uniforms: THREE.UniformsUtils.clone(FXAAShader.uniforms), depthTest: false, depthWrite: false })
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.combine)
    this.quad.frustumCulled = false
    this.qScene.add(this.quad)
    this.setLight(light)
  }

  /** Another light (time of day, season, or a step of a re-grade): grade, haze, halo and rays */
  setLight(light: Light) {
    const u = this.combine.uniforms
    const g = light.grade
    u.sunColor.value.copy(light.sun)
    const hz = hazeColours(light)
    u.hazeColor.value.copy(hz.base)
    u.hazeSun.value.copy(hz.sun)
    const h = u.haze.value as THREE.Vector4
    this.hazeBaseM = g.hazeKm * 1000
    h.x = this.hazeBaseM * this.airK
    h.y = g.hazeAmt
    // The deck takes the morning light: near white, a touch of the sun
    ;(u.deckCol.value as THREE.Color).setRGB(0.86, 0.87, 0.9).lerp(light.sun, 0.18)
    u.shadowTint.value.copy(g.shadow)
    u.highlightTint.value.copy(g.highlight)
    u.saturation.value = g.saturation
    u.contrast.value = g.contrast
    u.exposure.value = g.exposure
    this.baseBloomAmt = g.bloom
    u.bloomAmt.value = g.bloom
    this.bright.uniforms.halo.value = g.halo
    this.godRays = g.godRays
  }

  /** Switch visual theme shader mode live (Painted Facets, Realistic, Aquarelle, Serigraph, Ukiyo-e or Impressionist Oil) */
  setTheme(theme: WorldTheme = DEFAULT_WORLD_THEME) {
    this.themeU.uThemeMode.value = themeModeOf(theme)
  }

  /**
   * Thinner air up high (aerial perspective by altitude): the haze's distance stretches by `k`
   * (1 in the lowlands, up to about 1.6 above 2,500 m)
   */
  setAir(k: number) {
    if (Math.abs(k - this.airK) < 0.01) return
    this.airK = k
    ;(this.combine.uniforms.haze.value as THREE.Vector4).x = this.hazeBaseM * k
  }

  /** Valley fog: strength 0..1, the deck's top (world y), the e-folding path seen from above and from inside, metres */
  setValleyFog(amt: number, topY: number, aboveM = 140, insideM = 3500) {
    ;(this.combine.uniforms.deck.value as THREE.Vector4).set(amt, topY, aboveM, insideM)
  }

  /** Water reflections of the world (High and up; full post only) */
  setReflections(on: boolean) {
    this.reflections = on
  }

  /** Low cloud on the hills: strength 0..1, the cloud base (world y) */
  setMistDeck(amt: number, baseY: number) {
    const c = this.combine.uniforms.cap.value as THREE.Vector4
    c.x = amt
    c.y = baseY
  }

  /** Heat shimmer over far desert ground, 0..1 (Epic only: the caller decides) */
  setHeat(k: number) {
    this.combine.uniforms.heat.value = k
  }

  /** Epic detail on or off (resizes the passes it changes) */
  setEpic(on: boolean) {
    if (on === this.epic) return
    this.epic = on
    this.sceneRT.samples = on ? 4 : 0
    this.ao.uniforms.aoTaps.value = on ? 8 : 4
    this.setSize(this.size.w, this.size.h, this.size.pr)
  }

  setSize(w: number, h: number, pixelRatio: number) {
    this.size = { w, h, pr: pixelRatio }
    const W = Math.max(2, Math.round(w * pixelRatio))
    const H = Math.max(2, Math.round(h * pixelRatio))
    this.sceneRT.setSize(W, H)
    this.sceneRT.depthTexture!.image.width = W
    this.sceneRT.depthTexture!.image.height = H
    // Epic is the S23's tier: SSAO and bloom at Ultra's resolutions (the fill rate is the phone's limit), Epic's taps
    const aoShift = 1
    this.aoRT.setSize(Math.max(2, W >> aoShift), Math.max(2, H >> aoShift))
    const bloomShift = 2
    for (const rt of [this.bloomA, this.bloomB, this.raysRT]) rt.setSize(Math.max(2, W >> bloomShift), Math.max(2, H >> bloomShift))
    this.wideA.setSize(Math.max(2, W >> 3), Math.max(2, H >> 3))
    this.wideB.setSize(Math.max(2, W >> 3), Math.max(2, H >> 3))
    this.ldrRT.setSize(W, H)
    this.bright.uniforms.aspect.value = W / H
    this.rays.uniforms.aspect.value = W / H
    ;(this.ao.uniforms.texel.value as THREE.Vector2).set(1 / (W >> aoShift), 1 / (H >> aoShift))
    ;(this.fxaa.uniforms.resolution.value as THREE.Vector2).set(1 / W, 1 / H)
    this.themeU.uTexel.value.set(1 / W, 1 / H)
  }

  private pass(mat: THREE.Material, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat
    this.renderer.setRenderTarget(target)
    this.renderer.render(this.qScene, this.qCam)
  }

  private blurPass(src: THREE.WebGLRenderTarget, tmp: THREE.WebGLRenderTarget, spread: number) {
    const dir = this.blur.uniforms.dir.value as THREE.Vector2
    this.blur.uniforms.tInput.value = src.texture
    dir.set(spread / src.width, 0)
    this.pass(this.blur, tmp)
    this.blur.uniforms.tInput.value = tmp.texture
    dir.set(0, spread / src.height)
    this.pass(this.blur, src)
  }

  /** The target the scene pass draws into: the post chain's, or null (the canvas) when quality is 'off' and no theme shader is active */
  sceneTarget(): THREE.WebGLRenderTarget | null {
    return this.quality === 'off' && this.themeU.uThemeMode.value < 0.5 ? null : this.sceneRT
  }

  /** Render a frame; returns false only when quality is 'off' AND theme is default 'facets' (otherwise runs at least the combine theme pass) */
  render(scene: THREE.Scene, camera: THREE.PerspectiveCamera, sunDir: THREE.Vector3, _focusDist: number, dt: number): boolean {
    const themeOn = this.themeU.uThemeMode.value > 0.5
    if (this.quality === 'off' && !themeOn) return false
    const fastThemeOnly = this.quality === 'off'
    const full = this.quality === 'full'
    const r = this.renderer
    this.t += dt
    r.setRenderTarget(this.sceneRT)
    r.render(scene, camera)
    this.onScene?.()
    const depth = this.sceneRT.depthTexture
    const u = this.combine.uniforms
    if (!fastThemeOnly) {
      if (full) {
        this.ao.uniforms.tDepth.value = depth
        this.ao.uniforms.cNear.value = camera.near
        this.ao.uniforms.cFar.value = camera.far
        this.pass(this.ao, this.aoRT)
      }
      // The sun on screen; z fades the halo when it is behind the camera
      this.sunWorld.copy(camera.position).addScaledVector(sunDir, 10000).project(camera)
      const facing = camera.getWorldDirection(this.camDir).dot(sunDir)
      const sx = this.sunWorld.x * 0.5 + 0.5
      const sy = this.sunWorld.y * 0.5 + 0.5
      const sunScreen = this.bright.uniforms.sunScreen.value as THREE.Vector3
      sunScreen.set(sx, sy, smoothstep(0.0, 0.4, facing))
      // Bright pass + sky mask at quarter resolution
      this.bright.uniforms.tColor.value = this.sceneRT.texture
      this.bright.uniforms.tDepth.value = depth
      this.pass(this.bright, this.bloomA)
      // Rays only while they can show (a low sun ahead): otherwise the pass is skipped
      const rayAmt = this.godRays * rayGate(sunDir.y, facing, sx, sy)
      if (rayAmt > 0.01) {
        this.rays.uniforms.tMask.value = this.bloomA.texture
        this.rays.uniforms.taps.value = full ? 24 : 12
        this.pass(this.rays, this.raysRT)
      }
      u.rayAmt.value = rayAmt > 0.01 ? rayAmt : 0
      this.blur.uniforms.taps.value = this.epic ? 6 : full ? 4 : 3
      this.blurPass(this.bloomA, this.bloomB, this.epic ? 2 : full ? 1.5 : 2)
      if (full) {
        // The wide halo at an eighth: the sun's light spilling over the ridge
        this.blur.uniforms.tInput.value = this.bloomA.texture
        ;(this.blur.uniforms.dir.value as THREE.Vector2).set(2.5 / this.wideA.width, 0)
        this.pass(this.blur, this.wideB)
        this.blur.uniforms.tInput.value = this.wideB.texture
        ;(this.blur.uniforms.dir.value as THREE.Vector2).set(0, 2.5 / this.wideA.height)
        this.pass(this.blur, this.wideA)
      }
    } else {
      u.rayAmt.value = 0
    }
    ;(u.invProj.value as THREE.Matrix4).copy(camera.projectionMatrixInverse)
    ;(u.proj.value as THREE.Matrix4).copy(camera.projectionMatrix)
    ;(u.viewM.value as THREE.Matrix4).copy(camera.matrixWorldInverse)
    u.ssr.value = this.reflections && full ? 1 : 0
    ;(u.camWorld.value as THREE.Matrix4).copy(camera.matrixWorld)
    ;(u.sunDirW.value as THREE.Vector3).copy(sunDir)
    const h = u.haze.value as THREE.Vector4
    h.w = FX.hFog.value.y
    u.tColor.value = this.sceneRT.texture
    u.tDepth.value = depth
    u.tBloom.value = this.bloomA.texture
    u.tBloomWide.value = this.wideA.texture
    u.tAO.value = this.aoRT.texture
    u.tRays.value = this.raysRT.texture
    u.bloomAmt.value = fastThemeOnly ? 0 : this.baseBloomAmt
    u.useAO.value = full ? 1 : 0
    u.useWide.value = full ? 1 : 0
    u.vignette.value = 0.03
    u.grain.value = full ? 0.008 : fastThemeOnly ? 0.004 : 0.0045
    u.time.value = this.t % 100
    if (full || (themeOn && !fastThemeOnly)) {
      this.pass(this.combine, this.ldrRT)
      this.fxaa.uniforms.tDiffuse.value = this.ldrRT.texture
      this.pass(this.fxaa, null)
    } else {
      this.pass(this.combine, null)
    }
    return true
  }

  dispose() {
    for (const rt of [this.sceneRT, this.aoRT, this.bloomA, this.bloomB, this.raysRT, this.wideA, this.wideB, this.ldrRT]) {
      rt.depthTexture?.dispose()
      rt.dispose()
    }
    for (const m of [this.ao, this.bright, this.rays, this.blur, this.combine, this.fxaa]) m.dispose()
    this.quad.geometry.dispose()
  }
}

/**
 * Auto quality: steps down after 3 s over 37 ms a frame (under 27 fps), back up (never above
 * the starting tier) after 10 s under 22 ms
 */
export class QualityGovernor {
  private avg = 16
  private overT = 0
  private underT = 0
  private top: PostQuality
  auto = true

  constructor(top: PostQuality) {
    this.top = top
  }

  /** A new ceiling (another detail level) */
  setTop(top: PostQuality) {
    this.top = top
    this.overT = 0
    this.underT = 0
  }

  step(dtMs: number, current: PostQuality): PostQuality {
    this.avg += (dtMs - this.avg) * 0.05
    if (!this.auto) return current
    const order: PostQuality[] = ['off', 'light', 'full']
    const i = order.indexOf(current)
    const top = order.indexOf(this.top)
    if (this.avg > 37) {
      this.overT += dtMs / 1000
      this.underT = 0
      if (this.overT > 3 && i > 0) {
        this.overT = 0
        return order[i - 1]
      }
    } else if (this.avg < 22) {
      this.underT += dtMs / 1000
      this.overT = 0
      if (this.underT > 10 && i < top) {
        this.underT = 0
        return order[i + 1]
      }
    } else {
      this.overT = 0
      this.underT = 0
    }
    return current
  }

  get frameMs(): number {
    return this.avg
  }
}
