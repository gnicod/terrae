// Big faceted low-poly cumulus, as in the founder's reference: clusters of chunky blobs on one flat
// base, white sun-lit tops, cool flat undersides (gouache.ts cloudy()). Two kinds along the route:
// big ones ahead of the rider, 2.5-5 km out and 500-900 m up, so a few always sit in the upper
// frame; and smaller ones off to the sides

import * as THREE from 'three'
import type { Track } from '../shared/route-track'
import { cloudy, seeded } from './gouache'
import { softCloudGeometry, softCloudy } from '../v2-scene/gouache-air'
import { BANK_EASE_S, BANK_POOL, bankPose, bankSlots, type BankSlot } from '../v2-scene/horizon-banks'

type Toon = (o: THREE.MeshLambertMaterialParameters, rim?: boolean) => THREE.MeshLambertMaterial

/** One blob: centre, radius, turn, and the metres along the route it hangs over (the sky streams with the world) */
type Blob = [number, number, number, number, number, number]

/** Blob positions for the whole route (pure, seeded by the track) */
export function cloudBlobs(track: Pick<Track, 'n' | 'x' | 'y' | 'z' | 's' | 'total'>, fine = false): Blob[] {
  const rand = seeded(Math.round(track.total * 3 + track.x[0] * 5 + 17))
  const out: Blob[] = []
  const step = track.n > 1 ? track.s[1] - track.s[0] : 1
  let anchor = 0
  const cluster = (cx: number, cy: number, cz: number, sc: number, n: number, ground: number) => {
    // Multi-tiered cumulus dome: central billowing peaks over a broader soft shelf
    for (let k = 0; k < n; k++) {
      const top = k < 2
      const r = (78 + rand() * 112) * sc * (k === 0 ? 1.42 : top ? 1.2 : 0.92)
      const along = (rand() - 0.5) * (top ? 200 : 360) * sc
      const across = (rand() - 0.5) * (top ? 110 : 165) * sc
      // The dome can add nearly 200 m above the nominal cluster base.
      // Keep the undersides of its lobes within the 420–900 m layer.
      const offset = r * 0.126
      const centre = cy + r * (top ? 0.28 + rand() * 0.22 : 0.10 + rand() * 0.10)
      const rise = Math.min(ground + 900 + offset, Math.max(ground + 420 + offset, centre))
      const a = rand() * 6.28
      out.push([cx + Math.cos(a) * along - Math.sin(a) * across, rise, cz + Math.sin(a) * along + Math.cos(a) * across, r, rand() * 6.28, anchor])
    }
  }
  // Ahead: every ~1.2 km, a big cluster 2.5-5 km further along the route's heading, a little to a side
  const ahead = Math.max(1, Math.round(1200 / step))
  for (let i = 0; i < track.n; i += ahead) {
    const j = Math.min(track.n - 1, i + Math.max(1, Math.round(150 / step)))
    let dx = track.x[j] - track.x[i]
    let dz = track.z[j] - track.z[i]
    const l = Math.hypot(dx, dz) || 1
    dx /= l
    dz /= l
    const d = 2500 + rand() * 2500
    const side = (rand() - 0.5) * 2 * d * 0.55
    anchor = track.s[i] + d
    cluster(track.x[i] + dx * d - dz * side, track.y[i] + 500 + rand() * 400, track.z[i] + dz * d + dx * side, 1.2 + rand() * 0.7, 9, track.y[i])
  }
  // Around: every ~1.5 km, two smaller clusters 1.8-6 km to either side
  const around = Math.max(1, Math.round(1500 / step))
  for (let i = 0; i < track.n; i += around) {
    for (let q = 0; q < 2; q++) {
      const a = rand() * 6.28
      const r = 1800 + rand() * 4200
      anchor = track.s[i]
      cluster(track.x[i] + Math.cos(a) * r, track.y[i] + 420 + rand() * 380, track.z[i] + Math.sin(a) * r, 0.8 + rand() * 0.6, 6, track.y[i])
    }
  }
  // Epic: a finer layer of small fair-weather puffs between them (their own stream, so the
  // clusters above stay where they were)
  if (fine) {
    const fr = seeded(Math.round(track.total * 7 + 91))
    const every = Math.max(1, Math.round(600 / step))
    for (let i = 0; i < track.n; i += every) {
      const a = fr() * 6.28
      const r = 900 + fr() * 4500
      anchor = track.s[i]
      const cx = track.x[i] + Math.cos(a) * r
      const cz = track.z[i] + Math.sin(a) * r
      const cy = track.y[i] + 650 + fr() * 450
      for (let k = 0; k < 3; k++) {
        const rr = (35 + fr() * 45) * (k === 0 ? 1.3 : 1)
        out.push([cx + (fr() - 0.5) * 160, cy + rr * 0.13, cz + (fr() - 0.5) * 90, rr, fr() * 6.28, anchor])
      }
    }
  }
  return out
}

