// World v2 S3 painted water: the v2-only variant of the shared water shader (components/world3d/water-material.ts, which v1 also builds and
// which stays byte for byte as it was). The variant is the same sources with string patches and the define RP_V2WATER, set on the v2
// instance only; ?w3dwater2=off (w3ddev or a dev build) builds today's material.
//
//   sea colour         the biome row's `sea` (biome-air.ts: eased 60 s) replaces the sea's shallow / deep tints through the class pipe
//                      (the vertex shader mixes it into vWcS / vWcD / vWcA where wSea is 1): lakes and rivers keep their P9 classes
//   shore reflection   attribute wRefl = (strength, tone): a painted band on the water in the tone of the land across the shore,
//                      0.35 mixed in, cut by the ripple bands, zero where the vertex carries 0 (open water)
//   beach              strip vertices (wShore < 0: metres inland of the waterline, wFlow = the beach colour) draw only a wet band
//                      that breathes with the foam; the dry beach is terrain vertex colour (cell-builder.ts)
//   riffles            on a fast river (wFlow speed over ~1.4 m/s) short painted strokes run downstream: two value steps, no new noise
//   light              v2 never called setWaterLight (only v1's scene did): the sky it mirrors, the sun road and the tints follow the
//                      part's light now (create-world-v2.ts pushAir), the sea / tones / beach follow the air's state
import * as THREE from 'three'
import { lightFor, type Light } from '../shared-scene/gouache'
import { WATER_FRAG, WATER_VERT, withCoastalLight, bindWater, makeWater, setWaterLight } from '../shared-scene/water-material'
import { WATER_COLOUR_IDS } from '../shared/water-palette'
import { engineDebug } from '../engine/debug'

export const WATER2_DEFINE = 'RP_V2WATER'

/** ?w3dwater2=off with the dev hooks on: today's water (the define is read where the material is built) */
export function water2OffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dwater2') === 'off' && (dev || q.has('w3ddev'))
}
export function water2On(): boolean {
  return !engineDebug().water2Off
}

const must = (src: string, from: string, to: string): string => {
  if (!src.includes(from)) throw new Error('water-v2: patch anchor missing: ' + from.slice(0, 40))
  return src.replace(from, to)
}

