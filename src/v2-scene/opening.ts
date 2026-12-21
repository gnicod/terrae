// World v2 opening (job J13d, phase 3): v1's loading scene on the cell-streamed world.
//
// v2 opened on an explicit still (the ride camera on whatever had built): the founder, riding both: "v1 is still way better,
// loading scene". Here the world does what v1 does (world-scene.ts drawIntro / swoop), with v1's own pieces (intro-scene.ts,
// intro-relief.ts): the route as a glowing ribbon over the real relief of its region (a few z10 Terrarium tiles, one coarse
// mesh the cells rise through), a slow high orbit over the climb that matters while the 9 R0 cells build, then one swoop of
// 2.8 s from the aerial pose to the ride camera. The far rings are NOT needed for it: they build after the cells (they starve
// while a cell builds), so the relief carries the distance and stays under the ride as a stand-in until the horizon is up.
//
// The opening owns no scene state of the ride: it poses the camera, fades its own meshes and eases the fog / the post air. A
// reduced-motion or Low-tier opening is a still: one aerial pose while the cells build, then the ride camera at once.
import * as THREE from 'three'
import type { LocalProjection } from '../shared/projection'
import type { Track } from '../shared/route-track'
import { buildIntroRelief, type IntroRelief, type ReliefTiles, type ReliefTint } from '../shared-scene/intro-relief'
import { buildGroundVeil, buildRouteRibbon, introFrame, introPose, RIBBON_REVEAL_S, RISE_MS, swoopPose, SWOOP_MS, type IntroFrame, type RouteRibbon } from '../shared-scene/intro-scene'
import type { Season } from '../shared-scene/gouache'
import { adoptMaterial } from './v2-look'

/** The post haze stretched for the aerial view (clearer air), eased back to 1 by the swoop (v1 INTRO_AIR) */
export const INTRO_AIR = 4
/** The aerial phase holds at least this long (a fast load must not skip it), ms (v1 INTRO_HOLD_MS) */
export const INTRO_HOLD_MS = 3200
/** The relief stays under the ride until the horizon is up, then fades over this long, ms */
const TAIL_FADE_MS = 2000
/** The aerial camera's near plane is this share of its distance to the look target (depth precision over 10 km of relief) */
const AERIAL_NEAR_K = 0.0025
const AERIAL_NEAR_MAX_M = 25

export type OpeningPhase = 'aerial' | 'swoop' | 'done'

export interface OpeningOptions {
  scene: THREE.Scene
  camera: THREE.PerspectiveCamera
  track: Track
  startS: number
  /** Reduced motion or the Low tier: one pose, no rise, no swoop */
  still: boolean
  /** The ground veil's colour (the light's fog tone leaning to its ground) */
  veilColour: THREE.Color
  /** The tier's fog (the weather scales it): the aerial pushes it out, the swoop eases it back */
  fogNearM: number
  fogFarM: number
  setFog(nearM: number, farM: number): void
  /** The post pass's thin-air stretch of the haze */
  setAir(k: number): void
  /** The sky rig's opening mode: 0 aerial .. 1 ride, null once over */
  setSky(k: number | null): void
  tiles: ReliefTiles
  proj: LocalProjection
  sunDir: THREE.Vector3
  season: Season
  tint?(x: number, z: number): ReliefTint | null
  /** The far horizon is built: the relief under the ride may go */
  horizonUp(): boolean
}

export interface Opening {
  readonly phase: OpeningPhase
  readonly still: boolean
  /** The relief mesh is still in the scene (under the ride, until the horizon is up) */
  readonly reliefHeld: boolean
  /** Pose the camera for the aerial frame at `now` (ms); `closer` 0..1 is the share of the R0 cells live. `draw` is false on a throttled frame */
  aerial(now: number, closer: number): { draw: boolean; focus: number }
  /** The last aerial frame cost this long to draw, ms (the next waits three times as long) */
  noteCost(ms: number): void
  /** The aerial hold is over: a tap, a still, or 3.2 s of aerial */
  holdOver(now: number): boolean
  /** The swoop starts from the pose the aerial frame left the camera in */
  startSwoop(now: number): void
  /** One swoop frame toward the ride camera pose (position and what it looks at); true when it ended on it */
  swoop(now: number, ridePos: THREE.Vector3, rideLook: THREE.Vector3): boolean
  /** A still or a skipped opening: straight to the ride */
  finishNow(): void
  /** A cell group went live during the opening: it rises out of the ground */
  rise(group: THREE.Object3D, now: number, groundY: number): void
  /** Per frame while anything of the opening is left (the rise, the relief under the ride) */
  tick(now: number): void
  /** The first aerial frame has been posed */
  started(): boolean
  /** Milliseconds since the first aerial frame */
  elapsed(now: number): number
  skip(): void
  dispose(): void
}

