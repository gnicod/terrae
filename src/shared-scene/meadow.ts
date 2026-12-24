import * as THREE from 'three'
import type { Season } from '../shared/season'
import { makeToon, seeded, WIND_UNIFORMS } from './gouache'
import { createWayside, type WaysideModel } from './wayside'
import { withCloudShadow } from './cloud-shadow'

export interface MeadowSite {
  x: number
  y: number
  z: number
  petals: string
  travel?: number
  model?: WaysideModel
  yaw?: number
}

export type Meadow = ReturnType<typeof createMeadow>

// Runs of flowers grow along the foot of the bank with short gaps, away
// from the existing shrubs. Use the local kit's water and junction tests.
export function bankDrift(sites: MeadowSite[], s: number, side: number, ink: string,
  at: (d: number, along: number) => Omit<MeadowSite, 'petals'>,
  clear: (p: Omit<MeadowSite, 'petals'>, d: number) => boolean) {
  const rand = seeded(Math.imul(74371, 1 + Math.round(s)))
  const n = Math.floor(rand() * 4.7)
  const colour = Math.sin(s * .066) > .3 ? ink : '#ffe5a4'
  for (let j = 0; j < n; j++) {
    const p = at(-side * (5.45 + rand() * 1.24), j * 1.69 - 2.8 + rand() * .81)
    if (p.y < 2320 && clear(p, 5.35)) sites.push({ ...p, petals: j === 0 || rand() < .58 ? colour : '' })
  }
}

const CAP = 128
const RANGE = 76
const BLOCK = 48
const key = (x: number, z: number) => x * 1000000 + z

/** A fan of folded blades, nodding seed heads and little cups on leaning
 * stems. Dark feet and light tips keep the clumps legible against grass. */
