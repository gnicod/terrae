// Cloud shadows: the faceted cumulus (sky-clouds.ts) cast soft shadows that drift over the
// ground, the road, the houses and the trees. The nearest blobs are projected along the sun onto
// the rider's ground height each frame (CPU, a few dozen blobs) into one uniform array; the
// lit materials darken their direct sunlight inside those ellipses. Integrated graphics use
// four packed ellipses and one shared 16 KiB noise grid. Neither path needs an extra render pass.

import * as THREE from 'three'
import { engineDebug } from '../engine/debug'

export const CLOUD_SHADOW_N = 16

/** Shared by every shadowed material: the projected blobs (x, z, radius along, radius across) and their turn, the strength */
export const CLOUD_SHADOW = {
  csPaint: { value: null as THREE.Texture | null },
  csCount: { value: CLOUD_SHADOW_N },
  csAmber: { value: 0 },
  csBlobs: { value: Array.from({ length: CLOUD_SHADOW_N }, () => new THREE.Vector4(0, 0, 0, 0)) },
  csTurn: { value: Array.from({ length: CLOUD_SHADOW_N }, () => new THREE.Vector2(1, 0)) },
  csK: { value: 0 },
  // The clouds overhead (out of the frame in a chase view): a drifting field of soft shade, its
  // cover following the biome's (biome-sky.ts cloudCover)
  csDrift: { value: new THREE.Vector2(0, 0) },
  csCover: { value: 0.6 },
}

// Preserve the full weather shader for the desktop and weather-off paths.
const FULL_BLOBS = `uniform vec4 csBlobs[${CLOUD_SHADOW_N}];
uniform vec2 csTurn[${CLOUD_SHADOW_N}];
`
const FULL_NOISE = `float csH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float csN(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(csH(i), csH(i + vec2(1.0, 0.0)), u.x), mix(csH(i + vec2(0.0, 1.0)), csH(i + vec2(1.0, 1.0)), u.x), u.y); }
`
const FULL_SHADE = `  float csS = 0.0;
  for (int i = 0; i < ${CLOUD_SHADOW_N}; i++) {
    vec4 b = csBlobs[i];
    if (b.z <= 0.0) continue;
    vec2 d = vCsW - b.xy;
    vec2 t = csTurn[i];
    vec2 q = vec2(dot(d, t), dot(d, vec2(-t.y, t.x))) / b.zw;
    // A soft-edged ellipse: the shade fades over its outer third
    csS = max(csS, 1.0 - smoothstep(0.62, 1.0, length(q)));
  }
`

// Four lanes, one per ellipse. Rotate and scale with the coefficients the
// CPU prepared once per frame. The closest normalized radius always casts
// the strongest shade, so only that radius needs a square root and falloff.
const PACKED_BLOBS = `uniform vec4 csX, csZ, csXX, csXZ, csZX, csZZ, csEmpty;
`
const PACKED_SHADE = `  vec4 csDx = vec4(vCsW.x) - csX;
  vec4 csDz = vec4(vCsW.y) - csZ;
  vec4 csU = csDx * csXX + csDz * csXZ;
  vec4 csV = csDx * csZX + csDz * csZZ;
  vec4 csR2 = csU * csU + csV * csV + csEmpty;
  vec2 csNear = min(csR2.xy, csR2.zw);
  float csS = 1.0 - smoothstep(0.62, 1.0, sqrt(min(csNear.x, csNear.y)));
`

// Two hardware-filtered reads replace eight trigonometric hashes. Keep the
// cubic interpolation of the weather field, including across the repeat seam.
const NOISE_SIZE = 128
const PACKED_NOISE = `uniform sampler2D csNoise;
float csN(vec2 p) {
  vec2 f = fract(p);
  return texture2D(csNoise, (floor(p) + f * f * (3.0 - 2.0 * f) + 0.5) / ${NOISE_SIZE}.0).r;
}
`

function noiseGrid() {
  const data = new Uint8Array(NOISE_SIZE ** 2)
  const half = NOISE_SIZE / 2
  for (let z = -half; z < half; z++) {
    for (let x = -half; x < half; x++) {
      const h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453
      data[((z + NOISE_SIZE) % NOISE_SIZE) * NOISE_SIZE + (x + NOISE_SIZE) % NOISE_SIZE] = Math.round((h - Math.floor(h)) * 255)
    }
  }
  const tex = new THREE.DataTexture(data, NOISE_SIZE, NOISE_SIZE, THREE.RedFormat)
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping
  tex.minFilter = tex.magFilter = THREE.LinearFilter
  tex.needsUpdate = true
  return tex
}

const PACKED = {
  csX: { value: new THREE.Vector4() }, csZ: { value: new THREE.Vector4() },
  csXX: { value: new THREE.Vector4() }, csXZ: { value: new THREE.Vector4() },
  csZX: { value: new THREE.Vector4() }, csZZ: { value: new THREE.Vector4() },
  csEmpty: { value: new THREE.Vector4(1, 1, 1, 1) },
  csNoise: { value: null as THREE.DataTexture | null },
}

