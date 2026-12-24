// World v2 S14 painted sky & spectacular illumination: patches v2's sky dome in place (composing cleanly alongside S5b
// patchDomeNight and LV2 bindLongViewDome) to add dithered 6-step gouache sky bands, azimuthal sunset/dawn warm horizon wrap,
// Belt-of-Venus anti-sun twilight, multi-ring painted solar corona + radial crepuscular light shafts (fading smoothly to 0 as
// night approaches), plus high-altitude biome cloud species (Mediterranean cirrus streaks, Alpine/Canary lenticular caps,
// Atlantic cloud streets) in one lightweight mesh.
//
// v1's makeSky in shared-scene/gouache.ts stays untouched. EngineDebug.sky2Off (?w3dsky2=off) leaves the dome unpatched.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import type { BiomeId } from '../shared/biome-palette'
import { seeded, type Light } from '../shared-scene/gouache'
import { GRADE_UNIFORMS, lowSunShare } from './painted-light'

export const skyDramaOff = (): boolean => engineDebug().sky2Off

export type HighCloudSpecies = 'cirrus' | 'lenticular' | 'streets' | 'none'

/** Pick the high-sky cloud species from the biome and live weather */
export function highCloudSpecies(biome: BiomeId, sky: string | null): HighCloudSpecies {
  if (sky === 'fog' || sky === 'rain' || sky === 'snow' || sky === 'storm') return 'none'
  switch (biome) {
    case 'andean-puna':
    case 'carpathian-forest':
    case 'honshu-cedar':
    case 'alpine-high':
    case 'alpine-valley':
    case 'dolomites':
    case 'canary-volcanic':
      return 'lenticular'
    case 'nordic-fjord':
    case 'pacific-rainforest':
    case 'cape-fynbos':
    case 'sunda-terraces':
    case 'atlantic-green':
    case 'uk-upland':
    case 'chalk-coast':
      return 'streets'
    case 'jura-pastures':
    case 'rioja-vines':
    case 'apulian-olive':
    case 'dinaric-karst':
    case 'red-centre':
    case 'med-coast':
    case 'garrigue':
    case 'lavender':
    case 'tuscan-hills':
    case 'meseta':
    case 'northern-farm':
    case 'english-lowland':
    case 'volcanic-uplands':
    case 'temperate':
      return 'cirrus'
  }
}

/** Opacity/presence target 0..1 for the high-sky cloud layer under the current weather */
export function highCloudTarget(sky: string | null): number {
  switch (sky) {
    case null:
    case 'clear':
      return 0.88
    case 'partly':
      return 1
    case 'overcast':
      return 0.45
    default:
      return 0
  }
}

export const PAINTED_SKY_UNIFORMS = {
  sunRaw: { value: new THREE.Color('#fff4d8') },
  twilightCol: { value: new THREE.Color('#5c6898') },
  /** Low-sun illumination strength * (1 - nightNow): 1 at dawn/golden/dusk, 0 at midday and at night */
  glowK: { value: 0 },
  /** Day presence (1 - nightNow): fades the stepped day band modulation gently at night so star skies stay velvet */
  dayK: { value: 1 },
}

const SKY_DRAMA_PARS = `uniform vec3 uSkySunRaw;
uniform vec3 uSkyTwilight;
uniform float uSkyGlowK;
uniform float uSkyDayK;
float sdHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sdNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(sdHash(i), sdHash(i + vec2(1.0, 0.0)), f.x),
    mix(sdHash(i + vec2(0.0, 1.0)), sdHash(i + vec2(1.0, 1.0)), f.x),
    f.y
  );
}
`

const END_FROM = 'gl_FragColor=vec4(c,1.0);'