function clump() {
  const rand = seeded(5703)
  const pos: number[] = [], rgb: number[] = [], parts: number[] = []
  type Point = [number, number, number]
  const tri = (a: Point, b: Point, c: Point, ink: string, part = 0) => {
    const col = new THREE.Color(ink)
    for (const p of [a, b, c]) {
      const k = part ? 1 : Math.min(1, .41 + Math.max(0, p[1]) * 2)
      pos.push(...p)
      rgb.push(col.r * k, col.g * k, col.b * k)
      parts.push(part)
    }
  }
  // Spread 128 sites along the road but stay under 8,000 triangles:
  // three flower heads, two seed heads and one butterfly per site.
  for (let i = 0; i < 5; i++) {
    const x = (rand() - .5) * 1.36, z = (rand() - .5) * 1.08
    for (let j = 0; j < 5; j++) {
      const a = i + j * 2.4
      const u = Math.cos(a), v = Math.sin(a)
      const h = .17 + rand() * .3
      const lean = .12 + rand() * .28
      tri([x - v * .068, -.19, z + u * .068], [x + v * .068, -.19, z - u * .068],
        [x + u * lean, h, z + v * lean], ['#84934e', '#718349', '#b9b366', '#94a459', '#d2c482'][j])
    }
    const u = x + rand() * .26 - .13, v = z + rand() * .28 - .14
    const h = .4 + rand() * .35
    tri([x - .018, -.18, z + .02], [x + .018, -.18, z - .02], [u, h, v], '#878745')
    if (i % 3 === 0) {
      tri([u - .028, h - .09, v], [u + .026, h - .06, v], [u + .06, h + .14, v + .04], '#ddc584')
      continue
    }
    const rim = (j: number): Point => [u + .087 * Math.cos(j * Math.PI / 3), h + .038 + (j % 2) * .043, v + .087 * Math.sin(j * Math.PI / 3)]
    for (let j = 0; j < 6; j++) tri([u, h - .014, v], rim(j + 1), rim(j), j % 2 ? '#f5e8d8' : '#ffffff', 1)
    tri([u - .04, h + .046, v - .02], [u, h + .062, v + .04], [u + .04, h + .046, v - .02], '#eeb534', 1)
  }
  // Local wing hinge at the origin. Dark leading edges frame a warm pair
  // of forewings and smaller, pale hindwings.
  for (const side of [-1, 1]) {
    const hinge: Point = [0, 0, 0]
    const tip: Point = [.113 * side, 0, -.063]
    const edge: Point = [.093 * side, 0, .016]
    tri(hinge, [.078 * side, 0, -.083], tip, '#503325', 2)
    tri(hinge, tip, edge, '#ffb638', 2)
    tri(hinge, edge, [.047 * side, 0, .065], '#fff0bd', 2)
    tri(hinge, [.047 * side, 0, .065], [0, 0, .036], '#714127', 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(rgb, 3))
  geo.setAttribute('aPart', new THREE.Float32BufferAttribute(parts, 1))
  geo.computeVertexNormals()
  return geo
}

const SWAY = `
vec3 base = instanceMatrix[3].xyz;
float phase = dot(base.xz, vec2(.37,.21));
float reach = 1.0 - smoothstep(52., 72., distance(cameraPosition, base));
if (aPart > 1.5) {
  float t = fieldTime * 1.52 + phase;
  float flap = .55 + .84 * sin(fieldTime * 38. + phase);
  transformed.y = abs(position.x) * sin(flap);
  transformed.x *= cos(flap);
  transformed += vec3(.55 * sin(t), 1.05 + .32 * sin(t*1.7), .4 * cos(t*2.));
  transformed *= aBloom.y * flight * (1. - smoothstep(19., 34., distance(cameraPosition, base)));
} else {
  float gust = sin(fieldTime * 1.43 + phase * .19);
  float h = max(transformed.y, 0.);
  transformed.xz += windDir * (.075 + .09 * gust + .08 * sin(phase + fieldTime * 2.4)) * windK * h * h;
  if (aPart > .5) transformed *= aBloom.x;
}
transformed *= reach;`

function paint() {
  const mat = withCloudShadow(makeToon()({ vertexColors: true, side: THREE.DoubleSide }))
  const fieldTime = { value: 0 }, flight = { value: 0 }, straw = { value: 0 }
  const prev = mat.onBeforeCompile
  const cache = mat.customProgramCacheKey()
  mat.onBeforeCompile = (sh, r) => {
    prev.call(mat, sh, r)
    Object.assign(sh.uniforms, WIND_UNIFORMS, { fieldTime, flight, straw })
    // Thin grass and petals transmit some sunlight through the back face.
    // Apply this before the cloud pass so a passing shadow still shades it.
    sh.fragmentShader = sh.fragmentShader.replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      #if NUM_DIR_LIGHTS > 0
        float through = 1.0 - smoothstep(.0, .7, dot(normal, directionalLights[0].direction));
        reflectedLight.indirectDiffuse += diffuseColor.rgb * directionalLights[0].color * vec3(.132,.117,.063) * through;
      #endif`)
    sh.vertexShader = `attribute float aPart;
attribute vec2 aBloom;
uniform float fieldTime, flight, straw, windK;
uniform vec2 windDir;
` + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n' + SWAY)
      .replace('#include <color_vertex>', `
        vColor.rgb = color.rgb;
        if (aPart < .5) vColor.rgb *= mix(vec3(1.), vec3(1.38, .79, .61), straw);
        else if (aPart < 1.5) vColor.rgb *= mix(instanceColor, vec3(.66,.38,.12), straw);
      `)
  }
  mat.customProgramCacheKey = () => cache + '-meadow'
  return { mat, fieldTime, flight, straw }
}

/** One bounded draw per ride. Streamed cells own only anchors, never
 * WebGL resources. Refill after 4 m of travel, outside the visible fade. */
export function createMeadow(parent: THREE.Object3D) {
  const wayside = createWayside(parent)
  const props: MeadowSite[] = []
  const blocks = new Map<number, Set<MeadowSite>>()
  const owners = new Map<unknown, MeadowSite[]>()
  const { mat, fieldTime, flight, straw } = paint()
  const geo = clump()
  const bloom = new THREE.InstancedBufferAttribute(new Float32Array(CAP * 2), 2)
  geo.setAttribute('aBloom', bloom)
  const mesh = new THREE.InstancedMesh(geo, mat, CAP)
  const m = new THREE.Matrix4(), tint = new THREE.Color()
  mesh.setColorAt(0, tint)
  mesh.count = 0
  mesh.visible = false
  mesh.name = 'meadow-verge'
  mesh.frustumCulled = false
  parent.add(mesh)
  let lastX = Infinity, lastZ = Infinity
  function set(owner: unknown, sites: MeadowSite[] = []) {
    const bucket = (p: MeadowSite) => key(Math.floor(p.x / BLOCK), Math.floor(p.z / BLOCK))
    for (const p of owners.get(owner) ?? []) {
      const k = bucket(p)
      const b = blocks.get(k)!
      b.delete(p)
      if (!b.size) blocks.delete(k)
    }
    owners.delete(owner)
    if (sites.length) owners.set(owner, sites)
    for (const p of sites) {
      const k = bucket(p)
      let b = blocks.get(k)
      if (!b) blocks.set(k, b = new Set())
      b.add(p)
    }
    lastX = Infinity
  }
  const near: MeadowSite[] = []
  function refill(x: number, z: number) {
    lastX = x
    lastZ = z
    props.length = 0
    near.length = 0
    const distance = (p: MeadowSite) => (p.x - x) ** 2 + (p.z - z) ** 2
    for (let i = Math.floor((x - 116) / BLOCK); i <= Math.floor((x + 116) / BLOCK); i++) {
      for (let j = Math.floor((z - 116) / BLOCK); j <= Math.floor((z + 116) / BLOCK); j++) {
        const b = blocks.get(key(i, j))
        if (b) for (const p of b) {
          if (p.model) {
            if (distance(p) < 116 ** 2) props.push(p)
          } else if (distance(p) <= RANGE ** 2) near.push(p)
        }
      }
    }
    wayside.refill(props.sort((a, b) => distance(a) - distance(b)))
    if (near.length > CAP) near.sort((a, b) => distance(a) - distance(b))
    mesh.count = Math.min(CAP, near.length)
    for (let i = 0; i < mesh.count; i++) {
      const p = near[i]
      const r = seeded(Math.imul(Math.floor(p.x * 17), 39217) ^ Math.floor(p.z * 31))
      const scale = .83 + .32 * r()
      m.makeRotationY(6.28 * r()).scale(size.set(scale, scale * (.81 + .52 * r()), scale))
      mesh.setMatrixAt(i, m.setPosition(p.x, p.y, p.z))
      mesh.setColorAt(i, tint.set(p.petals || '#fff1cb'))
      bloom.setXY(i, p.petals ? 1 : 0, p.petals && r() < .18 ? 1 : 0)
    }
    mesh.instanceMatrix.needsUpdate = true
    mesh.instanceColor!.needsUpdate = true
    bloom.needsUpdate = true
  }
  const size = new THREE.Vector3()
  return {
    mesh, set,
    update(x: number, z: number, dt: number, season: Season, fair: boolean, enabled: boolean) {
      if (enabled && (x - lastX) ** 2 + (z - lastZ) ** 2 >= 16) refill(x, z)
      if (enabled) fieldTime.value += dt
      wayside.show(season, fair, enabled, fieldTime.value)
      mesh.visible = enabled && season !== 'winter' && mesh.count > 0
      if (!mesh.visible) return
      straw.value = season === 'autumn' ? 1 : 0
      flight.value = dt > 0 && fair && !straw.value && WIND_UNIFORMS.windK.value < 2 ? 1 : 0
    },
    dispose() {
      wayside.dispose()
      props.length = 0
      mesh.removeFromParent()
      mesh.dispose()
      geo.dispose()
      mat.dispose()
      blocks.clear()
      owners.clear()
      near.length = 0
    },
  }
}