/** Darken the direct light under the projected clouds (any lit material with fog) */
export function withCloudShadow<M extends THREE.Material>(m: M): M {
  const legacy = engineDebug().weather2Off
  const packed = !legacy && CLOUD_SHADOW.csCount.value === 4
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, CLOUD_SHADOW)
    if (packed) {
      PACKED.csNoise.value ??= noiseGrid()
      Object.assign(sh.uniforms, PACKED)
    }
    sh.vertexShader = 'varying vec2 vCsW;\n' + sh.vertexShader.replace(
      '#include <fog_vertex>',
      `#include <fog_vertex>
{
  vec4 csWP = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  csWP = instanceMatrix * csWP;
#endif
  vCsW = (modelMatrix * csWP).xz;
}`,
    )
    sh.fragmentShader = `varying vec2 vCsW;
${packed ? PACKED_BLOBS : FULL_BLOBS}uniform float csK;
uniform vec2 csDrift;
uniform float csCover;
${packed ? PACKED_NOISE : FULL_NOISE}` + sh.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
if (csK > 0.0) {
${packed ? PACKED_SHADE : FULL_SHADE}  vec2 cp = (vCsW + csDrift) / 340.0;
  float cn = csN(cp) * 0.65 + csN(cp * 2.3 + 5.2) * 0.35;
  float edge = 1.0 - csCover * 0.62;
  csS = max(csS, smoothstep(edge, edge + 0.1, cn));
  reflectedLight.directDiffuse *= 1.0 - csK * csS;
  // The sky still lights the shade, a little less (it reads as a cloud, not as dusk)
  reflectedLight.indirectDiffuse *= 1.0 - 0.25 * csK * csS;
  reflectedLight.directSpecular *= 1.0 - csK * csS;
}`,
    )
    if (legacy) return
    sh.fragmentShader = 'uniform float csAmber;\n' + sh.fragmentShader
      .replace('edge + 0.1, cn', 'edge + .16, cn')
    // Extend the baseline after compiling it so the weather-off review
    // path retains the original shader source.
    if (!packed) sh.fragmentShader = 'uniform int csCount;\n' + sh.fragmentShader
      .replace('vec4 b = csBlobs[i];', 'if (i >= csCount) break;\n    vec4 b = csBlobs[i];')
    sh.fragmentShader = sh.fragmentShader
      .replace('1.0 - 0.25 * csK * csS', 'vec3(1.) - vec3(.39,.21,.05) * csK * csS')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        reflectedLight.indirectDiffuse *= vec3(.86,.95,1.12);
        reflectedLight.directDiffuse *= mix(vec3(1.035,1.005,.98),vec3(1.23,1.045,.805),csAmber);`)
    // The open worlds supply a local three-scale pigment atlas in the
    // diffuse pass. Avoid shading the same terrain with two sets of marks.
    if (m.userData.paintLand && !m.userData.regionalGround) {
      sh.vertexShader = 'varying float vCsHeight;\n' + sh.vertexShader.replace(
        'vCsW = (modelMatrix * csWP).xz;',
        'vec3 csWorld = (modelMatrix * csWP).xyz; vCsW = csWorld.xz; vCsHeight = csWorld.y;',
      )
      sh.fragmentShader = 'varying float vCsHeight; uniform sampler2D csPaint;\n' + sh.fragmentShader.replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Large washes of colour crossed with short strokes, projected in metres.
        vec2 paper = vCsW + vec2(.37, .81) * vCsHeight;
        float wash = texture2D(csPaint, paper * .00068).r;
        // Fade the small strokes between 50 and 255 metres. At a
        // distance the repeated brush texture otherwise forms rows.
        vec2 delta = vCsW - cameraPosition.xz;
        float nearK = 1. - smoothstep(2500., 65000., dot(delta, delta));
        vec2 grainUV = mat2(.0043,-.0048,.0021,.0085) * vCsW + vec2(-.0038,.0031) * vCsHeight;
        float bristle = texture2D(csPaint, grainUV + wash * vec2(.53,-.42)).r;
        float ochre = smoothstep(.40,.64, mix(wash, bristle, .22 + .48 * nearK));
        vec3 pigment = mix(vec3(.69,.86,1.08), vec3(1.09,1.02,.92), ochre);
        float mark = smoothstep(.35,.68,bristle) - .5;
        // Only green ground receives the cooler meadow colours.
        vec3 baseInk = diffuseColor.rgb;
        // Compare against red as well as blue. A red discount made
        // pale, warm Garraf limestone qualify for the full pasture wash.
        float turf = smoothstep(.012,.087,baseInk.g - max(baseInk.r, baseInk.b));
        float chalk = smoothstep(.21,.56,baseInk.r) * smoothstep(.005,.09,baseInk.r-baseInk.b);
        pigment = mix(pigment, vec3(1.09,1.015,.935), chalk * .78);
        vec3 pasture = mix(vec3(.55,.71,1.06), vec3(.91,.89,.92), ochre);
        pigment *= mix(vec3(1.), pasture, turf);
        float chips = texture2D(csPaint, mat2(.157,-.24,.118,.36) * paper + grainUV * .12).r;
        vec3 stroke = pigment * (.98 + mark * (.06 + .19 * nearK) + (chips - .5) * .68 * nearK);
        // Reuse the two brush scales for broken shafts in deep foliage.
        float canopy = turf * (1. - smoothstep(.105,.29,baseInk.g)) * nearK;
        float opening = smoothstep(.49,.71,.67 * bristle + .33 * chips);
        reflectedLight.directDiffuse *= stroke * mix(vec3(1.), mix(vec3(.71,.81,.94),vec3(1.34,1.22,1.02),opening),canopy);
        // Bounce some of the stone's warmth into its shadow without
        // lifting the sky, snow, white road paint or dark wet asphalt.
        reflectedLight.indirectDiffuse *= stroke * mix(vec3(1.), vec3(1.39,1.11,.79), chalk);
        `,
      )
    }
  }
  m.customProgramCacheKey = () => prevKey + (legacy ? '|cs' : m.userData.paintLand ? '|cs-land' : '|cs-ride') + (packed ? '|packed4' : '')
  return m
}

const TMP = new THREE.Vector3()
const distance = new Float64Array(CLOUD_SHADOW_N)
const nearest = new Uint32Array(CLOUD_SHADOW_N)
const projectedX = new Float64Array(CLOUD_SHADOW_N)
const projectedZ = new Float64Array(CLOUD_SHADOW_N)

/**
 * Project the clouds' blobs (world x, y, z, radius and turn: sky-clouds active list) along the sun
 * onto the ground at `groundY`, keep the CLOUD_SHADOW_N nearest to (cx, cz), and set the strength
 * (a high sun casts crisp shade, a low one long faint shade, none at night or under overcast)
 */
export function updateCloudShadows(
  blobs: ArrayLike<number>, count: number, sunDir: THREE.Vector3, groundY: number, cx: number, cz: number, strength: number, ox = 0, oz = 0,
): void {
  const s = TMP.copy(sunDir).normalize()
  CLOUD_SHADOW.csAmber.value = THREE.MathUtils.smoothstep(s.y, .015, .14) *
    (1 - THREE.MathUtils.smoothstep(s.y, .16, .66)) * Math.min(1, strength * 3)
  const u = CLOUD_SHADOW.csBlobs.value
  const turn = CLOUD_SHADOW.csTurn.value
  // Stable top-k selection without allocating a pair and sorting every blob.
  const packed = CLOUD_SHADOW.csCount.value === 4 && !engineDebug().weather2Off
  const limit = packed ? 4 : CLOUD_SHADOW_N
  distance.fill(Infinity, 0, limit)
  for (let i = 0; i < count; i++) {
    const x = blobs[i * 6]
    const y = blobs[i * 6 + 1]
    const z = blobs[i * 6 + 2]
    const t = s.y > 0.05 ? (y - groundY) / s.y : 0
    const px = x + ox - s.x * t
    const pz = z + oz - s.z * t
    const d = (px - cx) ** 2 + (pz - cz) ** 2
    if (d >= distance[limit - 1]) continue
    let j = limit - 1
    while (j > 0 && distance[j - 1] > d) {
      distance[j] = distance[j - 1]
      nearest[j] = nearest[j - 1]
      projectedX[j] = projectedX[j - 1]
      projectedZ[j] = projectedZ[j - 1]
      j--
    }
    distance[j] = d
    nearest[j] = i
    projectedX[j] = px
    projectedZ[j] = pz
  }
  const stretch = Math.min(2, Math.sqrt(1 / Math.max(0.35, s.y)))
  for (let k = 0; k < limit; k++) {
    const i = nearest[k]
    const r = k < count ? blobs[i * 6 + 3] : 0
    const ry = r > 0 ? blobs[i * 6 + 4] : 0
    const cos = Math.cos(ry)
    const sin = -Math.sin(ry)
    const along = r * 1.5 * 0.6 * stretch
    const across = r * 0.6
    const x = r > 0 ? projectedX[k] : 0
    const z = r > 0 ? projectedZ[k] : 0
    if (packed) {
      PACKED.csX.value.setComponent(k, x)
      PACKED.csZ.value.setComponent(k, z)
      PACKED.csXX.value.setComponent(k, r > 0 ? cos / along : 0)
      PACKED.csXZ.value.setComponent(k, r > 0 ? sin / along : 0)
      PACKED.csZX.value.setComponent(k, r > 0 ? -sin / across : 0)
      PACKED.csZZ.value.setComponent(k, r > 0 ? cos / across : 0)
      PACKED.csEmpty.value.setComponent(k, r > 0 ? 0 : 1)
    } else {
      u[k].set(x, z, along, across)
      turn[k].set(cos, sin)
    }
  }
  CLOUD_SHADOW.csK.value = strength * THREE.MathUtils.smoothstep(s.y, 0.05, 0.3)
}
