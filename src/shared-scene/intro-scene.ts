// The world's opening (world-scene.ts, before the first ride frame): the route as a glowing
// course-magenta ribbon draped over its own heights, revealing itself from start to finish, a
// slow high orbit over the start while the chunks rise out of the ground, then one continuous
// swoop from the aerial view to the ride camera. Same renderer and scene as the ride.

import * as THREE from 'three'
import { tangentAt, trackAt, type Track } from '../shared/route-track'
import { FX } from './gouache'

/** Course magenta (index.css --color-course, dark) */
const COURSE = 0xff3d96
/**
 * Ribbon widths in screen terms: metres per metre of camera distance (about 4 px and 18 px on a
 * phone, whatever the height), never under a floor in metres close up
 */
const LINE_PX = 0.0048
const HALO_PX = 0.022
const LINE_MIN_M = 5
const HALO_MIN_M = 22
/** The ribbon rides this far over the road (above the verges' grass) */
const LIFT = 2.5
/** The ribbon's reveal, start to finish, seconds */
export const RIBBON_REVEAL_S = 7
/** A chunk rises out of the ground over this long, ms */
export const RISE_MS = 1400
/** The swoop from the aerial view to the ride camera, ms */
export const SWOOP_MS = 2800

export interface RouteRibbon {
  group: THREE.Group
  /** Show the route up to a share of its length, 0..1 */
  reveal(share: number): void
  /** 0..1, the whole ribbon (the swoop fades it out) */
  setOpacity(o: number): void
  dispose(): void
}

/** The road's centre line, each sample twice (one per side), with the direction across it */
function strip(track: Track, step: number): { geo: THREE.BufferGeometry; quads: number } {
  const n = Math.max(2, Math.ceil(track.total / step) + 1)
  const pos = new Float32Array(n * 2 * 3)
  const across = new Float32Array(n * 2 * 3)
  const side = new Float32Array(n * 2)
  for (let i = 0; i < n; i++) {
    const s = Math.min(track.total, i * step)
    const p = trackAt(track, s)
    const [tx, tz] = tangentAt(track, s, 30)
    pos.set([p.x, p.y + LIFT, p.z, p.x, p.y + LIFT, p.z], i * 6)
    across.set([-tz, 0, tx, -tz, 0, tx], i * 6)
    side[i * 2] = 1
    side[i * 2 + 1] = -1
  }
  const idx: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2
    idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('across', new THREE.BufferAttribute(across, 3))
  geo.setAttribute('side', new THREE.BufferAttribute(side, 1))
  geo.setIndex(idx)
  return { geo, quads: n - 1 }
}

