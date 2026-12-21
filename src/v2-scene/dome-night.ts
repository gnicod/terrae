// World v2 S5b: the night in the sky dome's OWN fragment shader (makeSky stays v1's; v2 patches its source once, before the first compile).
//
// What this replaces: S5 drew the stars and the moon as a THREE.Points mesh (night-sky.ts, +1 draw call at night). Here they are two terms of
// the dome's fragment, so the night costs no draw call and the stars cannot disagree with the dome:
//   stars   a hashed per-direction sparkle: the direction is cut into cells on its cube face (gnomonic, density evened out), one star at
//           most per cell, 1 to 2 css px wide, a slow twinkle on uTime, faded toward the horizon (haze and the town glow cover the low
//           sky). Pure function of the direction: the same sky every ride.
//   moon    a disc and a halo on the key light's direction (uMoon.xyz; uMoon.w is its visibility, 0 when the real moon is under the horizon)
//   town    the horizon glow toward the far town (uTown), as S5
// By day uNight is 0: the night block is behind a uniform branch and the sun disc keeps its factor (1.0 - uNight) = 1, so the dome
// evaluates to makeSky's, value for value. ?w3dnight=off never calls this (the dome is v1's source).
import * as THREE from 'three'
import { NIGHT_UNIFORMS } from './painted-night'

/** The dome's night uniforms that are not the one night amount: the moon (xyz unit direction, w disc visibility) and the star clock / pixel scale */
export const DOME_NIGHT = {
  moon: { value: new THREE.Vector4(0, 1, 0, 1) },
  time: { value: 0 },
  /** css px scale of a star (1 on a 1x screen, up to 2 on a dense one) */
  px: { value: 1 },
}

/** Cells per unit of the cube face (the face runs -1..1): about 3.5 css px a cell at the face centre on a 50 degree view */
export const STAR_CELLS = 170
/** Share of cells that hold a star (at the face centre; the corners are thinned by the gnomonic stretch) */
export const STAR_SHARE = 0.017

export const DOME_PARS = `uniform float uNight;
uniform vec4 uTown;
uniform vec4 uMoon;
uniform float uTime;
uniform float uPx;
vec3 domeHash(vec3 p3) { p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }
`

/** The sun disc's factor: it gives way to the moon as the night comes */
const SUN_FROM = 'smoothstep(0.9992,0.9995,s)*1.0'
const SUN_TO = 'smoothstep(0.9992,0.9995,s)*(1.0-uNight)'
const END_FROM = 'gl_FragColor=vec4(c,1.0);'

export const DOME_NIGHT_BLOCK = `if (uNight > 0.001) {
  vec2 th = normalize(d.xz + vec2(1e-5));
  float tg = max(dot(th, uTown.xz), 0.0);
  c += vec3(1.0, 0.56, 0.24) * (uTown.w * uNight * pow(tg, 5.0) * exp(-max(h, 0.0) * 16.0) * 0.2);
  float sk = smoothstep(0.1, 0.9, uNight) * smoothstep(0.03, 0.3, h);
  if (sk > 0.0) {
    vec3 ad = abs(d);
    vec2 uv; float face;
    if (ad.y > ad.x && ad.y > ad.z) { uv = d.xz / ad.y; face = d.y > 0.0 ? 0.0 : 1.0; }
    else if (ad.x > ad.z) { uv = d.yz / ad.x; face = d.x > 0.0 ? 2.0 : 3.0; }
    else { uv = d.xy / ad.z; face = d.z > 0.0 ? 4.0 : 5.0; }
    vec2 g = uv * ${STAR_CELLS.toFixed(1)};
    vec2 cell = floor(g);
    vec3 hs = domeHash(vec3(cell, face));
    float thin = pow(1.0 + dot(uv, uv), -1.5);
    if (hs.x < ${STAR_SHARE.toFixed(4)} * thin) {
      vec2 sp = cell + 0.3 + 0.4 * hs.yz;
      float pix = min(length(fwidth(g)), 0.6);
      float big = step(0.9, fract(hs.y * 13.7));
      float rad = pix * uPx * (0.6 + 0.35 * step(0.55, fract(hs.z * 9.1)) + 0.6 * big);
      float st = 1.0 - smoothstep(rad * 0.25, rad, length(g - sp));
      float tw = 0.82 + 0.18 * sin(uTime * (0.6 + fract(hs.y * 9.17) * 1.4) + hs.z * 40.0);
      vec3 tint = mix(vec3(0.82, 0.88, 1.0), vec3(1.0, 0.93, 0.82), fract(hs.z * 3.7));
      c += tint * (st * tw * (0.45 + 0.55 * fract(hs.x * 977.0)) * 1.6 * sk);
    }
  }
  float ms = dot(d, uMoon.xyz);
  float mk = uMoon.w * smoothstep(0.35, 0.85, uNight);
  float disc = smoothstep(0.99962, 0.99968, ms);
  float shade = 0.9 + 0.1 * smoothstep(-0.6, 0.6, dot(d - uMoon.xyz, vec3(0.7, 0.3, 0.0)) * 120.0);
  c += (vec3(0.93, 0.95, 1.0) * shade * disc + vec3(0.6, 0.72, 1.0) * (pow(max(ms, 0.0), 160.0) * 0.55 + pow(max(ms, 0.0), 24.0) * 0.07)) * mk;
}
`

/** Patches a makeSky dome material in place (call once, before its first render) */
export function patchDomeNight(mat: THREE.ShaderMaterial): void {
  const src = mat.fragmentShader
  if (!src.includes(SUN_FROM) || !src.includes(END_FROM)) throw new Error('dome-night: makeSky fragment changed, update the patch')
  mat.uniforms.uNight = NIGHT_UNIFORMS.night
  mat.uniforms.uTown = NIGHT_UNIFORMS.town
  mat.uniforms.uMoon = DOME_NIGHT.moon
  mat.uniforms.uTime = DOME_NIGHT.time
  mat.uniforms.uPx = DOME_NIGHT.px
  mat.fragmentShader = DOME_PARS + src.replace(SUN_FROM, SUN_TO).replace(END_FROM, DOME_NIGHT_BLOCK + END_FROM)
}