export function createOpening(o: OpeningOptions): Opening {
  const { scene, camera, track } = o
  const baseNear = camera.near
  const frame: IntroFrame = introFrame(track, o.startS)
  const ribbon: RouteRibbon = buildRouteRibbon(track)
  const veil = buildGroundVeil(track, o.veilColour)
  scene.add(ribbon.group, veil.mesh)
  // The veil is a fogged basic material: the haze uniform of the patched fog chunk (the ribbon binds its own)
  adoptMaterial(veil.mesh.material as THREE.Material, false, false)
  let relief: IntroRelief | null = null
  let reliefIn = 0
  let over = false
  let phase: OpeningPhase = 'aerial'
  let t0 = 0
  let lastDraw = 0
  let costMs = 0
  let skipped = false
  const rising: Array<{ g: THREE.Object3D; t0: number; pivot: number }> = []
  const squash = (g: THREE.Object3D, k: number, pivot: number) => {
    g.scale.y = k
    // v2's y is the absolute altitude: the rise grows from the cell's own ground, not from sea level
    g.position.y = (1 - k) * pivot
    // P2: a built cell's matrices are frozen (static-matrix.ts); this move has to rebuild the group's and flag its subtree
    g.updateMatrix()
  }
  const aerialPos = new THREE.Vector3()
  const aerialLook = new THREE.Vector3()
  const from = { pos: new THREE.Vector3(), look: new THREE.Vector3() }
  const outPos = new THREE.Vector3()
  const outLook = new THREE.Vector3()
  let swoopT0 = 0
  let tailFrom = 0
  const ctrl = new AbortController()
  const onTap = (e: PointerEvent) => {
    if (e.target instanceof Element && e.target.closest('button, a')) return
    skipped = true
  }
  if (!o.still && typeof window !== 'undefined') window.addEventListener('pointerdown', onTap, { passive: true })

  void buildIntroRelief(o.tiles, o.proj, frame.box, 0, o.sunDir, o.season, ctrl.signal, o.tint).then((r) => {
    if (!r) return
    if (ctrl.signal.aborted) {
      r.dispose()
      return
    }
    adoptMaterial(r.mesh.material as THREE.Material, false, false)
    relief = r
    reliefIn = performance.now()
    scene.add(r.mesh)
    // Under the ride the relief is only read while the near cells are out of view: no shadow either way
    if (over) r.setOpacity(1)
  }).catch(() => undefined)

  const setNear = (m: number) => {
    if (Math.abs(camera.near - m) < 1e-3) return
    camera.near = m
    camera.updateProjectionMatrix()
  }
  /** The aerial view sees far: the fog pushed out past the framed climb, eased back to the tier's by `k` (v1 introFog) */
  const fogAt = (k: number, dist: number) => {
    const near = Math.max(o.fogNearM, 1800, dist * 0.7)
    const far = Math.max(o.fogFarM * 2.5, 18000, dist * 5.5)
    o.setFog(near + (o.fogNearM - near) * k, far + (o.fogFarM - far) * k)
  }
  const tickRise = (now: number) => {
    for (let i = rising.length - 1; i >= 0; i--) {
      const r = rising[i]
      const k = Math.min(1, (now - r.t0) / RISE_MS)
      squash(r.g, k >= 1 ? 1 : Math.max(0.001, 1 - Math.pow(1 - k, 3)), r.pivot)
      if (k >= 1) rising.splice(i, 1)
    }
  }
  const settleRise = () => {
    for (const r of rising) squash(r.g, 1, 0)
    rising.length = 0
  }
  const dropRelief = () => {
    if (!relief) return
    scene.remove(relief.mesh)
    relief.dispose()
    relief = null
  }
  const endMeshes = () => {
    ribbon.setOpacity(0)
    veil.setOpacity(0)
    scene.remove(ribbon.group, veil.mesh)
    window.removeEventListener('pointerdown', onTap)
    settleRise()
    setNear(baseNear)
    o.setFog(o.fogNearM, o.fogFarM)
    o.setAir(1)
    o.setSky(null)
  }
  const finish = () => {
    phase = 'done'
    endMeshes()
    over = true
    // The relief stays under the ride, as the horizon, until the far rings have one
    if (relief) {
      relief.setOpacity(1)
      tailFrom = 0
    }
  }

  return {
    get phase() {
      return phase
    },
    still: o.still,
    get reliefHeld() {
      return relief !== null
    },
    aerial(now, closer) {
      if (!t0) t0 = now
      const t = (now - t0) / 1000
      introPose(track, frame, o.startS, t, closer, o.still, aerialPos, aerialLook)
      camera.position.copy(aerialPos)
      camera.lookAt(aerialLook)
      const dist = aerialPos.distanceTo(aerialLook)
      setNear(Math.max(baseNear, Math.min(AERIAL_NEAR_MAX_M, dist * AERIAL_NEAR_K)))
      if (relief) relief.setOpacity(o.still ? 1 : Math.min(1, (now - reliefIn) / 900))
      ribbon.reveal(o.still ? 1 : t / RIBBON_REVEAL_S)
      ribbon.setOpacity(1)
      veil.setOpacity(1)
      fogAt(0, dist)
      o.setAir(INTRO_AIR)
      o.setSky(0)
      tickRise(now)
      const due = now - lastDraw >= Math.max(o.still ? 250 : 40, costMs * 3)
      if (due) lastDraw = now
      return { draw: due, focus: dist }
    },
    noteCost(ms) {
      costMs = ms
    },
    holdOver(now) {
      return o.still || skipped || (t0 > 0 && now - t0 >= INTRO_HOLD_MS)
    },
    startSwoop(now) {
      phase = 'swoop'
      swoopT0 = now
      from.pos.copy(aerialPos)
      from.look.copy(aerialLook)
    },
    swoop(now, ridePos, rideLook) {
      const k = (now - swoopT0) / SWOOP_MS
      if (k >= 1) {
        camera.position.copy(ridePos)
        camera.lookAt(rideLook)
        finish()
        return true
      }
      swoopPose(k, from.pos, from.look, ridePos, rideLook, outPos, outLook)
      camera.position.copy(outPos)
      camera.lookAt(outLook)
      const e = Math.min(1, k * 1.2)
      ribbon.setOpacity(1 - Math.min(1, k * 1.4))
      veil.setOpacity(1 - Math.min(1, k * 1.6))
      // The relief is the horizon under the ride: it stays at full until the far rings are up (tick fades it then)
      fogAt(e, from.pos.distanceTo(from.look))
      o.setAir(INTRO_AIR + (1 - INTRO_AIR) * e)
      o.setSky(Math.max(0.001, k))
      // The near plane eases down with the dive
      setNear(Math.max(baseNear, Math.min(AERIAL_NEAR_MAX_M, outPos.distanceTo(outLook) * AERIAL_NEAR_K)) * (1 - e) + baseNear * e)
      tickRise(now)
      return false
    },
    finishNow() {
      if (phase === 'done') return
      finish()
    },
    rise(group, now, groundY) {
      if (o.still || phase === 'done') return
      squash(group, 0.001, groundY)
      rising.push({ g: group, t0: now, pivot: groundY })
    },
    tick(now) {
      if (phase === 'done') tickRise(now)
      if (phase === 'done' && relief) {
        if (!o.horizonUp()) return
        if (!tailFrom) tailFrom = now
        const k = Math.min(1, (now - tailFrom) / TAIL_FADE_MS)
        relief.setOpacity(1 - k)
        if (k >= 1) dropRelief()
      }
    },
    started: () => t0 > 0,
    elapsed: (now) => (t0 ? now - t0 : 0),
    skip() {
      skipped = true
    },
    dispose() {
      ctrl.abort()
      window.removeEventListener('pointerdown', onTap)
      settleRise()
      scene.remove(ribbon.group, veil.mesh)
      ribbon.dispose()
      veil.dispose()
      dropRelief()
      setNear(baseNear)
    },
  }
}