/**
 * Fair-weather cumulus between the others (pure, their own seed: the clusters of cloudBlobs stay
 * where they were): every ~1.5 km, one mid-size cluster 3-8 km out, mostly ahead. makeClouds hides them when the
 * sky is not fair (setFair)
 */
export function fairBlobs(track: Pick<Track, 'n' | 'x' | 'y' | 'z' | 's' | 'total'>): Blob[] {
  const rand = seeded(Math.round(track.total * 3 + 57))
  const out: Blob[] = []
  const step = track.n > 1 ? track.s[1] - track.s[0] : 1
  const every = Math.max(1, Math.round(1500 / step))
  for (let i = 0; i < track.n; i += every) {
    // Mostly ahead and up to the sides (where the chase camera looks), 3-8 km out
    const j = Math.min(track.n - 1, i + Math.max(1, Math.round(150 / step)))
    const l = Math.hypot(track.x[j] - track.x[i], track.z[j] - track.z[i]) || 1
    const hx = (track.x[j] - track.x[i]) / l
    const hz = (track.z[j] - track.z[i]) / l
    const a = (rand() - 0.5) * 2.2
    const d = 3000 + rand() * 5000
    const cx = track.x[i] + (hx * Math.cos(a) - hz * Math.sin(a)) * d
    const cz = track.z[i] + (hz * Math.cos(a) + hx * Math.sin(a)) * d
    const cy = track.y[i] + 520 + rand() * 420
    const sc = 0.9 + rand() * 0.6
    const turn = rand() * 6.28
    for (let k = 0; k < 6; k++) {
      const top = k < 2
      const r = (78 + rand() * 112) * sc * (k === 0 ? 1.4 : top ? 1.18 : 0.94)
      const along = (rand() - 0.5) * (top ? 210 : 350) * sc
      const across = (rand() - 0.5) * (top ? 110 : 160) * sc
      const rise = cy + r * (top ? 0.28 + rand() * 0.20 : 0.10 + rand() * 0.10)
      out.push([cx + Math.cos(turn) * along - Math.sin(turn) * across, rise, cz + Math.sin(turn) * along + Math.cos(turn) * across, r, rand() * 6.28, track.s[i]])
    }
  }
  return out
}

/** The sky keeps the clouds over this stretch of route around the rider (metres behind, ahead) */
export const CLOUD_WINDOW: readonly [number, number] = [9000, 22000]

/**
 * The cumulus as one instanced mesh (one draw call), with the clouds over the stretch of route
 * around the rider (setWindow): a 150 km ride draws the clouds of a short one
 */
export type Clouds = THREE.InstancedMesh & {
  setWindow(s: number): void
  /** Show the fair-weather cumulus (fairBlobs) or not (overcast, rain, fog, snow, storm) */
  setFair(on: boolean): void
  /** The blobs drawn now: x, y, z, radius, turn, anchor per blob (cloud-shadow.ts reads them) */
  active: Float32Array
  activeCount: number
  /**
   * F5: the horizon cloud banks, extra instances of this mesh behind the cumulus (never in `active`: no cloud shade). Per frame: the rider,
   * the sun, the sky's bank count and size, the ring drift, and the mesh's own offset (taken off, so the ring stays on the rider).
   * Returns the banks drawn. Only on a mesh made with `banks`
   */
  setBanks?(a: BankFrame): number
}

export interface BankFrame {
  /** Optional view for open-world cumulus. All active clouds still cast shade. */
  camera?: THREE.PerspectiveCamera
  dt: number
  rider: { x: number; y: number; z: number }
  sunAz: number
  sunElDeg: number
  want: number
  size: number
  drift: number
  offX: number
  offZ: number
}

/**
 * A valley cloud may still be visible 9 km later on the climb, now at
 * eye level. Raise the cluster as one piece over the highest road in its
 * visibility window. Bin the route once, keeping the sky fixed on a
 * descent and avoiding any per-frame work or shadow displacement.
 */
