import type * as THREE from 'three'
import type { HudState, WorldOptions } from '../engine/route-contracts'
import type { EngineFrame, GameHooks, RideControl } from '../engine/engine'
import type { EngineStreamDeps } from '../engine/engine-stream'
import type { AttrSink } from '../engine/attr-sink'
import type { Pose, VehicleGround } from '../engine/vehicle'
import type { CellId } from '../v2/cells'
import type { LocalProjection } from '../shared/projection'
import type { ReadyCount, ReadyRule } from '../engine/ready-rule'
import type { CellStreamStats, PlanRings } from './cell-stream'

/** A host can supply its own movement, camera and streaming policy. */
export interface ControllerContext {
  origin: { px: Float64Array; pz: Float64Array; elevAt(s: number): number }
  start: Pose
  diet: boolean
  pop: boolean
  predict: boolean
  r0Near: boolean
  scene?: THREE.Object3D
  proj: LocalProjection
  camera: THREE.PerspectiveCamera
  canvas: HTMLCanvasElement
  rider: THREE.Object3D
  cells: { setRings(r: PlanRings): void; setRider(x: number, z: number, heading: number): void; setAhead(a: readonly CellId[] | null, r1?: readonly CellId[]): void; setLead(m: number): void }
  far: { setRider(x: number, z: number): void; statsNow(): { readonly horizon: boolean }; dem: { heightAt(x: number, z: number, zoom: number): number | null } }
  /** The live cells' DEM (NaN where none is held) */
  demAt(x: number, z: number): number
  ground: VehicleGround
  hud: HudState
  attr: AttrSink
  control: RideControl
  draws: { calls: number; tris: number }
  opts: Pick<WorldOptions, 'onLoad' | 'onReady' | 'onIntroDone'>
  /** The engine stream (made after this: read at the first frame) */
  stream(): { readonly ready: boolean; markReady(): void; readonly readyRule: ReadyRule; readonly readyCount: Readonly<ReadyCount> }
}

export interface SceneController {
  readonly policy: EngineStreamDeps<CellStreamStats>['policy']
  readonly pose: Pose
  readonly hooks: GameHooks<never>
  readonly prefetchR1?: number
  place(): void
  step(dt: number): boolean
  after(frame: EngineFrame): void
  dispose(): void
}

export type ControllerFactory = (context: ControllerContext) => SceneController