/** The v2 sources: today's with the S3 patches (no change to WATER_VERT / WATER_FRAG themselves) */
export function waterV2Sources(): { vertex: string; fragment: string } {
  let v = WATER_VERT
  v = must(v, 'attribute float wClass;', 'attribute float wClass;\nattribute vec2 wRefl;\nuniform vec3 seaS;\nuniform vec3 seaD;\nuniform float seaAmt;\nvarying vec2 vRefl;')
  v = must(v, '  vWcA = wcA[wc];', '  vWcA = wcA[wc];\n  // S3: the sea takes the biome row\'s colour (seaAmt 0: today\'s water); lakes and rivers keep their classes\n  vWcS = mix(vWcS, seaS, wSea * seaAmt);\n  vWcD = mix(vWcD, seaD, wSea * seaAmt);\n  vWcA = mix(vWcA, 1.0, wSea * seaAmt);\n  vRefl = wRefl;')

  // The virtual districts use the glacial lake row. Share that light-adjusted
  // palette for uncoloured inland bodies, preserving named local water types.
  const district = WATER_COLOUR_IDS.indexOf('glacial-turquoise')
  v = must(v, '  vRefl = wRefl;', `  vRefl = wRefl;
  if (wSea < 0.5 && length(wFlow.xy) < 0.05 && vWcA == 0.0) {
    vWcS = wcS[${district}];
    vWcD = wcD[${district}];
    vWcA = wcA[${district}];
  }`)

  let f = withCoastalLight(WATER_FRAG)
  f = must(f, 'uniform vec2 flow;\nvarying vec3 vWcS;', 'uniform vec2 flow;\nuniform vec3 reflTones[4];\nuniform vec3 beachLit;\nvarying vec2 vRefl;\nvarying vec3 vWcS;')
  f = must(f, 'void main(){', 'void rpWaterMain(){')
  // Richer glassy Fresnel reflection (mirrors sky + subtle mountain/shore tone even when SSR is OFF)
  f = must(f, 'clamp(0.06 + fres * fresAmt * mix(1.0, 0.3, river), 0.0, 0.7)', 'mix(clamp(0.08 + fres * fresAmt * mix(0.85, 0.42, river), 0.0, 0.72), clamp(0.10 + fres * fresAmt, 0.0, 0.78), lake)')
  f = must(f, '  float n = n1 * 0.6 + n2 * 0.4;',
    `  float n3 = 0.5;
  float n4 = 0.5;
  if (speed > 0.05) {
    vec2 rd = vel / speed;
    vec2 rq = vec2(dot(vW.xz, rd), dot(vW.xz, vec2(-rd.y, rd.x)));
    n3 = vnoise(rq * vec2(0.46, 1.45) - vec2(speed * time * 0.75, 0.0));
    n4 = vnoise(rq * vec2(1.05, 2.8) - vec2(speed * time * 1.15, 2.1));
  } else {
    vec2 cross3 = vec2(flow.x * 0.5 - flow.y * 0.86, flow.y * 0.5 + flow.x * 0.86);
    n3 = vnoise(vW.xz * 0.58 - cross3 * time * 0.34);
    n4 = vnoise(vW.xz * 1.35 + flow * time * 0.46);
  }
  // Fade individual wavelets to their mean as they become smaller
  // than a pixel, especially when viewed across the water at low angles.
  float waveSpan = max(length(dFdx(vW.xz)), length(dFdy(vW.xz)));
  float fineWave = 1.0 - smoothstep(0.16, 0.80, waveSpan);
  n4 = mix(0.5, n4, fineWave);
  n3 = mix(0.5, n3, 1.0 - smoothstep(0.48, 1.8, waveSpan));
  float n = n1 * 0.44 + n2 * 0.30 + n3 * 0.16 + n4 * 0.10;`)
  f = must(f, '  vec3 N = normalize(vec3(((n1 - 0.5) * 0.24 * ripN + tilt.x) * open - vSlope.x, 1.0, ((n2 - 0.5) * 0.24 * ripN + tilt.y) * open - vSlope.y));',
    `  float fineN = (n3 - 0.5) * 0.17 + (n4 - 0.5) * 0.11;
  vec3 N = normalize(vec3((((n1 - 0.5) * 0.24 + fineN) * ripN + tilt.x) * open - vSlope.x, 1.0, (((n2 - 0.5) * 0.24 - fineN * 0.82) * ripN + tilt.y) * open - vSlope.y));`)
  f = must(f, '  float streak = 0.0;', '  float streak = 0.0;\n  float riffle = 0.0;')
  f = must(f, '    streak = smoothstep(0.7, 0.82, n2) * smoothstep(2.2, 2.6, speed);',
    `    streak = smoothstep(0.7, 0.82, n2) * smoothstep(2.2, 2.6, speed);
    // S3 riffles: the same two-phase downstream noise (n2: strokes long along the flow) cut in two value steps, a pale crest and a dark trough
    riffle = (step(0.56, n2 * 0.65 + n1 * 0.35) - 0.6 * step(n2, 0.3)) * smoothstep(0.9, 1.7, speed) * (1.0 - streak) * near;`)
  f = must(f, '  col *= 1.0 + (0.08 * step(0.63, n) - 0.05 * step(n, 0.32)) * close * open;',
    `  col *= 1.0 + (0.10 * step(0.61, n) - 0.06 * step(n, 0.32)) * close * open;
  col *= 1.0 + riffle * 0.24;
  // S3 shore reflection: the land across the shore, painted in its tone, cut by the ripple bands (zero where nothing rises)
  if (vRefl.x > 0.003) {
    vec3 tone = reflTones[int(vRefl.y + 0.5)];
    float cutB = mix(0.72, mix(0.45, 1.0, step(0.36, n)), close);
    col = mix(col, tone, vRefl.x * 0.42 * cutB * open);
  }`)
  // Keep the sea's swell, moving river highlights and winter ice. On
  // still inland water use continuous normals and short wind strokes.
  f = must(f, '  vec2 tilt =', `  float lake = (1.0 - vSea) * (1.0 - river);
  paneK *= 1.0 - lake;
  ripN *= 1.0 - lake * 0.14;
  vec2 tilt =`)
  f = must(f, '  // A lighter band along the bank', `  if (lake > 0.5) {
    // District lake surfaces use shore = depth * 5. Real DEMs are
    // often flat on water, so recover the missing depth from distance.
    float bank = max(0.0, vShore * (0.94 + 0.12 * n1));
    float bed = max(bank * 0.2, min(vDepth, bank * 0.42));
    dk = smoothstep(0.0, 5.0, bed);
    sh = bank;
    vec3 shoal = mix(shallow, vWcS, vWcA);
    vec3 basin = mix(deep, vWcD, vWcA);
    col = mix(shoal, basin, 0.14 + 0.86 * dk);
  }
  // A lighter band along the bank`)
  f = must(f, '  col += vec3(0.06, 0.18, 0.16) * caustic;', `  caustic *= 1.0 - 0.42 * lake;
  col += vec3(0.12, 0.30, 0.25) * pow(max(caustic, 0.0), 0.82);`)
  f = must(f, '  vec3 sky = mix(skyLow, skyMid, smoothstep(0.0, 0.3, R.y));\n  sky = mix(sky, skyTop, smoothstep(0.4, 0.85, R.y));',
    `  vec3 sky = mix(skyLow, skyMid, smoothstep(0.0, 0.3, R.y));
  sky = mix(sky, skyTop, smoothstep(0.4, 0.85, R.y));
  float coastBand = (1.0 - smoothstep(0.04, 0.22, R.y)) * (0.45 + 0.55 * n3) * (1.0 - river * 0.5);
  sky = mix(sky, mix(reflTones[0], skyLow * 0.58, 0.38), coastBand * 0.42);`)
  f = must(f, '  col = mix(col, bay * (0.90 + 0.18 * n1), 0.64 * open * smoothstep(0.16, 0.53, sunDir.y));',
    '  col = mix(col, bay * (0.92 + 0.18 * n1), 0.24 * open * smoothstep(0.16, 0.53, sunDir.y));')
  f = must(f, 'col = mix(col, vec3(dot(col, vec3(.213,.715,.072))), .13 * open);',
    'col = mix(col, vec3(dot(col, vec3(.213,.715,.072))), .03 * open);')
  f = must(f, '  vec3 L = normalize(sunDir);', `  vec3 waterBase = col;
  vec3 L = normalize(sunDir);`)
  f = must(f, '  col += sunColor * glint', `  if (lake > 0.5) {
    vec2 wind = vec2(dot(vW.xz, flow), dot(vW.xz, vec2(-flow.y, flow.x)));
    float stroke = vnoise(wind * vec2(0.68, 0.10) - vec2(time * 0.28, 0.0));
    glint = smoothstep(0.73, 0.92, stroke) * smoothstep(0.45, 0.76, n2) * close * 0.38;
    float sunPath = pow(max(dot(R, L), 0.0), 36.0) * (0.35 + 0.65 * n2);
    glint += sunPath * 0.30;
  }
  glint *= mix(0.14, 1.0, fineWave);
  col += sunColor * pow(max(dot(R, L), 0.0), 190.0) * (0.28 + 1.15 * n4) * fineWave * open * mix(1.0, 0.35, river);
  col += sunColor * glint`)
  // Several sun terms overlap at grazing angles. Compress their sum
  // together to preserve the hue of the reflected light and the water
  // underneath. Foam and the reflection mask are applied afterwards.
  f = must(f, '  float wob = (vnoise', `  vec3 sheen = col - waterBase;
  float glare = max(0.0, max(sheen.r, max(sheen.g, sheen.b)));
  col = waterBase + sheen / (1.0 + glare * mix(0.95, 0.48, fineWave));
  float wob = (vnoise`)
  f = must(f, '  float shoreAmt = max(max(foam * (0.75 + 0.14 * ghibliFoam), crest * mix(0.22, 0.4 + 0.05 * ghibliFoam, vSea) * (1.0 - 0.75 * dioTight)), streak * 0.5) * near * open;',
    '  float frothy = 0.68 + 0.52 * smoothstep(0.32, 0.78, n3 * 0.6 + n4 * 0.4);\n  float shoreAmt = clamp(max(max(foam * (0.85 + 0.16 * ghibliFoam) * frothy, crest * mix(0.26, 0.48 + 0.08 * ghibliFoam, vSea) * (1.0 - 0.75 * dioTight) * (0.75 + 0.35 * n3)), streak * 0.65) * near * open, 0.0, 1.0);')
  f = must(f, '  col = mix(col, foamColor, shoreAmt);', `  if (lake > 0.5) {
    // A triangle spanning three bank points has no shore gradient.
    // Avoid filling the whole cove with a sheet of bright foam.
    shoreAmt *= smoothstep(0.02, 0.26, shoreSlope) * (0.24 + 0.36 * n);
  }
  col = mix(col, foamColor, shoreAmt);`)
  f += `
void main(){
  if (vShore < 0.0) {
    // S3 beach strip: the wet edge of the sand or shingle, as wide as the foam's breath (the dry beach is the terrain's own colour)
    float inl = -vShore;
    float ph = 0.5 + 0.5 * sin(time * (1.2 + vSea) + (vW.x + vW.z) * 0.13);
    float wob = (vnoise(vW.xz * 0.3 + time * 0.04) - 0.5) * 1.4;
    float wet = 1.4 + 4.4 * ph + wob;
    if (inl > wet) discard;
    vec3 sand = vFlow * beachLit * (0.85 - 0.07 * (1.0 - inl / max(wet, 0.5)));
    gl_FragColor = vec4(sand, 1.0);
    #include <fog_fragment>
    #include <colorspace_fragment>
  } else {
    rpWaterMain();
  }
}`
  return { vertex: v, fragment: f }
}

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x))
const lum = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
/** The tuned midday water the sea tints are lifted against (as the classes in water-material.ts: gouache.ts WATER_BY_LIGHT midday) */
const REF_SHALLOW = new THREE.Color('#36cdbf')
const REF_DEEP = new THREE.Color('#145c9e')
const REF_SHALLOW_LUM = lum(REF_SHALLOW)
const REF_DEEP_LUM = lum(REF_DEEP)

