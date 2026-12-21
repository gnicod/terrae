// World v2 far landmarks (job S9), the drawing half: two calls (the static kit and the turbine blades), 0 textures. The kit is
// merged into one geometry at the rider's place (rebuilt after 2 km, or when a tile of marks or ground landed); every vertex knows
// its mark's foot and height (aMark), so the vertex shader can
//   - hold a minimum size of 2 px (a mark grows about its foot up to 3x) and fade by pixel size below that, as a dither (1 to 2 px),
//     so a far turbine never shimmers or pops, and everything fades out over the last 4 km of the range;
//   - hide a mark standing inside the near cells' rectangle (R0), where cell-extras draws its own turbines and pylons: no doubling;
//   - spin the blades (aHub, aLoc: the rotor plane, a phase per turbine).
// The material is the far ring's (patchFar: the far haze steps, the Earth's curve), so a landmark sits in the same air as the hills.
// Opt-in for now: only ?w3dmarks=on builds it.
import * as THREE from 'three'
import { engineDebug } from '../engine/debug'
import type { LocalProjection } from '../shared/projection'
import type { FarCell } from '../v2/far-plan'
import { FAR_ZOOM } from '../v2/far-blob'
import type { FarDem } from './far-data'
import { patchFar } from './far-rings'
import { buildMarkGeometry, MARK_RANGE_M, marksTiles, parseMarks, selectMarks, type Mark } from './far-marks'

/** No landmarks, no request: the default until ?w3dmarks=on */
export function marksOff(): boolean {
  return engineDebug().marksOff
}

/** The rider moved this far from the last build: choose the marks again */
const REBUILD_M = 2000
/** A tile of marks that failed is asked again after this */
const RETRY_MS = 120000
/** After this many 404/405 answers in a row (a backend that predates /world/marks) the feed rests */
const BREAKER_AFTER = 2
const BREAKER_MS = 300000
const TIMEOUT_MS = 30000
const PARALLEL = 2
const PIXELS_MIN = 2

export interface MarkUniforms {
  uMarkPx: { value: number }
  uMarkMin: { value: number }
  uMarkRange: { value: number }
  uMarkR0: { value: THREE.Vector4 }
  uMarkT: { value: number }
}

