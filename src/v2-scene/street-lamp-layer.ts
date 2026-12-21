// World v2 S5 item 5: the street lamps of the night, TWO instanced draws for the whole world (the cells only hand in sites, see
// lib/world-v2/street-lamps.ts): the posts (a thin pole, an arm, a head that glows through the emissive term) and the pools (a soft
// additive disc of light on the street under each head, plus a small bulb glow). Both are invisible by day (nothing drawn, so the
// day frame is today's frame) and fade in with the one night amount (NIGHT_UNIFORMS.night). The pools are off on the mid-range tier.
// Colours: sodium or white LED by street. Never magenta.
import * as THREE from 'three'
import { LAMP_H, LAMP_STRIDE } from '../v2/street-lamps'
import { NIGHT_UNIFORMS } from './painted-night'

/** Instances the world draws at most (nearest cells first; the sync keeps the nearest) */
export const LAMP_MAX = 480
/** The pool's side in metres and how far toward the road its centre sits */
export const POOL_SIDE_M = 9
const POOL_LEAN_M = 2.4
/** The pool lies this far over the foot's ground: the road, kerb and verge meshes around it stand up to ~0.2 m over the terrain at the foot */
const POOL_LIFT_M = 0.3
/** The pool's depth bias along the view ray, metres: a fixed part and a share of the distance (at a grazing angle 1 cm of height is metres of depth) */
const POOL_BIAS_M = 0.4
const POOL_BIAS_K = 0.03
/** Beyond this many metres from the camera the pools and bulbs are gone (their fade ends here) */
export const LAMP_FAR_M = 190

const TONES = { sodium: [1.0, 0.62, 0.26], led: [0.74, 0.86, 1.0] } as const

/** A box into the arrays: centre, half sizes, colour, glow share */
function box(P: number[], C: number[], G: number[], cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, col: THREE.Color, glow: number, glowDownOnly = false): void {
  const v = (sx: number, sy: number, sz: number): number[] => [cx + sx * hx, cy + sy * hy, cz + sz * hz]
  const faces: Array<[number[], number[], number[], number[], boolean]> = [
    [v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1), false],
    [v(1, -1, -1), v(-1, -1, -1), v(-1, 1, -1), v(1, 1, -1), false],
    [v(1, -1, 1), v(1, -1, -1), v(1, 1, -1), v(1, 1, 1), false],
    [v(-1, -1, -1), v(-1, -1, 1), v(-1, 1, 1), v(-1, 1, -1), false],
    [v(-1, 1, 1), v(1, 1, 1), v(1, 1, -1), v(-1, 1, -1), false],
    [v(-1, -1, -1), v(1, -1, -1), v(1, -1, 1), v(-1, -1, 1), true],
  ]
  for (const [a, b, c, d, down] of faces) {
    P.push(...a, ...b, ...c, ...a, ...c, ...d)
    const g = glowDownOnly ? (down ? glow : 0) : glow
    for (let k = 0; k < 6; k++) {
      C.push(col.r, col.g, col.b)
      G.push(g)
    }
  }
}

/** A tapered n-sided prism between two 3D points into the arrays, with colour and glow share */
function segPrism(
  P: number[], C: number[], G: number[],
  ax: number, ay: number, az: number, bx: number, by: number, bz: number,
  r0: number, r1: number, sides: number, col: THREE.Color, glow = 0, capBottom = false, capTop = false,
): void {
  const dx = bx - ax, dy = by - ay, dz = bz - az
  const len = Math.hypot(dx, dy, dz) || 1e-4
  const uy = new THREE.Vector3(dx / len, dy / len, dz / len)
  const ref = Math.abs(uy.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1)
  const ux = new THREE.Vector3().crossVectors(uy, ref).normalize()
  const uz = new THREE.Vector3().crossVectors(ux, uy).normalize()
  const ring = (cx: number, cy: number, cz: number, r: number, k: number): number[] => {
    const a = (k / sides) * Math.PI * 2
    const ca = Math.cos(a) * r, sa = Math.sin(a) * r
    return [cx + ux.x * ca + uz.x * sa, cy + ux.y * ca + uz.y * sa, cz + ux.z * ca + uz.z * sa]
  }
  const pushTri = (p0: number[], p1: number[], p2: number[], gl: number) => {
    P.push(...p0, ...p1, ...p2)
    for (let k = 0; k < 3; k++) {
      C.push(col.r, col.g, col.b)
      G.push(gl)
    }
  }
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    const a0 = ring(ax, ay, az, r0, i), a1 = ring(ax, ay, az, r0, j)
    const b0 = ring(bx, by, bz, r1, i), b1 = ring(bx, by, bz, r1, j)
    pushTri(a0, a1, b1, glow)
    pushTri(a0, b1, b0, glow)
    if (capBottom) pushTri([ax, ay, az], a1, a0, glow)
    if (capTop) pushTri([bx, by, bz], b0, b1, glow)
  }
}