// Injected right before gl_FragColor=vec4(c,1.0); (and before/after DOME_NIGHT_BLOCK — both add onto `c`):
// dithered gouache staircase bands, azimuthal warm horizon wrap toward a low sun, anti-sun Belt of Venus,
// delicate high-altitude procedural cirrus wisps, inner gouache solar ring, and radial crepuscular light fan.
const SKY_DRAMA_BLOCK = `if (uSkyDayK > 0.001) {
  float sdIgn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  float sdH = h + sdIgn * 0.012;
  float sdMidTop = smoothstep(ramp.x, ramp.y, sdH);
  float sdStair = floor(sdMidTop * 6.0 + 0.5) / 6.0;
  float sdStepDelta = (sdStair - sdMidTop) * (0.12 + 0.24 * uSkyGlowK) * uSkyDayK * smoothstep(0.02, 0.16, sdH);
  c = mix(c, top, clamp(sdStepDelta, -0.18, 0.18));

  vec3 sdSun = normalize(sunDir);
  vec2 sdHv = d.xz;
  vec2 sdHs = sdSun.xz;
  float sdHvL = length(sdHv);
  float sdHsL = length(sdHs);
  float sdAz = (sdHvL > 1e-4 && sdHsL > 1e-4) ? dot(sdHv / sdHvL, sdHs / sdHsL) : 0.0;
  float sdLowBand = (1.0 - smoothstep(-0.02, 0.34, sdH)) * smoothstep(-0.18, 0.02, sdH);
  float sdSunWrap = pow(max(sdAz, 0.0), 2.2) * sdLowBand * uSkyGlowK;
  float sdAntiWrap = pow(max(-sdAz, 0.0), 1.6) * (1.0 - smoothstep(0.0, 0.26, sdH)) * smoothstep(-0.12, 0.03, sdH) * uSkyGlowK;
  c = mix(c, mix(bot, uSkySunRaw, 0.52) * 1.08, sdSunWrap * 0.58);
  c = mix(c, uSkyTwilight, sdAntiWrap * 0.42);

  // High-altitude procedural cirrus filaments projected across the sky dome (zero extra meshes/VRAM)
  if (d.y > 0.03) {
    vec2 sdSkyUv = d.xz / (d.y + 0.14);
    vec2 sdFlowA = sdSkyUv * vec2(1.45, 0.34) + vec2(0.18, 0.42);
    vec2 sdFlowB = mat2(0.92, -0.39, 0.39, 0.92) * sdSkyUv * vec2(2.6, 0.62) + vec2(-1.3, 0.85);
    float sdWispA = sdNoise(sdFlowA);
    float sdWispB = sdNoise(sdFlowB);
    float sdWispC = sdNoise(sdFlowA * 2.4 + vec2(sdWispB * 1.4, -0.6));
    float sdCirrus = smoothstep(0.56, 0.88, sdWispA * 0.52 + sdWispB * 0.28 + sdWispC * 0.20);
    float sdFade = smoothstep(0.03, 0.20, d.y) * (1.0 - smoothstep(0.68, 0.97, d.y));
    float sdSunTint = pow(max(s, 0.0), 3.0) * (0.45 + 0.55 * uSkyGlowK);
    vec3 sdWispCol = mix(vec3(0.96, 0.97, 1.0), mix(vec3(1.0, 0.95, 0.86), uSkySunRaw * 1.15, 0.55), sdSunTint);
    c = mix(c, sdWispCol, sdCirrus * sdFade * (0.28 + 0.22 * uSkyGlowK) * uSkyDayK);
  }

  float sdRing = smoothstep(0.9935, 0.9980, s) * 0.44 * uSkyDayK;
  float sdAura = pow(max(s, 0.0), 10.0) * (0.10 + 0.22 * uSkyGlowK) * uSkyDayK;
  vec3 sdUpAx = abs(sdSun.y) < 0.95 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 sdRight = normalize(cross(sdUpAx, sdSun));
  vec3 sdUp = cross(sdSun, sdRight);
  float sdAng = atan(dot(d, sdUp), dot(d, sdRight));
  float sdFanWave = 0.5 + 0.5 * sin(sdAng * 5.0 + 0.7) * cos(sdAng * 3.0 - 0.4);
  float sdFanMask = pow(s, 3.2) * (1.0 - smoothstep(0.996, 0.9995, s)) * smoothstep(-0.05, 0.28, d.y + 0.08) * (1.0 - smoothstep(0.25, 0.65, d.y));
  c += sunCol * (sdRing + sdAura) + mix(sunCol, uSkySunRaw, 0.6) * (sdFanWave * sdFanMask * uSkyGlowK * 0.22);
}
`

/** Patch a makeSky ShaderMaterial in place (composes cleanly with patchDomeNight and bindLongViewDome) */
export function patchPaintedSky(mat: THREE.ShaderMaterial): void {
  if (!mat.fragmentShader.includes(END_FROM)) return
  mat.uniforms.uSkySunRaw = PAINTED_SKY_UNIFORMS.sunRaw
  mat.uniforms.uSkyTwilight = PAINTED_SKY_UNIFORMS.twilightCol
  mat.uniforms.uSkyGlowK = PAINTED_SKY_UNIFORMS.glowK
  mat.uniforms.uSkyDayK = PAINTED_SKY_UNIFORMS.dayK
  mat.fragmentShader = SKY_DRAMA_PARS + mat.fragmentShader.replace(END_FROM, SKY_DRAMA_BLOCK + END_FROM)
}

/** Publish the current biome-modified light and night share into PAINTED_SKY_UNIFORMS */
export function publishPaintedSky(L: Light, nightShare = 0): void {
  const day = Math.max(0, Math.min(1, 1 - nightShare))
  PAINTED_SKY_UNIFORMS.sunRaw.value.copy(L.sun)
  PAINTED_SKY_UNIFORMS.twilightCol.value.copy(L.top).lerp(L.grade.shadow, 0.55).lerp(L.mid, 0.2)
  PAINTED_SKY_UNIFORMS.glowK.value = lowSunShare(L.el) * day
  PAINTED_SKY_UNIFORMS.dayK.value = day
}

