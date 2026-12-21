import type * as THREE from 'three'
import type { CameraMode, CameraTake, HudState, RaceRig, SpeedRider, WorldOptions } from '../engine/route-contracts'
import type { EngineFrame, GameHooks, RideControl } from '../engine/engine'
import type { EngineStream } from '../engine/engine-stream'
import type { AttrSink } from '../engine/attr-sink'
import type { Pose, VehicleGround } from '../engine/vehicle'
import type { RouteSurface } from '../shared/surface'
import type { Season } from '../shared/season'
import type { Track } from '../shared/route-track'
import type { OverlayTrack } from '../v2/overlay-track'
import type { PostQuality } from '../shared-scene/post'
import type { Opening } from './opening'
import type { CellStreamStats } from './cell-stream'

export interface RouteGameContext {
  /** E8e: the dev hooks are on (EngineDebug.hooks): the dev-only attributes (casters) */
  dev?: boolean
  setAttr(k: string, v: string): void
  /** The same hooks, formatted only on a change (the per-frame numbers) */
  attr: AttrSink
  control: RideControl
  stream: EngineStream<CellStreamStats>
  hud: HudState
  opts: Pick<WorldOptions, 'onLoad' | 'onReady' | 'onWaiting' | 'onIntroDone' | 'onHud'>
  camera: THREE.PerspectiveCamera
  canvas: HTMLCanvasElement
  scene: THREE.Scene
  race(): RaceRig | null
  opening(): Opening | null
  ot(): OverlayTrack
  surface(): RouteSurface
  crrAt(s: number): number
  /** Review tool camera (?w3dview): the rig's look and no race camera */
  reviewView: boolean
  saddle: boolean
  groundY(x: number, z: number): number
  /** The stream's R0 cells live right now (the aerial's progress reads it before the stream ticks) */
  liveCoreNow(): number
  probeRoad(x: number, z: number): void
  /** The stats right after the stream ticked; the telemetry before the render */
  stats(f: EngineFrame): void
  telemetry(f: EngineFrame): void
  draws: { calls: number; tris: number; shadowCalls: number; shadowTris: number; postCalls: number }
  quality(): PostQuality
}

export interface RideGame {
  hooks: GameHooks<CameraTake>
  /** Once the frame is drawn: the opening's cost, the loader, the draw stats, the HUD */
  after(f: EngineFrame): void
}

export interface RouteCrowd {
  group: THREE.Group
  setOn(on: boolean): void
  isOn(): boolean
  count(): number
  setSeason(season: Season): void
  update(dt: number, s: number, speed: number, track: Track, halfAt: (s: number) => number, lean: number): void
  poses(): ReadonlyArray<{ x: number; z: number }>
  dispose(): void
}

export interface RouteActor {
  group: THREE.Group
  pose: Pose
  readonly lean: number
  gradeAt(s: number): number
  step(dt: number, ground: VehicleGround): boolean
  place(track: Track, dt: number, half: number, inTube?: boolean): void
  /** Optional diagnostics, sampled only by the development review tools. */
  cameraProbe?(): unknown
  updateCamera(camera: THREE.PerspectiveCamera, track: Track, dt: number, inTube: boolean, surface: number): void
  aimLamp(mount: THREE.Vector3, forward: THREE.Vector3): void
  seek(m: number): void
  setTrack(track: Track): void
  setCruise(speed: number | null): void
  setPower(w: number): void
  setCadence(rpm?: number): void
  setRider(profile: SpeedRider): void
  setCamera(mode: CameraMode): void
  look(dx: number, dy: number): void
  zoom(factor: number): void
  restart(): void
  game(context: RouteGameContext): RideGame
  dispose(): void
}

export interface RoutePlugin {
  createCrowd(scale: number, season: Season, track: Track, start: number): RouteCrowd
  createActor(scene: THREE.Scene, floor: (x: number, z: number) => number, scale: number,
    drawn: (x: number, z: number) => number, track: Track, start: number, roadY?: (x: number, z: number, expected: number) => number): RouteActor
}