const SRGB = THREE.SRGBColorSpace
const hsl = { h: 0, s: 0, l: 0 }
const hsl2 = { h: 0, s: 0, l: 0 }

// Scaling a bright palette to the light's luminance can wash out its
// sRGB chroma. Restore the minimum channel span at constant hue and
// luminance, keeping all channels in gamut, even in the shallows.
const sample = new THREE.Color()
function retainChroma(c: THREE.Color, light: THREE.Color): void {
  const ref = light.getHSL(hsl, SRGB)
  const span = .905 * ref.s * (1 - Math.abs(2 * ref.l - 1))
  const { h, s, l } = c.getHSL(hsl2, SRGB)
  if (span <= s * (1 - Math.abs(2 * l - 1))) return
  const luminance = lum(c)
  let lo = span / 2
  let hi = 1 - lo
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2
    sample.setHSL(h, span / (1 - Math.abs(2 * mid - 1)), mid, SRGB)
    if (lum(sample) < luminance) lo = mid
    else hi = mid
  }
  c.copy(sample)
}

/**
 * The sea's shallow and deep tints for a biome row's `sea` colour under a light: shallow = the sea lifted toward the tuned shallows by 0.35,
 * deep = the sea darkened 0.8, both keep the row's hue and never fall below the tuned water's saturation (the
 * founder liked it saturated: 2026-10-07), then scaled to the light's own water brightness and given a touch of its sky like the classes
 */