/** Sculpted European street lamp: octagonal cast-iron plinth, tapered hexagonal mast, curved swan-neck arm & glowing luminaire */
export function lampPostGeometry(): THREE.BufferGeometry {
  const P: number[] = []
  const C: number[] = []
  const G: number[] = []
  const baseCol = new THREE.Color('#2d3238')
  const pole = new THREE.Color('#3c4249')
  const head = new THREE.Color('#282c32')
  const glass = new THREE.Color('#fff4d8')
  // Cast-iron base plinth, decorative collar ring, and tapered hexagonal pole
  segPrism(P, C, G, 0, 0, 0, 0, 0.85, 0, 0.135, 0.095, 8, baseCol, 0)
  segPrism(P, C, G, 0, 0.85, 0, 0, 0.95, 0, 0.112, 0.082, 8, baseCol, 0, false, true)
  segPrism(P, C, G, 0, 0.95, 0, 0, LAMP_H - 0.72, 0, 0.072, 0.048, 6, pole, 0)
  // Graceful 3-segment curved swan-neck bracket arm reaching toward +z (the road)
  segPrism(P, C, G, 0, LAMP_H - 0.72, 0, 0, LAMP_H - 0.22, 0.28, 0.048, 0.04, 5, pole, 0)
  segPrism(P, C, G, 0, LAMP_H - 0.22, 0.28, 0, LAMP_H + 0.02, 0.72, 0.04, 0.035, 5, pole, 0)
  segPrism(P, C, G, 0, LAMP_H + 0.02, 0.72, 0, LAMP_H - 0.07, 1.08, 0.035, 0.032, 5, pole, 0)
  // Sculpted luminaire hood & glowing bevelled diffuser bowl centered at (0, LAMP_H - 0.17, 1.15)
  box(P, C, G, 0, LAMP_H - 0.08, 1.15, 0.16, 0.042, 0.31, head, 0)
  box(P, C, G, 0, LAMP_H - 0.03, 1.13, 0.1, 0.022, 0.2, head, 0)
  segPrism(P, C, G, 0, LAMP_H - 0.12, 1.15, 0, LAMP_H - 0.185, 1.15, 0.145, 0.105, 6, glass, 0.85, false, false)
  box(P, C, G, 0, LAMP_H - 0.185, 1.15, 0.095, 0.012, 0.21, glass, 1, true)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3))
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(G, 1))
  g.computeVertexNormals()
  return g
}

/** The pool quad (flat, lying over the street) and the bulb glow (two crossed upright quads at the head); aK 0 pool, 1 bulb */
export function lampPoolGeometry(): THREE.BufferGeometry {
  const P: number[] = []
  const U: number[] = []
  const K: number[] = []
  const quad = (pts: number[][], k: number) => {
    const uv = [[0, 0], [1, 0], [1, 1], [0, 1]]
    for (const i of [0, 1, 2, 0, 2, 3]) {
      P.push(...pts[i])
      U.push(...uv[i])
      K.push(k)
    }
  }
  const h = POOL_SIDE_M / 2
  // The instance origin is the lamp's FOOT (planStreetLamps puts y on the ground): the pool lies just over the street, the bulb at the head
  const y = POOL_LIFT_M
  quad([[-h, y, 1.15 + POOL_LEAN_M - h], [h, y, 1.15 + POOL_LEAN_M - h], [h, y, 1.15 + POOL_LEAN_M + h], [-h, y, 1.15 + POOL_LEAN_M + h]], 0)
  const b = 0.55
  const by = LAMP_H - 0.17
  quad([[-b, by - b, 1.15], [b, by - b, 1.15], [b, by + b, 1.15], [-b, by + b, 1.15]], 1)
  quad([[0, by - b, 1.15 - b], [0, by - b, 1.15 + b], [0, by + b, 1.15 + b], [0, by + b, 1.15 - b]], 1)
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3))
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2))
  g.setAttribute('aK', new THREE.Float32BufferAttribute(K, 1))
  return g
}

const toneGlsl = `vec3 lampTone(float t) { return mix(vec3(${TONES.sodium.join(', ')}), vec3(${TONES.led.join(', ')}), t); }`

function postMaterial(): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true })
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNight = NIGHT_UNIFORMS.night
    sh.vertexShader = 'attribute float aGlow;\nattribute float aTone;\nvarying float vGlow;\nvarying float vTone;\n' + sh.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\n  vGlow = aGlow;\n  vTone = aTone;')
    sh.fragmentShader = `uniform float uNight;\nvarying float vGlow;\nvarying float vTone;\n${toneGlsl}\n` + sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance += lampTone(vTone) * (vGlow * uNight * 2.2);')
  }
  m.customProgramCacheKey = () => 'lamp-post'
  return m
}

function poolMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uNight: NIGHT_UNIFORMS.night },
    vertexShader: `attribute float aK;
attribute float aTone;
varying vec2 vUv;
varying float vK;
varying float vTone;
varying float vFade;
void main() {
  vUv = uv; vK = aK; vTone = aTone;
  vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
  vec4 mv = viewMatrix * wp;
  // The pool (not the bulb) is pulled toward the eye along its own ray: the same pixel, a smaller depth, so the street under it never wins
  float dEye = length(mv.xyz);
  mv.xyz -= mv.xyz / max(dEye, 1e-3) * (1.0 - step(0.5, aK)) * (${POOL_BIAS_M.toFixed(2)} + ${POOL_BIAS_K.toFixed(3)} * dEye);
  vFade = 1.0 - smoothstep(${(LAMP_FAR_M * 0.55).toFixed(1)}, ${LAMP_FAR_M.toFixed(1)}, length(mv.xyz));
  gl_Position = projectionMatrix * mv;
}`,
    fragmentShader: `uniform float uNight;
varying vec2 vUv;
varying float vK;
varying float vTone;
varying float vFade;
${toneGlsl}
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  float disc = 1.0 - smoothstep(0.0, 1.0, r);
  // The pool: a soft falloff, brightest under the head; the bulb: a small hot core with a halo
  float pool = disc * disc * 0.34;
  float bulb = (exp(-r * r * 5.0) * 1.1 + disc * 0.18);
  float a = mix(pool, bulb, step(0.5, vK)) * uNight * vFade;
  gl_FragColor = vec4(lampTone(vTone) * a, 1.0);
}`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    // The flat pool quad winds downward and the two bulb quads face one way each: draw both sides
    side: THREE.DoubleSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
}

export interface LampLayer {
  posts: THREE.InstancedMesh
  pools: THREE.InstancedMesh | null
  /** The packed sites of all live cells, nearest first; the layer keeps the first LAMP_MAX */
  set(sites: Float32Array): number
  /** Per frame: both meshes are drawn only while the night amount is up */
  update(): void
  count(): number
  dispose(): void
}

export function createLampLayer(opts: { pools: boolean }): LampLayer {
  const tone = new THREE.InstancedBufferAttribute(new Float32Array(LAMP_MAX), 1)
  tone.setUsage(THREE.DynamicDrawUsage)
  const pg = lampPostGeometry()
  pg.setAttribute('aTone', tone)
  const posts = new THREE.InstancedMesh(pg, postMaterial(), LAMP_MAX)
  posts.count = 0
  posts.frustumCulled = false
  posts.visible = false
  posts.castShadow = false
  posts.userData.kind = 'street lamps'
  let pools: THREE.InstancedMesh | null = null
  let poolGeo: THREE.BufferGeometry | null = null
  if (opts.pools) {
    poolGeo = lampPoolGeometry()
    poolGeo.setAttribute('aTone', tone)
    pools = new THREE.InstancedMesh(poolGeo, poolMaterial(), LAMP_MAX)
    pools.count = 0
    pools.frustumCulled = false
    pools.visible = false
    pools.renderOrder = 3
    pools.userData.kind = 'street lamp pools'
  }
  const m = new THREE.Matrix4()
  const q = new THREE.Quaternion()
  const up = new THREE.Vector3(0, 1, 0)
  const pos = new THREE.Vector3()
  const one = new THREE.Vector3(1, 1, 1)
  let n = 0
  return {
    posts,
    pools,
    set(sites) {
      n = Math.min(LAMP_MAX, Math.floor(sites.length / LAMP_STRIDE))
      for (let i = 0; i < n; i++) {
        const o = i * LAMP_STRIDE
        q.setFromAxisAngle(up, sites[o + 3])
        m.compose(pos.set(sites[o], sites[o + 1], sites[o + 2]), q, one)
        posts.setMatrixAt(i, m)
        pools?.setMatrixAt(i, m)
        tone.setX(i, sites[o + 4])
      }
      posts.count = n
      if (pools) pools.count = n
      posts.instanceMatrix.needsUpdate = true
      if (pools) pools.instanceMatrix.needsUpdate = true
      tone.needsUpdate = true
      return n
    },
    update() {
      const on = NIGHT_UNIFORMS.night.value > 0.001 && n > 0
      posts.visible = on
      if (pools) pools.visible = on
    },
    count: () => n,
    dispose() {
      pg.dispose()
      poolGeo?.dispose()
      ;(posts.material as THREE.Material).dispose()
      if (pools) (pools.material as THREE.Material).dispose()
      posts.dispose()
      pools?.dispose()
    },
  }
}