// ---------- Biome high-sky cloud species (cirrus wisps, lenticular lenses, Atlantic cloud streets) ----------

const HIGH_CLOUD_RING_N = 26
const HIGH_EASE_S = 2.5

export interface HighCloudsHandle {
  mesh: THREE.Mesh
  readonly species: HighCloudSpecies
  readonly tris: number
  setBiome(biome: BiomeId, sky: string | null): void
  update(dt: number, camera: THREE.Camera, sunDir: THREE.Vector3, sunElDeg: number, nightShare: number, windDir: THREE.Vector2, windK: number, timeScale: number): void
  dispose(): void
}

function pushStroke(
  pos: number[],
  shade: number[],
  kindAttr: number[],
  idx: number[],
  cx: number,
  cy: number,
  cz: number,
  yaw: number,
  len: number,
  wid: number,
  arch: number,
  curve: number,
  kindId: number,
): void {
  const segs = 5
  const ca = Math.cos(yaw)
  const sa = Math.sin(yaw)
  const base = pos.length / 3
  for (let i = 0; i <= segs; i++) {
    const u = i / segs
    const s = (u - 0.5) * 2
    const taper = Math.sin(u * Math.PI)
    const w = wid * (0.18 + 0.82 * taper)
    const lift = arch * taper * taper
    const bend = curve * s * s * wid * 1.4
    const lx = s * len * 0.5
    const rx = -sa
    const rz = ca
    const px = cx + ca * lx + rx * bend
    const pz = cz + sa * lx + rz * bend
    const py = cy + lift
    pos.push(px - rx * w, py - arch * 0.18 * taper, pz - rz * w)
    pos.push(px, py + arch * 0.35 * taper, pz)
    pos.push(px + rx * w, py - arch * 0.18 * taper, pz + rz * w)
    const tip = 0.35 + 0.65 * taper
    shade.push(0.32 * tip, 1.0 * tip, 0.38 * tip)
    kindAttr.push(kindId, kindId, kindId)
  }
  for (let i = 0; i < segs; i++) {
    const a = base + i * 3
    const b = a + 3
    idx.push(a, b, a + 1, a + 1, b, b + 1)
    idx.push(a + 1, b + 1, a + 2, a + 2, b + 1, b + 2)
  }
}

const HIGH_VERT = `
attribute float aStrokeShade;
attribute float aSpecies;
uniform float uSpecies;
uniform float uOpacity;
varying float vShade;
varying float vKeep;
varying vec3 vWorldDir;

void main() {
  float matchK = 1.0 - clamp(abs(aSpecies - uSpecies), 0.0, 1.0);
  vKeep = matchK * uOpacity;
  vShade = aStrokeShade;
  vec3 p = position * (vKeep > 0.01 ? 1.0 : 0.0);
  vWorldDir = normalize(p + vec3(0.0, 1e-6, 0.0));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`

const HIGH_FRAG = `
uniform vec3 gdCloudTop;
uniform vec3 gdCloudBelly;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uFogCol;
uniform float uAfterglow;
varying float vShade;
varying float vKeep;
varying vec3 vWorldDir;

void main() {
  if (vKeep <= 0.015) discard;
  vec3 d = normalize(vWorldDir);
  float s = max(dot(d, normalize(uSunDir)), 0.0);
  vec3 litTop = mix(gdCloudTop, uSunCol * 1.15, 0.35 + 0.45 * uAfterglow);
  vec3 belly = mix(gdCloudBelly, uFogCol, 0.35);
  vec3 col = mix(belly, litTop, smoothstep(0.2, 0.88, vShade));
  col += uSunCol * pow(s, 6.0) * (0.18 + 0.32 * uAfterglow) * vShade;
  float hFade = smoothstep(0.05, 0.22, d.y);
  float alpha = clamp(vKeep * hFade * (0.28 + 0.54 * smoothstep(0.08, 0.75, vShade)), 0.0, 0.86);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}
`