export function seaTints(sea: THREE.Color, L: Light, out: { shallow: THREE.Color; deep: THREE.Color }): void {
  sea.getHSL(hsl, SRGB)
  const lift = sea.clone().lerp(REF_SHALLOW, 0.35)
  lift.getHSL(hsl2, SRGB)
  const refS = REF_SHALLOW.getHSL({ h: 0, s: 0, l: 0 }, SRGB)
  const refD = REF_DEEP.getHSL({ h: 0, s: 0, l: 0 }, SRGB)
  out.shallow.setHSL(hsl.h, Math.max(hsl2.s, refS.s), hsl2.l, SRGB)

  const dark = sea.clone().multiplyScalar(0.8)
  dark.getHSL(hsl2, SRGB)
  out.deep.setHSL(hsl.h, Math.max(hsl2.s, refD.s), hsl2.l, SRGB)
  // The light's own water brightness decides the luma (dusk stays dusk); the row only moves it by 15 % at most, as a lighter or darker sea
  const ks = (lum(L.water.shallow) / Math.max(1e-4, lum(out.shallow))) * clamp(lum(out.shallow) / REF_SHALLOW_LUM, 0.85, 1.15)
  const kd = (lum(L.water.deep) / Math.max(1e-4, lum(out.deep))) * clamp(lum(out.deep) / REF_DEEP_LUM, 0.85, 1.15)
  out.shallow.multiplyScalar(ks)
  out.deep.multiplyScalar(kd)
  for (const c of [out.shallow, out.deep]) {
    // A channel over 1 pulls the colour toward its own luma grey instead of clipping its hue
    const mx = Math.max(c.r, c.g, c.b)
    if (mx > 1) {
      const l = lum(c)
      const t = (mx - 1) / Math.max(1e-4, mx - l)
      c.setRGB(c.r + (l - c.r) * t, c.g + (l - c.g) * t, c.b + (l - c.b) * t)
    }
  }
  retainChroma(out.shallow, L.water.shallow)
  retainChroma(out.deep, L.water.deep)
}