/** A ribbon whose width follows the camera distance (a steady line on screen from 300 m to 15 km up), fogged like the scene */
function ribbonMaterial(pxW: number, minW: number, opacity: number, additive: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    // The scene's fog chunks are patched (gouache.ts patchFogChunks): its height haze uniform, shared
    uniforms: { ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { color: { value: new THREE.Color(COURSE) }, opacity: { value: opacity }, pxW: { value: pxW }, minW: { value: minW } }]), hFog: FX.hFog },
    vertexShader: `
      attribute vec3 across;
      attribute float side;
      uniform float pxW;
      uniform float minW;
      #include <fog_pars_vertex>
      void main() {
        vec4 wc = modelMatrix * vec4(position, 1.0);
        float w = max(minW, distance(wc.xyz, cameraPosition) * pxW);
        wc.xyz += across * side * w * 0.5;
        vec4 mvPosition = viewMatrix * wc;
        gl_Position = projectionMatrix * mvPosition;
        vec3 transformed = wc.xyz;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float opacity;
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(color, opacity);
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    fog: true,
  })
}

/** The route as a draped ribbon: a bright line in a soft halo, both seen from above and below */
export function buildRouteRibbon(track: Track): RouteRibbon {
  const group = new THREE.Group()
  group.name = 'intro ribbon'
  const step = Math.max(12, track.total / 6000)
  const line = strip(track, step)
  const halo = strip(track, step)
  const lineMat = ribbonMaterial(LINE_PX, LINE_MIN_M, 1, false)
  const haloMat = ribbonMaterial(HALO_PX, HALO_MIN_M, 0.25, true)
  const lineMesh = new THREE.Mesh(line.geo, lineMat)
  const haloMesh = new THREE.Mesh(halo.geo, haloMat)
  // Over the terrain where they cross it (a few metres of lift; the ground never hides the course)
  lineMesh.renderOrder = 10
  haloMesh.renderOrder = 9
  lineMesh.frustumCulled = false
  haloMesh.frustumCulled = false
  group.add(haloMesh, lineMesh)
  return {
    group,
    reveal: (share) => {
      const k = Math.min(1, Math.max(0, share))
      line.geo.setDrawRange(0, Math.round(line.quads * k) * 6)
      halo.geo.setDrawRange(0, Math.round(halo.quads * k) * 6)
    },
    setOpacity: (o) => {
      lineMat.uniforms.opacity.value = o
      haloMat.uniforms.opacity.value = 0.25 * o
      group.visible = o > 0.01
    },
    dispose: () => {
      line.geo.dispose()
      halo.geo.dispose()
      lineMat.dispose()
      haloMat.dispose()
    },
  }
}

/**
 * A soft ground under the opening: the chunks rise out of it instead of floating in the haze. A
 * wide disc a little under the start's lowest ground, in the light's haze and ground tones, faded
 * out by the swoop (the far layer takes over after it)
 */
export function buildGroundVeil(track: Track, color: THREE.Color): { mesh: THREE.Mesh; setOpacity(o: number): void; dispose(): void } {
  let lo = Infinity
  for (let i = 0; i < track.n && track.s[i] < 6000; i++) lo = Math.min(lo, track.y[i])
  const geo = new THREE.CircleGeometry(40000, 72)
  geo.rotateX(-Math.PI / 2)
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1, fog: true })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.position.set(track.x[0], (Number.isFinite(lo) ? lo : 0) - 25, track.z[0])
  mesh.renderOrder = -1
  mesh.name = 'intro veil'
  return {
    mesh,
    setOpacity: (o) => {
      mat.opacity = o
      mesh.visible = o > 0.01
    },
    dispose: () => {
      geo.dispose()
      mat.dispose()
    },
  }
}

/** What the opening frames: the start and the big climb, and the box the preview relief covers */
export interface IntroFrame {
  cx: number
  cy: number
  cz: number
  /** Half the framed box's diagonal, metres */
  radius: number
  /** The climb's direction (start to top), for the orbit's first angle */
  dirX: number
  dirZ: number
  /** The preview relief's box: the framed stretch and about 9 km around it */
  box: { x0: number; z0: number; x1: number; z1: number }
}

/**
 * The hero of the opening: the route's biggest rise in its first 45 km (the Alpe's hairpins) with
 * the start when it lies within 25 km of it; a flat route frames its first 6 km
 */
export function introFrame(track: Track, startS: number): IntroFrame {
  const limit = Math.min(track.total, startS + 45000)
  let minI = -1
  let best = { rise: 0, i0: -1, j: -1 }
  for (let i = 0; i < track.n && track.s[i] <= limit; i++) {
    if (track.s[i] < startS) continue
    if (minI < 0 || track.y[i] < track.y[minI]) minI = i
    const rise = track.y[i] - track.y[minI]
    if (rise > best.rise) best = { rise, i0: minI, j: i }
  }
  let s0 = startS
  let s1 = Math.min(track.total, startS + 6000)
  let dirX = 1
  let dirZ = 0
  if (best.rise >= 150) {
    const a = track.s[best.i0]
    const b = track.s[best.j]
    s0 = a - startS > 25000 ? Math.max(startS, a - 2000) : startS
    s1 = b
    const pa = trackAt(track, a)
    const pb = trackAt(track, b)
    const l = Math.hypot(pb.x - pa.x, pb.z - pa.z) || 1
    dirX = (pb.x - pa.x) / l
    dirZ = (pb.z - pa.z) / l
  }
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity, ySum = 0, yN = 0
  for (let s = s0; s <= s1; s += 100) {
    const p = trackAt(track, s)
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z)
    ySum += p.y
    yN++
  }
  const m = 9000
  return {
    cx: (x0 + x1) / 2,
    cy: yN ? ySum / yN : 0,
    cz: (z0 + z1) / 2,
    radius: Math.max(1500, Math.hypot(x1 - x0, z1 - z0) / 2),
    dirX,
    dirZ,
    box: { x0: x0 - m, z0: z0 - m, x1: x1 + m, z1: z1 + m },
  }
}

/**
 * The aerial camera while the world builds: a slow high orbit over the framed stretch, the climb
 * seen across its slope with the ridges against the sky, easing toward the start (and a little
 * lower) as the start's chunks are built. `t` seconds since the opening; `still`: a fixed pose
 */
export function introPose(track: Track, frame: IntroFrame, startS: number, t: number, closer: number, still: boolean, pos: THREE.Vector3, look: THREE.Vector3): void {
  const k = Math.min(1, Math.max(0, closer))
  const st = trackAt(track, startS)
  const tx = frame.cx + (st.x - frame.cx) * k * 0.45
  const ty = frame.cy + (st.y - frame.cy) * k * 0.45
  const tz = frame.cz + (st.z - frame.cz) * k * 0.45
  // Off the climb's side, a little behind its foot: the hairpins read across the slope
  const a0 = Math.atan2(frame.dirZ, frame.dirX) + Math.PI * 0.62
  const a = still ? a0 : a0 + t * 0.018
  const dist = (frame.radius * 1.35 + 1500) * (1 - 0.22 * k)
  const h = dist * 0.42
  pos.set(tx + Math.cos(a) * dist, ty + h, tz + Math.sin(a) * dist)
  look.set(tx, ty + 60, tz)
}

const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)

/**
 * The swoop: from the aerial pose to the ride camera along a curve that stays high until late,
 * the look easing from the start's ground to the ride's target. `k` 0..1 over SWOOP_MS
 */
export function swoopPose(k: number, fromPos: THREE.Vector3, fromLook: THREE.Vector3, toPos: THREE.Vector3, toLook: THREE.Vector3, pos: THREE.Vector3, look: THREE.Vector3): void {
  const e = ease(Math.min(1, Math.max(0, k)))
  // A quadratic curve whose control point keeps height over the end: a dive, not a slide
  const cx = fromPos.x + (toPos.x - fromPos.x) * 0.7
  const cz = fromPos.z + (toPos.z - fromPos.z) * 0.7
  const cy = toPos.y + (fromPos.y - toPos.y) * 0.55
  const u = 1 - e
  pos.set(
    u * u * fromPos.x + 2 * u * e * cx + e * e * toPos.x,
    u * u * fromPos.y + 2 * u * e * cy + e * e * toPos.y,
    u * u * fromPos.z + 2 * u * e * cz + e * e * toPos.z,
  )
  look.lerpVectors(fromLook, toLook, ease(Math.min(1, k * 1.15)))
}
