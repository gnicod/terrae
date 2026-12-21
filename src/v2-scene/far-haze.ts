// World v2 F5 backdrop, part one: the per-biome haze curve of the far rings.
//
// Today the far materials take the near cells' fog: smoothstep(600 m, 14 km) of the view depth, so everything past ~14 km sits on the last
// PF3 step (1.0) and the ridges at 8, 25 and 70 km are one washed gradient. The far rings (R2 ground, the sea, the cities, R3 ring and
// peaks) take a staircase of their own instead: the fog factor steps to 0.25 / 0.5 / 0.75 / 1 at four distances, so the near ridge (5-15 km)
// stands on step 0.5, the middle ridges (20-40 km) on 0.75 and the horizon (60-110 km) on 1.0. The same four PF3 steps, laid by
// distance instead of by a smoothstep that saturates early.
//
//   - the distances scale with the biome's haze (hazeScale: thick Atlantic and garrigue air steps in earlier, thin alpine air later),
//     eased over AIR_EASE_S with the air uniforms (biome-air.ts publishes the eased density here), so nothing pops when the biome changes
//   - high ground stands out of the haze: the view depth shrinks with the height above the haze floor (the same smoothstep and 300 / 2500 m
//     band as the near fog's FOG_HIGH_*), so a snow summit at 45 km reads on 0.75 while the foothills in front of it read on 1.0
//   - the curve is laid on the far ground only: it blends in with the distance OUTSIDE the rectangle the near cells cover (uHole), 0 at the
//     near cells' edge, 1 from FAR_HAZE_BLEND_M further. At the edge the fog is the cells' own, so no value edge shows where R1 meets R2
//
// 0 draw calls, 0 textures: a handful of ALU in the far fragment (one smoothstep sum, a pow, a mix). ?w3dbackdrop=off drops the define.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import { LONG_EDGE, LONG_LAST_K, LONG_LAYERS, LONG_MELT } from '../v2/long-view'

/** ?w3dbackdrop=off with the dev hooks on: today's far look (fog, colours) and no horizon cloud banks */
export function backdropOff(): boolean {
  return engineDebug().backdropOff
}

/** The distances (view depth, metres) where the fog reaches 0.25 / 0.5 / 0.75 / 1.0, for the temperate air (hazeDensity 0.3) */
export const HAZE_STEPS_M: readonly [number, number, number, number] = [1800, 3900, 17500, 50000]
/** Half width of each step's rise, as a share of its distance */
export const HAZE_EDGE = 0.12
/** The curve blends in over this many metres of ground outside the rectangle the near cells cover */
export const FAR_HAZE_BLEND_M: readonly [number, number] = [150, 3500]
/** How much the view depth shrinks with height (1 + K * h^2 at 2500 m above the haze floor) */
export const HAZE_HEIGHT_K = 1.2
const HIGH_FROM_M = 300
const HIGH_TO_M = 2500