export function createHighClouds(seed: number, initialBiome: BiomeId, initialSky: string | null): HighCloudsHandle {
  const rand = seeded(Math.max(1, Math.round(Math.abs(seed)) + 7717))
  const pos: number[] = []
  const shade: number[] = []
  const kindAttr: number[] = []
  const idx: number[] = []

  for (let i = 0; i < HIGH_CLOUD_RING_N; i++) {
    const az = (i / HIGH_CLOUD_RING_N) * Math.PI * 2 + (rand() - 0.5) * 0.35
    const dist = 6500 + rand() * 11000
    const alt = 2200 + rand() * 1600
    const len = 1800 + rand() * 2600
    const wid = 130 + rand() * 190
    pushStroke(pos, shade, kindAttr, idx, Math.sin(az) * dist, alt, Math.cos(az) * dist, az + 0.55 + (rand() - 0.5) * 0.5, len, wid, 55 + rand() * 45, (rand() - 0.5) * 1.3, 0)
  }
  for (let i = 0; i < 14; i++) {
    const az = (i / 14) * Math.PI * 2 + (rand() - 0.5) * 0.4
    const dist = 8000 + rand() * 12000
    const alt = 2600 + rand() * 1500
    const len = 2200 + rand() * 2000
    const wid = 340 + rand() * 260
    pushStroke(pos, shade, kindAttr, idx, Math.sin(az) * dist, alt, Math.cos(az) * dist, az + Math.PI * 0.5 + (rand() - 0.5) * 0.25, len, wid, 150 + rand() * 90, (rand() - 0.5) * 0.2, 1)
  }
  for (let i = 0; i < 18; i++) {
    const row = (i % 6) - 2.5
    const slot = Math.floor(i / 6) - 1
    const cx = row * 2600 + (rand() - 0.5) * 900
    const cz = slot * 5200 + (rand() - 0.5) * 1600
    const alt = 1850 + rand() * 750
    pushStroke(pos, shade, kindAttr, idx, cx, alt, cz, (rand() - 0.5) * 0.18, 3200 + rand() * 1800, 260 + rand() * 160, 95 + rand() * 55, (rand() - 0.5) * 0.3, 2)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('aStrokeShade', new THREE.Float32BufferAttribute(shade, 1))
  geo.setAttribute('aSpecies', new THREE.Float32BufferAttribute(kindAttr, 1))
  geo.setIndex(new THREE.Uint16BufferAttribute(idx, 1))

  const speciesIndex = (s: HighCloudSpecies): number => (s === 'lenticular' ? 1 : s === 'streets' ? 2 : 0)
  let currentSpecies = highCloudSpecies(initialBiome, initialSky)
  let speciesNow = speciesIndex(currentSpecies)
  let speciesGoal = speciesNow
  let opacityNow = currentSpecies === 'none' ? 0 : highCloudTarget(initialSky)
  let opacityGoal = opacityNow
  let driftRad = 0

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: {
      gdCloudTop: GRADE_UNIFORMS.gdCloudTop,
      gdCloudBelly: GRADE_UNIFORMS.gdCloudBelly,
      uSpecies: { value: speciesNow },
      uOpacity: { value: opacityNow },
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunCol: { value: new THREE.Color('#fff1d0') },
      uFogCol: { value: new THREE.Color('#cfe2ec') },
      uAfterglow: { value: 0 },
    },
    vertexShader: HIGH_VERT,
    fragmentShader: HIGH_FRAG,
  })

  const mesh = new THREE.Mesh(geo, mat)
  mesh.renderOrder = -0.5
  mesh.frustumCulled = false
  mesh.userData.lookSkip = true
  mesh.userData.hide = 'clouds'
  mesh.userData.noShadow = true
  mesh.visible = opacityNow > 0.015
  const tris = idx.length / 3

  return {
    mesh,
    get species() {
      return currentSpecies
    },
    tris,
    setBiome(biome, sky) {
      const next = highCloudSpecies(biome, sky)
      currentSpecies = next
      if (next === 'none') {
        opacityGoal = 0
      } else {
        speciesGoal = speciesIndex(next)
        opacityGoal = highCloudTarget(sky)
      }
    },
    update(dt, camera, sunDir, sunElDeg, nightShare, windDir, windK, timeScale) {
      const step = Math.min(1, Math.max(0, dt) / HIGH_EASE_S)
      const nightFade = Math.max(0.18, 1 - 0.82 * nightShare)
      opacityNow += (opacityGoal * nightFade - opacityNow) * step
      speciesNow += (speciesGoal - speciesNow) * step
      mat.uniforms.uOpacity.value = opacityNow
      mat.uniforms.uSpecies.value = speciesNow
      mat.uniforms.uSunDir.value.copy(sunDir)
      mat.uniforms.uAfterglow.value = lowSunShare(sunElDeg) * Math.max(0, 1 - nightShare)
      mesh.visible = opacityNow > 0.015
      if (!mesh.visible) return
      driftRad += dt * timeScale * 0.0035 * Math.max(0.25, windK)
      const windYaw = Math.atan2(windDir.x, windDir.y)
      mesh.position.copy(camera.position)
      mesh.rotation.y = currentSpecies === 'streets' ? windYaw : driftRad
    },
    dispose() {
      geo.dispose()
      mat.dispose()
    },
  }
}