/** The light a flat ground takes under this light (hemisphere sky + the sun on a level face): what lit terrain, sand and the far land read */
export function landLit(L: Light, out: THREE.Color): THREE.Color {
  const up = Math.max(0.12, Math.sin((L.el * Math.PI) / 180))
  out.copy(L.hemiSky).multiplyScalar(L.hemiI)
  out.r += L.sun.r * L.sunI * up
  out.g += L.sun.g * L.sunI * up
  out.b += L.sun.b * L.sunI * up
  return out.setRGB(Math.min(1.1, out.r), Math.min(1.1, out.g), Math.min(1.1, out.b))
}

const SCRATCH = { shallow: new THREE.Color(), deep: new THREE.Color() }
const LIT = new THREE.Color()

/** What the v2 water takes from the air (biome-air.ts AirState / BIOME_AIR_UNIFORMS values) */
export interface WaterAir {
  sea: THREE.Color
  seaAmt: number
  tones: THREE.Color[]
}

/** The v2 water material (bound like v1's); `on` false: today's material, nothing else changes */
export function makeWaterV2(sunDir: THREE.Vector3 | undefined, on: boolean = water2On()): THREE.ShaderMaterial {
  const m = bindWater(makeWater(lightFor('midday'), false), sunDir)
  if (!on) return m
  const s = waterV2Sources()
  m.vertexShader = s.vertex
  m.fragmentShader = s.fragment
  m.defines = { ...(m.defines ?? {}), [WATER2_DEFINE]: '' }
  Object.assign(m.uniforms, {
    seaS: { value: new THREE.Color() },
    seaD: { value: new THREE.Color() },
    seaAmt: { value: 0 },
    reflTones: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
    beachLit: { value: new THREE.Color(1, 1, 1) },
  })
  return m
}

export const isWaterV2 = (m: THREE.ShaderMaterial): boolean => !!m.defines && WATER2_DEFINE in m.defines

/** The part's light on the water (v2 only; the material of ?w3dwater2=off is left as it was built) and the air's sea, tones and beach light */
export function setWaterV2(m: THREE.ShaderMaterial, L: Light, air: WaterAir): void {
  if (!isWaterV2(m)) return
  setWaterLight(m, L)
  const u = m.uniforms
  seaTints(air.sea, L, SCRATCH)
  u.seaS.value.copy(SCRATCH.shallow)
  u.seaD.value.copy(SCRATCH.deep)
  u.seaAmt.value = air.seaAmt
  landLit(L, LIT)
  for (let i = 0; i < 4; i++) u.reflTones.value[i].copy(air.tones[i]).multiply(LIT)
  u.beachLit.value.copy(LIT)
}