export function clearCloudBases(track: Pick<Track, 'n' | 's' | 'y' | 'total'>, blobs: Blob[]) {
  const bin = 500 // also the distance between setWindow updates
  const peaks = new Float32Array(Math.floor(track.total / bin) + 1).fill(-Infinity)
  for (let i = 0; i < track.n; i++) {
    const k = Math.floor(track.s[i] / bin)
    peaks[k] = Math.max(peaks[k], track.y[i])
  }
  for (let i = 0; i < blobs.length;) {
    const start = i
    const anchor = blobs[i][5]
    let low = Infinity
    while (i < blobs.length && blobs[i][5] === anchor) {
      low = Math.min(low, blobs[i][1] - blobs[i][3] * 0.126)
      i++
    }
    const a = Math.max(0, Math.floor((anchor - CLOUD_WINDOW[1]) / bin) - 1)
    const b = Math.min(peaks.length - 1, Math.floor((anchor + CLOUD_WINDOW[0]) / bin) + 1)
    let top = -Infinity
    for (let k = a; k <= b; k++) top = Math.max(top, peaks[k])
    const lift = top + 350 - low
    if (lift > 0) for (let j = start; j < i; j++) blobs[j][1] += lift
  }
}

export function makeClouds(track: Track, toon: Toon, cover = 1, fine = false, soft: boolean | 'cumulus' = false, banks = false): Clouds {
  // Cloud cover by biome (biome-sky.ts): whole clusters drop out (a cluster shares its anchor)
  const keep = (b: Blob) => cover >= 1 || Math.abs(Math.sin(b[5] * 0.0137 + 3.1) * 43758.5453) % 1 < cover
  const base = cloudBlobs(track, fine).filter(keep)
  // (fair-weather extras after them, by cover too: a near-empty desert sky stays near empty)
  const fairOnes = fairBlobs(track).filter(keep)
  const blobs = base.concat(fairOnes)
  if (soft === 'cumulus') {
    // Give the cloud a common shelf and build towers above the large cores.
    let anchor = -Infinity, baseY = 0
    for (const b of blobs) {
      if (b[5] !== anchor) {
        anchor = b[5]
        baseY = b[1] + 47
      }
      b[1] = baseY + b[3] * .14
    }
  }
  clearCloudBases(track, blobs)
  let fair = true
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 1)
  // A flat bottom: everything under -0.18 is pressed onto one plane, the underside facet band
  const p = g.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i)
    const y = p.getY(i)
    if (soft === true) {
      p.setY(i, Math.max(-.18, y))
      continue
    }
    // A broad condensation base and a narrower, wind-sheared crown.
    // The highest instance scale is 1.05, so -.12 preserves the .126 r
    // clearance used by clearCloudBases even above a mountain pass.
    const z = p.getZ(i)
    if (soft === 'cumulus') {
      // Rugged, asymmetrical lobes. Round the base up to a scalloped lip
      // so its shaded facets are still visible from a road in the valley.
      const k = .99 + .13 * Math.sin(x * 13 + y * 8 + z * 7)
      p.setXYZ(i, k * x + .21 * y, y > 0 ? k * y : .32 * y + .24 * y * y, z * k)
      continue
    }
    const cap = Math.max(0, y)
    p.setXYZ(i, x * (1.09 - .21 * cap) + .16 * cap, Math.max(-.12, y * (1 + x * .20 - z * .13)), z * (1 - .12 * cap))
  }
  if (soft === 'cumulus') {
    // Smaller lobes rise from an overlapping base. Share the vertices
    // of this one study across every cloud in the sky.
    const extra = new THREE.IcosahedronGeometry(1, 0)
    const points = extra.getAttribute('position')
    const vertices = new Float32Array(p.count * 3 + points.count * 6)
    vertices.set(p.array)
    let cursor = p.count * 3
    for (const sign of [-1, 1]) for (let i=0; i<points.count; i++) {
      vertices[cursor++] = .84 * sign + .55 * points.getX(i)
      vertices[cursor++] = .37 + (sign < 0 ? .49 : .38) * points.getY(i)
      vertices[cursor++] = .36 * sign + .65 * points.getZ(i)
    }
    extra.dispose()
    g.dispose()
    g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(vertices, 3))
  }
  g.computeVertexNormals()
  // PF3 (v2, soft): the same blobs as smooth, round ellipsoids with a two-tone fill (same triangles, same one draw call)
  if (soft === true) g = softCloudGeometry(g)
  const base0 = toon({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.2 })
  const m = soft === true ? softCloudy(base0) : cloudy(base0)
  if (soft === 'cumulus') {
    const compile = m.onBeforeCompile
    const key = m.customProgramCacheKey()
    m.onBeforeCompile = (sh, r) => {
      compile.call(m, sh, r)
      sh.fragmentShader = sh.fragmentShader.replace('#include <fog_fragment>', `
        #if NUM_DIR_LIGHTS > 0 && NUM_HEMI_LIGHTS > 0
          vec3 nCloud = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)) + vec3(0.,1e-8,0.));
          float facing = dot(nCloud, directionalLights[0].direction);
          float billow = smoothstep(-.32, .65, .5 * facing + vBillow.y + vBillow.z * .16);
          vec3 bounce = hemisphereLights[0].skyColor;
          vec3 silver = directionalLights[0].color;
          vec3 blue = bounce * vec3(.71, .58, .58);
          vec3 cream = silver * vec3(.38, .31, .26) + bounce * .19;
          gl_FragColor.rgb = mix(blue, cream, .16 + .84 * billow);
        #endif
        #include <fog_fragment>`)
    }
    m.customProgramCacheKey = () => key + '|cumulus'
  }
  // F5: per-instance fog share (aBank): the horizon banks sit past the far fog, so they take a share of the fog colour instead of all of it
  const poolN = banks ? BANK_POOL : 0
  if (banks) bankMaterial(m)
  // Room for the most blobs any window holds
  let most = 0
  {
    const sorted = blobs.map((b) => b[5]).sort((a, b) => a - b)
    let j = 0
    for (let i = 0; i < sorted.length; i++) {
      while (sorted[i] - sorted[j] > CLOUD_WINDOW[0] + CLOUD_WINDOW[1]) j++
      most = Math.max(most, i - j + 1)
    }
  }
  // A broken line of small cloud banks just above the painted mountains.
  // Bake their offsets once, in the same instanced draw as the larger towers.
  const shelf: [number, number, number, number, number][] = []
  if (banks && soft === 'cumulus') {
    const rand = seeded(510)
    for (let j = 0; j < 17; j++) {
      const centre = (j + rand() * .37) * Math.PI * 2 / 17
      const h = 480 + rand() * 980
      const radius = 5300 + 800 * rand()
      const k = .62 + .76 * rand()
      for (let l = -5; l <= 5; l++) {
        const a = centre + l * .022
        const r = (151 + 200 * rand()) * k * (1 - .124 * Math.abs(l))
        shelf.push([Math.cos(a) * radius, h + (rand() - .22) * r * .94, Math.sin(a) * radius, r, a])
      }
    }
  }
  const cap = Math.max(1, most) + poolN + shelf.length
  const aBank = new THREE.InstancedBufferAttribute(new Float32Array(cap), 1)
  aBank.setUsage(THREE.DynamicDrawUsage)
  if (banks) g.setAttribute('aBank', aBank)
  const mesh = new THREE.InstancedMesh(g, m, cap) as unknown as Clouds
  mesh.active = new Float32Array(Math.max(1, most) * 6)
  mesh.activeCount = 0
  const M = new THREE.Matrix4()
  const Q = new THREE.Quaternion()
  const UP = new THREE.Vector3(0, 1, 0)
  const P = new THREE.Vector3()
  const S = new THREE.Vector3()
  let at = -Infinity
  // F5 banks: the pool's slots (seeded by the route), each one's own fade, the count drawn now
  const slots: BankSlot[] = banks ? bankSlots(Math.round(track.total * 3 + track.x[0] * 5 + 29)) : []
  const ease = new Float32Array(poolN)
  let shown = 0
  let fullUpload = true
  let lastFrame: BankFrame | null = null
  // Keep the full set of matrix transforms for the current road window.
  // Culling only affects submitted instances. A turn must still see the
  // same billows and their shadows without regenerating the window.
  const source = shelf.length ? new Float32Array(Math.max(1, most) * 16) : null
  const frustum = new THREE.Frustum()
  const view = new THREE.Matrix4()
  const bounds = new THREE.Sphere()
  const trisPer = (g.index ? g.index.count : g.attributes.position.count) / 3
  mesh.setWindow = (s: number) => {
    if (Math.abs(s - at) < 500) return
    at = s
    let i = 0
    for (let b = 0; b < (fair ? blobs.length : base.length); b++) {
      const [x, y, z, r, ry, a] = blobs[b]
      if (a < s - CLOUD_WINDOW[0] || a > s + CLOUD_WINDOW[1] || i >= cap - poolN - shelf.length) continue
      mesh.active.set([x, y, z, r, ry, a], i * 6)
      const height = soft === 'cumulus' ? 1.03 + .38 * Math.sin(ry) : soft ? .7 : .84 + .21 * Math.sin(ry)
      mesh.setMatrixAt(i++, M.compose(P.set(x, y, z), Q.setFromAxisAngle(UP, ry), S.set(r * (soft === 'cumulus' ? 1.21 : 1.5), r * height, r)))
    }
    mesh.count = i + shown
    mesh.activeCount = i
    if (source) source.set(mesh.instanceMatrix.array.subarray(0, i * 16))
    // The cumulus moved in the buffer: the banks follow at the next setBanks, and the whole matrix buffer goes up
    aBank.array.fill(0)
    aBank.needsUpdate = true
    fullUpload = true
    mesh.instanceMatrix.needsUpdate = true
    if (banks && lastFrame) mesh.setBanks?.({ ...lastFrame, dt: 0 })
  }
  mesh.setFair = (on: boolean) => {
    if (on === fair) return
    fair = on
    const s = at
    at = -Infinity
    mesh.setWindow(s)
  }
  if (banks) {
    mesh.setBanks = (a: BankFrame) => {
      lastFrame = a
      let base = mesh.activeCount
      if (source) {
        if (a.camera) {
          a.camera.updateMatrixWorld()
          frustum.setFromProjectionMatrix(view.multiplyMatrices(a.camera.projectionMatrix, a.camera.matrixWorldInverse))
        }
        base = 0
        for (let j = 0; j < mesh.activeCount; j++) {
          const k = j * 6
          bounds.center.set(mesh.active[k] + a.offX, mesh.active[k+1], mesh.active[k+2] + a.offZ)
          bounds.radius = mesh.active[k+3] * 2.45
          if (a.camera && !frustum.intersectsSphere(bounds)) continue
          M.fromArray(source, j * 16)
          mesh.setMatrixAt(base++, M)
        }
        aBank.array.fill(0, 0, base)
        fullUpload = true
      }
      // Each bank fades toward its target (in the first `want` of the pool) over BANK_EASE_S
      const step = a.dt / BANK_EASE_S
      let n = 0
      for (let k = 0; k < poolN; k++) {
        const to = k < a.want ? 1 : 0
        ease[k] += Math.max(-step, Math.min(step, to - ease[k]))
        const e = ease[k]
        const pose = bankPose(slots[k], a.rider, e * e * (3 - 2 * e), a.drift, a.size, a.sunAz, a.sunElDeg)
        if (pose.size > 0.002) {
          const i = base + n++
          mesh.setMatrixAt(i, M.compose(P.set(pose.x - a.offX, pose.y, pose.z - a.offZ), Q.setFromAxisAngle(UP, pose.ry), S.set(pose.halfX, pose.halfY, pose.halfZ)))
          aBank.setX(i, slots[k].haze)
        }
      }
      if (fair) for (const [x,y,z,r,turn] of shelf) {
        bounds.center.set(x + a.rider.x, y + a.rider.y, z + a.rider.z)
        bounds.radius = r * 2.45
        if (a.camera && !frustum.intersectsSphere(bounds)) continue
        const i = base + n++
        mesh.setMatrixAt(i, M.compose(P.set(x + a.rider.x - a.offX, y + a.rider.y, z + a.rider.z - a.offZ),
          Q.setFromAxisAngle(UP, -turn), S.set(r, r * 1.63, r * 1.43)))
        aBank.setX(i, .16)
      }
      for (let i = base + n; i < base + shown; i++) aBank.setX(i, 0)
      shown = n
      mesh.count = base + n
      aBank.needsUpdate = true
      mesh.instanceMatrix.clearUpdateRanges()
      if (fullUpload) fullUpload = false
      else mesh.instanceMatrix.addUpdateRange(base * 16, Math.max(1, n) * 16)
      mesh.instanceMatrix.needsUpdate = true
      mesh.userData.backdrop = { pool: poolN, banks: n, trisPerBank: trisPer, tris: n * trisPer }
      return n
    }
    mesh.userData.backdrop = { pool: poolN, banks: 0, trisPerBank: trisPer, tris: 0 }
  }
  mesh.setWindow(0)
  mesh.frustumCulled = false
  return mesh
}

/**
 * F5: the banks' fog. The scene fog would turn a bank 25-60 km out into the fog colour (the far fog is 1 past ~14 km), so the instances
 * that carry a haze share (aBank > 0) take that share of the fog colour over their own colour instead; the cumulus (aBank 0) fog as before
 */
function bankMaterial<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'attribute float aBank;\nvarying float vBank;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvBank = aBank;')
    sh.fragmentShader =
      '#define CD_BANK\nvarying float vBank;\n' +
      sh.fragmentShader.replace(
        '#include <fog_fragment>',
        `#ifdef USE_FOG
  vec3 bkPre = gl_FragColor.rgb;
#endif
#include <fog_fragment>
#ifdef USE_FOG
  if (vBank > 0.0) gl_FragColor.rgb = mix(bkPre, fogColor, vBank);
#endif`,
      )
  }
  m.customProgramCacheKey = () => prevKey + '|bank'
  return m
}