/** Shared uniforms of the far materials: the four step distances and the blend range */
export const FAR_HAZE_UNIFORMS = {
  farHazeS: { value: new THREE.Vector4(...HAZE_STEPS_M) },
  farHazeB: { value: new THREE.Vector2(...FAR_HAZE_BLEND_M) },
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const sstep = (a: number, b: number, x: number): number => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

/** The step distances' scale from the biome's haze density (0.1 thin .. 0.6 thick): 1.1 down to 0.9, 1.0 at the typical 0.3 */
export function hazeScale(density: number): number {
  return clamp(1.15 - 0.5 * density, 0.9, 1.1)
}

/** The four step distances of a density (metres) */
export function hazeSteps(density: number): [number, number, number, number] {
  const k = hazeScale(density)
  return [HAZE_STEPS_M[0] * k, HAZE_STEPS_M[1] * k, HAZE_STEPS_M[2] * k, HAZE_STEPS_M[3] * k]
}

/** Publish the eased haze density of the air state (biome-air.ts calls this with every step) */
export function setFarHaze(density: number): void {
  const s = hazeSteps(density)
  FAR_HAZE_UNIFORMS.farHazeS.value.set(s[0], s[1], s[2], s[3])
}

/** The view depth with the height taken out: high ground reads nearer (JS mirror of the shader), `h` = metres over the haze floor */
export function hazeDepth(depth: number, h: number): number {
  const t = sstep(HIGH_FROM_M, HIGH_TO_M, h)
  return depth / (1 + HAZE_HEIGHT_K * t * t)
}

/** The far fog factor of a view depth (JS mirror of the shader): 0.25 times the sum of the four rises */
export function farFog(depth: number, h: number, density = 0.3): number {
  const d = hazeDepth(depth, h)
  const s = hazeSteps(density)
  let f = 0
  for (const v of s) f += sstep(v * (1 - HAZE_EDGE), v * (1 + HAZE_EDGE), d)
  return 0.25 * f
}

/** The near cells' fog factor (the scene fog, gouache.ts patchFogChunks): the distance smoothstep with the high-ground far, and the valley haze */
export function nearFog(depth: number, h: number, fogNear: number, fogFar: number, hazeAmt = 0.3, hazeFloor = 40): number {
  const high = sstep(hazeFloor + 300, hazeFloor + 2500, h)
  const fd = sstep(fogNear, fogFar * (1 + 19 * high * high), depth)
  const hf = hazeAmt * Math.exp(-Math.max(h - hazeFloor, 0) / 230) * (1 - Math.exp(-Math.max(depth - 400, 0) / 2500))
  return clamp(Math.max(fd, hf), 0, 1)
}

/** How much of the curve a far fragment takes, from its distance outside the near cells' rectangle (metres, 0 inside) */
export function farHazeWeight(outside: number): number {
  return sstep(FAR_HAZE_BLEND_M[0], FAR_HAZE_BLEND_M[1], outside)
}

/** The fog factor a far fragment gets before the PF3 snap: the cells' own at the near rings' edge, the curve further out (valley haze kept) */
export function farFragmentFog(depth: number, h: number, outside: number, fogNear: number, fogFar: number, density = 0.3, hazeAmt = 0.3): number {
  const std = nearFog(depth, h, fogNear, fogFar, hazeAmt)
  const hf = hazeAmt * Math.exp(-Math.max(h - 40, 0) / 230) * (1 - Math.exp(-Math.max(depth - 400, 0) / 2500))
  const w = farHazeWeight(outside)
  return std + (Math.max(farFog(depth, h, density), hf) - std) * w
}

const f4 = (n: number) => n.toFixed(4)

/** The GLSL block that goes ahead of the PF3 snap in the fog chunk (gouache-air.ts FOG_BANDS_GLSL); `hf` is the chunk's valley haze */
export const FAR_HAZE_GLSL = `#ifdef RP_FARHAZE
  {
    float fhT = smoothstep(hFog.y + ${f4(HIGH_FROM_M)}, hFog.y + ${f4(HIGH_TO_M)}, vFH);
    float fhD = vFD / (1.0 + ${f4(HAZE_HEIGHT_K)} * fhT * fhT);
    vec4 fhS = farHazeS;
    float fhF = 0.25 * (smoothstep(fhS.x * ${f4(1 - HAZE_EDGE)}, fhS.x * ${f4(1 + HAZE_EDGE)}, fhD) + smoothstep(fhS.y * ${f4(1 - HAZE_EDGE)}, fhS.y * ${f4(1 + HAZE_EDGE)}, fhD)
      + smoothstep(fhS.z * ${f4(1 - HAZE_EDGE)}, fhS.z * ${f4(1 + HAZE_EDGE)}, fhD) + smoothstep(fhS.w * ${f4(1 - HAZE_EDGE)}, fhS.w * ${f4(1 + HAZE_EDGE)}, fhD));
    float fhOut = max(max(uHole.x - vFarXZ.x, vFarXZ.x - uHole.z), max(uHole.y - vFarXZ.y, vFarXZ.y - uHole.w));
#ifdef RP_SEA_SOFT
    fhOut = 1e9;
#endif
    fgB = mix(fgB, max(fhF, hf), smoothstep(farHazeB.x, farHazeB.y, fhOut));
  }
#endif`

// ---------- LV1: the long view (packages/terrae/src/v2/long-view.ts holds the maths and its JS mirror) ----------

/** ?w3dlongview=on: the long view (off by default: today's far haze, ring reach and ring heights). Needs the backdrop (F5) on */
export function longViewOn(): boolean {
  return engineDebug().longViewOn && !backdropOff()
}

/** The long view's per-frame uniform: x = the bands' stretch from the eye's height (altStretch), y = the shown ring's reach (m) */
export const LONG_VIEW_UNIFORMS = {
  farLongA: { value: new THREE.Vector2(1, 110000) },
}

const lvRise = (l: readonly [number, number, number, number], edge = LONG_EDGE): string => {
  const c = ['x', 'y', 'z', 'w']
  const v = l[3] < 0 ? `lvS.w * ${f4(LONG_LAST_K)}` : l[3] === 0 ? `lvS.${c[l[1]]}` : `sqrt(lvS.${c[l[1]]} * lvS.${c[l[2]]})`
  return `${f4(l[0])} * smoothstep(${v} * ${f4(1 - edge)}, ${v} * ${f4(1 + edge)}, lvD)`
}

// ---------- LV6: clear air ----------
//
// A real clear day (visibility 60-150 km): the haze is mostly low air (scale height ~1.2 km), so what matters is the optical depth of
// the ray, not its length. A plane at 1500 m looking down at the coast crosses 40 km but mostly thin air; a ridge at 2500 m stands over
// the haze. The mean density along a straight ray from the eye (height a over the haze floor) to the fragment (height b) is
//   r = H * |exp(-a / H) - exp(-b / H)| / |b - a|     (exp(-(a + b) / 2H) when level)
// and the far haze reads its distance as CLEAR_FROM + (d - CLEAR_FROM) * r / CLEAR_K past CLEAR_FROM (the near cells' own fog is untouched
// inside it, so the join shows no step). r replaces both F5's high-ground shrink and LV1's altitude stretch (the two fake the same thing).
// The in-scatter colour leans to the zenith's hue away from the sun (Rayleigh: blue, a little richer) and warm and brighter toward it
// (Mie forward lobe), fading to the dome's own colour where the sky share starts (LONG_SKY) so the horizon keeps matching the sky

/** ?w3dair=on with the long view: the clear-day aerial perspective */
export function clearAirOn(): boolean {
  return engineDebug().clearAir && longViewOn()
}
/** The haze's scale height (m) */
export const CLEAR_H_M = 1200
/** The distance past which the clear air acts (the near cells' second fog step) */
export const CLEAR_FROM_M = 3900
/** The far layers sit this much further out in a clear day (visibility ~100 km against ~50 km) */
export const CLEAR_K = 1.9
/** Past this the air thickens to the plain length again (the last layers reach the horizon at 75-100 km, as a real horizon does: 3 % left at 90 km) */
export const CLEAR_TO_M = 60000
/** Out-of-sun in-scatter: the share that moves to the zenith's hue; toward the sun: the sun colour added */
export const CLEAR_BLUE = 0.4
/** The share of the dome's own hue on the view ray the in-scatter takes */
export const CLEAR_SKY = 0.3
export const CLEAR_SUN = 0.12

/** Mean air density along a ray from height `a` to height `b` (both over the haze floor, >= 0), against the density at the floor */
export function rayDensity(a: number, b: number, h = CLEAR_H_M): number {
  const A = Math.max(a, 0)
  const B = Math.max(b, 0)
  if (Math.abs(B - A) < 20) return Math.exp(-0.5 * (A + B) / h)
  return (h * Math.abs(Math.exp(-A / h) - Math.exp(-B / h))) / Math.abs(B - A)
}

/** The distance the far haze reads in a clear day (JS mirror of the shader) */
/** `n` = the depth factor the haze had inside CLEAR_FROM_M before (1 / (high-ground shrink x altitude stretch)): that stays, the clear air acts past it */
export function clearAirDepth(depth: number, a: number, b: number, n = 1): number {
  const r = rayDensity(a, b)
  return depth < CLEAR_FROM_M ? depth * n : CLEAR_FROM_M * n + r * ((Math.min(depth, CLEAR_TO_M) - CLEAR_FROM_M) / CLEAR_K + Math.max(depth - CLEAR_TO_M, 0))
}

const CLEAR_RAY_GLSL = (aExpr: string, bExpr: string, out: string, dist: string, near: string) => `float caA = max(${aExpr}, 0.0);
    float caB = max(${bExpr}, 0.0);
    float caR = abs(caB - caA) < 20.0 ? exp(-0.5 * (caA + caB) / ${f4(CLEAR_H_M)}) : ${f4(CLEAR_H_M)} * abs(exp(-caA / ${f4(CLEAR_H_M)}) - exp(-caB / ${f4(CLEAR_H_M)})) / abs(caB - caA);
    float ${out} = ${dist} < ${f4(CLEAR_FROM_M)} ? ${dist} * ${near} : ${f4(CLEAR_FROM_M)} * ${near} + caR * ((min(${dist}, ${f4(CLEAR_TO_M)}) - ${f4(CLEAR_FROM_M)}) / ${f4(CLEAR_K)} + max(${dist} - ${f4(CLEAR_TO_M)}, 0.0));`

/** The fog chunk: the haze distance of a far fragment from the ray's optical depth (replaces lvD) */
export const CLEAR_AIR_DEPTH_GLSL = '    ' + CLEAR_RAY_GLSL('cameraPosition.y - hFog.y', 'vFH - hFog.y', 'lvD', 'vFD', `(1.0 / ((1.0 + ${f4(HAZE_HEIGHT_K)} * lvT * lvT) * farLongA.x))`)

/** The fog chunk, after fgCol: the in-scatter hue by the view ray against the sun (fades out as the sky share starts) */
export const CLEAR_AIR_SCATTER_GLSL = `#if defined(RP_FARHAZE) && defined(RP_LONGVIEW) && defined(RP_CLEARAIR)
  {
    vec3 caD = normalize(vec3(vFarXZ.x, vFH, vFarXZ.y) - cameraPosition);
    float caS = pow(max(dot(caD, normalize(lvSunDir)), 0.0), 4.0);
    float caK = (1.0 - smoothstep(0.6, 1.0, fogFactor)) * smoothstep(0.05, 0.3, fogFactor);
    float caL = dot(fgCol, vec3(0.2126, 0.7152, 0.0722));
    // The in-scatter takes two hues at the haze's own value: the zenith's (Rayleigh: blue away from the sun, half the zenith's saturation, and
    // less of it as the sun gets low, when the whole haze is warm: a teal ridge against an orange horizon read as a seam) and the dome's own
    // hue on this view ray (the haze IS the sky's colour there, so the far ridge never leaves the horizon's tint)
    vec3 caW = vec3(0.2126, 0.7152, 0.0722);
    vec3 caHue = lvTop / max(dot(lvTop, caW), 0.02);
    vec3 caBlue = caL * mix(vec3(1.0), min(caHue, vec3(2.2)), 0.5);
    vec3 caSky = mix(lvBot, lvMid, smoothstep(-0.02, 0.16, caD.y));
    caSky = mix(caSky, lvTop, smoothstep(lvRamp.x, lvRamp.y, caD.y));
    caSky = linearToOutputTexel(vec4(caSky, 1.0)).rgb;
    caSky *= caL / max(dot(caSky, caW), 0.02);
    float caE = mix(0.3, 1.0, smoothstep(0.08, 0.45, normalize(lvSunDir).y));
#ifdef RP_SEA_SOFT
    caK *= 0.4;
#endif
    fgCol = mix(fgCol, caBlue, ${f4(CLEAR_BLUE)} * caE * (1.0 - caS) * caK);
    fgCol = mix(fgCol, caSky, ${f4(CLEAR_SKY)} * caK);
    fgCol += lvSunCol * (${f4(CLEAR_SUN)} * caS * caK);
  }
#endif`

/** The post combine's ground haze, altitude-aware (the same ray density and clear distance, in the pixel's world position) */
const COMBINE_F = '(1.0 - exp(-max(dist - 900.0, 0.0) / haze.x)) * mix(0.55, 1.0, hm)'
export function clearAirCombine(frag: string): string {
  if (!frag.includes(COMBINE_F)) throw new Error('far-haze: post combine changed, update clearAirCombine')
  return frag.replace(COMBINE_F, `(1.0 - exp(-max(caE - 900.0, 0.0) / haze.x)) * mix(0.55, 1.0, hm)`).replace(
    '  float f = ',
    `  ${CLEAR_RAY_GLSL('camWorld[3].y - haze.w', 'wy - haze.w', 'caE', 'dist', '1.0')}
  float f = `,
  )
}

/**
 * LV3: the far sea's layers rise over this share of their distance (land keeps LONG_EDGE). On ridges a step reads as the next
 * layer of hills; on the flat sea it is a straight horizontal seam across the water, so the sea (RP_SEA_SOFT, far-sea.ts) eases through
 */
export const SEA_LONG_EDGE = 0.55
// The far sea also takes the far haze inside the near cells' rectangle (RP_SEA_SOFT sets the distance outside it to "far"): the
// cells' own sea stops at 1.5 km there (far-urban.ts SEA_CUT_M), so the far sea under the rectangle is all the sea there is past
// that, and the rectangle's scene-fog curve would draw its outline on the water as a darker trapezoid

/**
 * The GLSL block that goes AFTER the PF3 snap in the fog chunk: far fragments outside the near cells' rectangle take the long
 * layered haze instead of the snapped quarter steps (the snap's first two steps are the layers' first two, so the join shows nothing)
 */
export const LONG_VIEW_GLSL = `#if defined(RP_FARHAZE) && defined(RP_LONGVIEW)
  {
    float lvT = smoothstep(hFog.y + ${f4(HIGH_FROM_M)}, hFog.y + ${f4(HIGH_TO_M)}, vFH);
#ifdef RP_CLEARAIR
${CLEAR_AIR_DEPTH_GLSL}
#else
    float lvD = vFD / ((1.0 + ${f4(HAZE_HEIGHT_K)} * lvT * lvT) * farLongA.x);
#endif
    vec4 lvS = farHazeS;
#ifdef RP_SEA_SOFT
    float lvF = max(${LONG_LAYERS.map((l) => lvRise(l, SEA_LONG_EDGE)).join('\n      + ')},
      smoothstep(farLongA.y * ${f4(LONG_MELT[0])}, farLongA.y * ${f4(LONG_MELT[1])}, vFD));
    float lvH = 0.25 * (smoothstep(0.02, 0.23, hf) + smoothstep(0.27, 0.48, hf));
#else
    float lvF = max(${LONG_LAYERS.map((l) => lvRise(l)).join('\n      + ')},
      smoothstep(farLongA.y * ${f4(LONG_MELT[0])}, farLongA.y * ${f4(LONG_MELT[1])}, vFD));
    float lvH = 0.25 * (smoothstep(0.075, 0.175, hf) + smoothstep(0.325, 0.425, hf));
#endif
    float lvOut = max(max(uHole.x - vFarXZ.x, vFarXZ.x - uHole.z), max(uHole.y - vFarXZ.y, vFarXZ.y - uHole.w));
#ifdef RP_SEA_SOFT
    lvOut = 1e9;
#endif
    fogFactor = mix(fogFactor, clamp(max(lvF, lvH), 0.0, 1.0), smoothstep(farHazeB.x, farHazeB.y, lvOut));
  }
#endif`

// ---------- LV2: the far haze ends on the sky's own colour ----------
//
// LV1 left the melted far ground on the plain haze colour, and the post pass (post.ts combine) then hazed it a second time toward its
// own horizon colour and gave the chroma back: the ground under the horizon read as a khaki band against the dome (measured on the
// golden 1500 m pair over Nice: band 212,187,147 against a sky of 241,202,154). With the long view on, a far fragment's colour goes to
// the dome's colour along its own view ray as its fog climbs over LONG_SKY (the same top / mid / bot gradient and sun glow as makeSky,
// read from the dome's live uniforms), and it writes that share into its alpha above 1 (the scene target is half float; water writes
// alpha under 1 and the post's mirror only reads alpha < 0.995), so the post pass leaves that share of the pixel unhazed and un-occluded
// like the sky beside it. Near and middle ridges (fog under LONG_SKY[0]) keep their layered values and the post haze as before.

/** The far fog range over which the colour goes from the haze to the dome's colour along the view ray */
export const LONG_SKY: readonly [number, number] = [0.8, 1.0]

type DomeUniforms = Record<string, { value: unknown }>
let dome: DomeUniforms | null = null
const DOME_FALLBACK = { top: new THREE.Color(), mid: new THREE.Color(), bot: new THREE.Color(), ramp: new THREE.Vector2(0.12, 0.5), sunDir: new THREE.Vector3(0, 1, 0), sunCol: new THREE.Color() }
const domeValue = (k: keyof typeof DOME_FALLBACK) => ({
  get value(): unknown {
    return dome?.[k]?.value ?? DOME_FALLBACK[k]
  },
})

/** The far materials' view of the sky dome: each reads the dome material's live uniform (bindLongViewDome), so a light change needs no copy */
export const LONG_SKY_UNIFORMS = {
  lvTop: domeValue('top'),
  lvMid: domeValue('mid'),
  lvBot: domeValue('bot'),
  lvRamp: domeValue('ramp'),
  lvSunDir: domeValue('sunDir'),
  lvSunCol: domeValue('sunCol'),
}

/** The sky rig hands its dome material's uniforms over (makeSky: top, mid, bot, ramp, sunDir, sunCol) */
export function bindLongViewDome(u: DomeUniforms): void {
  dome = u
}

/** A disposed sky rig lets its dome go (only if it is still the one bound) */
export function unbindLongViewDome(u: DomeUniforms): void {
  if (dome === u) dome = null
}

/** JS mirror of the dome's colour along a unit direction (makeSky without the sun disc), linear rgb */
export function domeColour(d: readonly [number, number, number], u: { top: THREE.Color; mid: THREE.Color; bot: THREE.Color; ramp: THREE.Vector2; sunDir: THREE.Vector3; sunCol: THREE.Color }): THREE.Color {
  const h = d[1]
  const c = u.bot.clone().lerp(u.mid, sstep(-0.02, 0.16, h))
  c.lerp(u.top, sstep(u.ramp.x, u.ramp.y, h))
  const sd = u.sunDir.clone().normalize()
  const s = Math.max(d[0] * sd.x + d[1] * sd.y + d[2] * sd.z, 0)
  const g = Math.pow(s, 40) * 0.35 + Math.pow(s, 5) * 0.12
  return c.add(u.sunCol.clone().multiplyScalar(g))
}

/** The uniform declarations the sky block needs (patchFar adds them with the long view) */
export const LONG_SKY_PARS = 'uniform vec3 lvTop;\nuniform vec3 lvMid;\nuniform vec3 lvBot;\nuniform vec2 lvRamp;\nuniform vec3 lvSunDir;\nuniform vec3 lvSunCol;\n'

/**
 * The GLSL block that goes AFTER the fog mix in the fog chunk: the fragment's colour toward the dome's colour on its own view ray
 * as its fog climbs over LONG_SKY, and that share written into alpha above 1 for the post pass (longViewCombine)
 */
export const LONG_VIEW_SKY_GLSL = `#if defined(RP_FARHAZE) && defined(RP_LONGVIEW)
  {
    float lvSk = smoothstep(${f4(LONG_SKY[0])}, ${f4(LONG_SKY[1])}, fogFactor);
    if (lvSk > 0.0) {
      vec3 lvDir = normalize(vec3(vFarXZ.x, vFH, vFarXZ.y) - cameraPosition);
      vec3 lvC = mix(lvBot, lvMid, smoothstep(-0.02, 0.16, lvDir.y));
      lvC = mix(lvC, lvTop, smoothstep(lvRamp.x, lvRamp.y, lvDir.y));
      float lvS = max(dot(lvDir, normalize(lvSunDir)), 0.0);
      lvC += lvSunCol * (pow(lvS, 40.0) * 0.35 + pow(lvS, 5.0) * 0.12);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, linearToOutputTexel(vec4(lvC, 1.0)).rgb, lvSk);
    }
    gl_FragColor.a = 1.0 + lvSk;
  }
#endif`

/** The post combine's lines the long view changes: the occlusion and the distance haze skip the share of a pixel that is sky (alpha - 1) */
const COMBINE_AO = '  if (useAO > 0.5) col *= texture2D(tAO, vUv).r;'
const COMBINE_HAZE = '* haze.y * (1.0 - sky);'

/** The post combine with the long view: a far fragment's sky share (alpha over 1) takes no occlusion and no distance haze, like the sky */
export function longViewCombine(frag: string): string {
  if (!frag.includes(COMBINE_AO) || !frag.includes(COMBINE_HAZE)) throw new Error('far-haze: post combine changed, update longViewCombine')
  return frag
    .replace(COMBINE_AO, '  float lvSky = clamp(col4.a - 1.0, 0.0, 1.0);\n  if (useAO > 0.5) col *= mix(texture2D(tAO, vUv).r, 1.0, lvSky);')
    .replace(COMBINE_HAZE, '* haze.y * (1.0 - max(sky, lvSky));')
}