/** The far material with the marks' vertex and fragment pieces on top of patchFar's */
export function makeMarkMaterial(u: MarkUniforms, blades: boolean): THREE.MeshLambertMaterial {
  const m = patchFar(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), { value: new THREE.Vector2(1, 0) }, { value: new THREE.Vector4() }, 'ring')
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    Object.assign(sh.uniforms, u)
    const decl = `uniform float uMarkPx;\nuniform float uMarkMin;\nuniform float uMarkRange;\nuniform vec4 uMarkR0;\nuniform float uMarkT;\nattribute vec4 aMark;\nvarying float vMarkFade;\n${blades ? 'attribute vec4 aHub;\nattribute vec3 aLoc;\n' : ''}`
    sh.vertexShader = decl + sh.vertexShader
      .replace('#include <begin_vertex>', `#include <begin_vertex>
${blades ? `{
  float mAng = uMarkT * (1.1 + 0.5 * fract(aLoc.z * 7.31)) + aLoc.z * 6.2831;
  float mCa = cos(mAng);
  float mSa = sin(mAng);
  vec3 mSide = vec3(-sin(aHub.w), 0.0, cos(aHub.w));
  transformed = aHub.xyz + vec3(0.0, aLoc.x * mCa - aLoc.y * mSa, 0.0) + mSide * (aLoc.x * mSa + aLoc.y * mCa);
}` : ''}
{
  vec3 mB = aMark.xyz;
  float mD = max(distance(mB, cameraPosition), 1.0);
  float mPx = aMark.w * uMarkPx / mD;
  float mK = clamp(uMarkMin / max(mPx, 0.001), 1.0, 3.0);
  transformed = mB + (transformed - mB) * mK;
  vMarkFade = smoothstep(uMarkMin * 0.5, uMarkMin, mPx * mK) * (1.0 - smoothstep(uMarkRange - 4000.0, uMarkRange, mD));
}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
{
  float mIn = min(min(aMark.x - uMarkR0.x, uMarkR0.z - aMark.x), min(aMark.z - uMarkR0.y, uMarkR0.w - aMark.z));
  if (mIn > 0.0 || vMarkFade < 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`)
    sh.fragmentShader = 'varying float vMarkFade;\n' + sh.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
{
  float mH = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (mH >= vMarkFade) discard;
}`,
    )
  }
  m.customProgramCacheKey = () => `${prevKey}|marks-${blades ? 'blades' : 'solid'}`
  return m
}

export interface FarMarksStats {
  cells: number
  asked: number
  failed: number
  marks: number
  tris: number
  calls: number
  builds: number
  noGround: number
  buildMs: number
}

export interface FarMarksOptions {
  /** Our backend's API base (DataEndpoints.api) */
  api: string
  dem: FarDem
  fetchImpl?: typeof fetch
}

export class FarMarks {
  private readonly proj: LocalProjection
  private readonly dem: FarDem
  private readonly api: string
  private readonly fetchImpl: typeof fetch
  readonly group = new THREE.Group()
  private readonly parent: THREE.Object3D
  private readonly uniforms: MarkUniforms = {
    uMarkPx: { value: 900 },
    uMarkMin: { value: PIXELS_MIN },
    uMarkRange: { value: MARK_RANGE_M },
    uMarkR0: { value: new THREE.Vector4(1e9, 1e9, -1e9, -1e9) },
    uMarkT: { value: 0 },
  }
  private readonly solidMat: THREE.MeshLambertMaterial
  private readonly bladeMat: THREE.MeshLambertMaterial
  private solid: THREE.Mesh | null = null
  private blades: THREE.Mesh | null = null
  private readonly tiles = new Map<string, Mark[]>()
  private readonly asking = new Set<string>()
  private readonly coolUntil = new Map<string, number>()
  private streak = 0
  private pausedUntil = 0
  private rider: { x: number; z: number } | null = null
  private builtAt: { x: number; z: number } | null = null
  private dirty = true
  private demHeld = -1
  private readonly active = new Set<AbortController>()
  private disposed = false
  private readonly s: FarMarksStats = { cells: 0, asked: 0, failed: 0, marks: 0, tris: 0, calls: 0, builds: 0, noGround: 0, buildMs: 0 }

  constructor(parent: THREE.Object3D, proj: LocalProjection, opts: FarMarksOptions) {
    this.parent = parent
    this.proj = proj
    this.dem = opts.dem
    this.api = opts.api
    this.fetchImpl = opts.fetchImpl ?? ((...a) => fetch(...a))
    this.solidMat = makeMarkMaterial(this.uniforms, false)
    this.bladeMat = makeMarkMaterial(this.uniforms, true)
    this.group.name = 'far marks'
    parent.add(this.group)
  }

  setRider(x: number, z: number): void {
    this.rider = { x, z }
  }

  /** The rectangle of the near cells that draw their own extras (R0); marks inside it are hidden */
  setNear(rect: { minX: number; minZ: number; maxX: number; maxZ: number } | null): void {
    if (rect) this.uniforms.uMarkR0.value.set(rect.minX, rect.minZ, rect.maxX, rect.maxZ)
    else this.uniforms.uMarkR0.value.set(1e9, 1e9, -1e9, -1e9)
  }

  /** One frame: the clock of the blades, the size rule from the camera, and (when the ride is quiet) the fetches and a rebuild */
  tick(now: number, busy: boolean, camera: THREE.PerspectiveCamera, viewHeightPx: number): void {
    if (this.disposed) return
    this.uniforms.uMarkT.value = (now / 1000) % 600
    this.uniforms.uMarkPx.value = camera.projectionMatrix.elements[5] * viewHeightPx * 0.5
    const rider = this.rider
    if (!rider || busy) return
    this.fetch(now, rider)
    const held = this.dem.stats().held
    if (held !== this.demHeld) {
      this.demHeld = held
      this.dirty = true
    }
    const moved = this.builtAt ? Math.hypot(rider.x - this.builtAt.x, rider.z - this.builtAt.z) : Infinity
    if (this.dirty || moved > REBUILD_M) this.rebuild(rider)
  }

  private fetch(now: number, rider: { x: number; z: number }): void {
    if (now < this.pausedUntil) return
    const need = marksTiles(rider.x, rider.z, this.proj, FAR_ZOOM).filter((c) => !this.tiles.has(c.key) && !this.asking.has(c.key) && (this.coolUntil.get(c.key) ?? 0) <= now)
    for (const c of need) {
      if (this.asking.size >= PARALLEL) break
      void this.ask(c, now)
    }
  }

  private async ask(c: FarCell, now: number): Promise<void> {
    this.asking.add(c.key)
    this.s.asked++
    const ctl = new AbortController()
    this.active.add(ctl)
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS)
    try {
      const q = new URLSearchParams({ bbox: [c.west, c.south, c.east, c.north].map((v) => v.toFixed(4)).join(',') })
      const res = await this.fetchImpl(`${this.api}/world/marks?${q.toString()}`, { signal: ctl.signal })
      if (res.status === 404 || res.status === 405) {
        if (++this.streak >= BREAKER_AFTER) this.pausedUntil = now + BREAKER_MS
        throw new Error(String(res.status))
      }
      if (!res.ok) throw new Error(String(res.status))
      const marks = parseMarks(await res.json(), this.proj)
      if (!marks) throw new Error('bad answer')
      this.streak = 0
      this.tiles.set(c.key, marks)
      this.dirty = true
    } catch {
      if (!this.disposed) {
        this.s.failed++
        this.coolUntil.set(c.key, now + RETRY_MS)
      }
    } finally {
      clearTimeout(timer)
      this.active.delete(ctl)
      this.asking.delete(c.key)
    }
  }

  private rebuild(rider: { x: number; z: number }): void {
    const t0 = performance.now()
    this.dirty = false
    this.builtAt = { x: rider.x, z: rider.z }
    const all: Mark[] = []
    for (const m of this.tiles.values()) all.push(...m)
    const picked = selectMarks(all, rider.x, rider.z)
    const g = buildMarkGeometry(picked, (x, z) => this.dem.heightAt(x, z, FAR_ZOOM) ?? this.dem.heightAt(x, z, 8))
    this.swap(g.solid, g.blades)
    // A mark without a ground height yet: the next tile of ground tries again (demHeld moves)
    this.s.cells = this.tiles.size
    this.s.marks = g.marks
    this.s.tris = g.tris
    this.s.noGround = g.noGround
    this.s.calls = (g.solid ? 1 : 0) + (g.blades ? 1 : 0)
    this.s.builds++
    this.s.buildMs = performance.now() - t0
  }

  private swap(solid: THREE.BufferGeometry | null, blades: THREE.BufferGeometry | null): void {
    for (const m of [this.solid, this.blades]) {
      if (!m) continue
      this.group.remove(m)
      m.geometry.dispose()
    }
    const mesh = (g: THREE.BufferGeometry | null, mat: THREE.Material, name: string) => {
      if (!g) return null
      const m = new THREE.Mesh(g, mat)
      m.frustumCulled = false
      m.name = name
      m.userData.kind = name
      this.group.add(m)
      return m
    }
    this.solid = mesh(solid, this.solidMat, 'far marks')
    this.blades = mesh(blades, this.bladeMat, 'far marks blades')
  }

  stats(): Readonly<FarMarksStats> {
    return this.s
  }

  dispose(): void {
    this.disposed = true
    for (const c of this.active) c.abort()
    this.swap(null, null)
    this.parent.remove(this.group)
    this.solidMat.dispose()
    this.bladeMat.dispose()
  }
}
