// The world engine's frame (E3). One tick a frame runs the world around a vehicle in a fixed order: the stream decides
// (lookahead and hold), the vehicle steps unless the hold stops it, the rider and the camera are placed, the world moves
// (shader clocks, the live set's cars, trains and crossings, ambient life, the biome's air, the sky), the cell stream
// builds under its budget, the near detail, cover and far rings follow, the live set is counted, the tree and facade LODs
// and the triangle ledger run on their clocks, then the look and the post pass draw it.
//
// The engine owns that order and the stream's bookkeeping (engine-stream.ts) and the live set's consumers
// (engine-live.ts). It does not know the race, the HUD, the opening or the telemetry: the game (components/world-v2/
// ride-game.ts) gets the frame at four named moments of the tick (`GameHooks`), because what it does there was always
// interleaved with the world: the race's camera take lands right after place() and before the world reads the camera
// (cars, trains, sky, LODs); the opening and the road probe follow the take; the per-frame stats read the stream right
// after it ticked and before the LOD pass and the ledger move their numbers; the slow telemetry reads the ledger right
// after it ran and before the render. The rest of the game (the loader, the HUD) runs after the tick on the EngineFrame.
// Hooks rather than a two-phase tick: a two-phase split would cut the order in one place, and the old loop needs four.
//
// E5: the tick also meters its own CPU body (from the tick's start to the clock read right before the render, less the
// time the cell stream spent building) and hands it to the stream, whose budget takes the time the frame has left
// (stream-budget.ts). The GPU side of the frame is not in it (O2's governor reads rawMs for that).
//
// Pure TS: three.js objects come in through `deps` as callbacks. One EngineFrame per engine, rewritten every tick.

import type { Pose } from './vehicle'
import type { HoldDecision } from './stream-hold'

/** Slowest frame the vehicle integrates in one step, s (a background tab does not teleport the rider) */
export const MAX_DT_S = 0.1
/** The look sweep (new far sets, cars, race props into the look) runs this often, ms */
export const LOOK_SWEEP_MS = 500
/** The slow LOD pass (trees, cover, Epic tufts, facades), ms */
export const LOD_EVERY_MS = 100
/** The ground cover LOD within the LOD pass, ms */
export const COVER_EVERY_MS = 200
/** The triangle ledger's calibration, re-plan and heals, ms */
export const LEDGER_EVERY_MS = 250

/** The ride's switches the engine reads (the game and the handle write them) */
export interface RideControl {
  paused: boolean
  finished: boolean
  /** The review tool's boost: the big stream budget, no hold */
  boost: boolean
  /** Time scale */
  k: number
  /** A time trial countdown runs: no hold */
  countdown: boolean
}

/** What one tick hands the game. One object per engine, rewritten every tick */
export interface EngineFrame {
  /** The frame's clock (rAF time), ms */
  t: number
  /** The step, s (clamped to MAX_DT_S; 0 on the first frame) */
  dt: number
  /** Time since the last frame, ms (16 on the first) */
  rawMs: number
  /** The vehicle's pose after this frame's place() */
  pose: Pose
  /** The hold's decision this frame (StreamHold.decision) */
  hold: HoldDecision
  /** The rider's 3x3 stood once (the stream's own flag; the ramp and the wide prefetch follow it) */
  loaded: boolean
  /** The game said the ride is ready (the loader) */
  ready: boolean
  /** Bumped when a cell went live, was freed or attached its late extras */
  liveVersion: number
  /** The live set changed since the last count: the built triangles were counted again this frame */
  liveChanged: boolean
  /** The stream's cell counts as of this frame's read (after cells.tick) */
  liveCore: number
  building: number
  /** The 250 ms ledger tick ran this frame */
  ledgerTick: boolean
  /** The game's say on the draw: false = skip this frame's render (a throttled aerial), the post pass's focus */
  drawFrame: boolean
  drawFocus: number
  /** Clock read right before the render (the opening meters the aerial frame's cost from it) */
  drawAt: number
  /** E5: this frame's main-thread body up to the render, less the stream's build time, ms (the fixed body when it is pinned) */
  bodyMs: number
}

/** The game's moments inside the tick, in the order the engine calls them */
export interface GameHooks<Take> {
  /** After place(): the race moves; returns the camera take (null = none; undefined = no race: nothing applied or restored) */
  placed(f: EngineFrame): Take | null | undefined
  /** After the take: the opening poses the camera (sets drawFrame / drawFocus), the road probe */
  framed(f: EngineFrame): void
  /** After the stream ticked and the live set was counted: the per-frame stats (and the burst when liveChanged) */
  streamed(f: EngineFrame): void
  /** After the LOD pass and the ledger, before the look and the render: the slow telemetry */
  beforeRender(f: EngineFrame): void
}

/** The engine's view of the cell stream's part of a frame (engine-stream.ts) */
export interface EngineStreamTick {
  readonly loaded: boolean
  readonly ready: boolean
  /** The frame time average */
  noteFrame(rawMs: number): void
  /** E5: the frame's CPU body without the stream's own build time (the stream's budget reads its EMA next frame) */
  noteBody(bodyMs: number): void
  /** The ms the last cells.tick spent */
  readonly spentMs: number
  /** The body as the stream holds it: the last noted (or the pinned one), ms */
  readonly bodyLastMs: number
  /** policy.look, the hold, the roads re-ask (a route to ride) */
  look(t: number): HoldDecision
  /** No route: the fixed budget */
  idle(t: number): HoldDecision
  /** cells.tick under the frame's budget, the loaded flip, the edge ledger, the entered-cold ledger, the prefetch, the stats read */
  tick(t: number, hd: HoldDecision, f: EngineFrame): void
  /** E7a: the loader waits on the far rings' first horizon: the far build is not starved by the stream meanwhile (the ride: never) */
  readonly farFirst?: boolean
}

/** The live set's consumers (engine-live.ts) */
export interface EngineLiveTick {
  /** Cars' lanes, rails and crossings when the live set changed */
  consume(liveVersion: number): void
  /** Count the built triangles when the live set changed; true when it counted */
  count(liveVersion: number): boolean
  /** The 100 ms LOD pass */
  lod(t: number): void
  /** The 250 ms triangle ledger (calibration, re-plan, heals); true when it ran */
  ledger(t: number): boolean
}

export interface EngineDeps<Take> {
  control: RideControl
  /** The vehicle's pose object (the same every frame) */
  pose: Pose
  /** The track the vehicle rides now: metres and samples */
  route(): { total: number; n: number }
  /** Step the vehicle by game time (dt * k) and spin the rig; true when the vehicle reached the end */
  ride(sdt: number): boolean
  /** The route overlay near the rider (matching, heights) */
  overlay(t: number): void
  /** The pose, the rider rig, the camera, the stream's focus */
  place(dt: number): void
  /** The race's camera take onto the camera, and back to the ride camera when it ends */
  camera: { take(take: Take): void; restore(): void }
  stream: EngineStreamTick
  live: EngineLiveTick
  /** The world's own motion this frame, in this order */
  world: {
    clocks(dt: number): void
    life(dt: number): void
    air(dt: number): void
    sky(dt: number): void
  }
  /** Repaint, late extras, R1 cover, ground detail, far rings (busy: the stream is building; farFirst: the loader waits on the horizon) */
  detail(t: number, busy: boolean, farFirst: boolean): void
  /** The look sweep on its clock and the quality governor */
  look(t: number, rawMs: number): void
  /** Draw the frame; returns the clock read right before the draw */
  render(f: EngineFrame): number
  /** The live set's version now (cells went live / were freed) */
  liveVersion(): number
  hooks: GameHooks<Take>
  /** E5: the clock the body is metered on (performance.now), null when the body is pinned (?w3dbody, the harness): no read */
  bodyClock: (() => number) | null
}

export interface WorldEngine {
  /** One frame at rAF time t; the returned frame is the engine's one object */
  tick(t: number): EngineFrame
  readonly frame: EngineFrame
  dispose(): void
}

export function createWorldEngine<Take>(deps: EngineDeps<Take>): WorldEngine {
  const { control: c, stream, live, world, hooks } = deps
  let last = 0
  let taken = false
  let disposed = false
  const f: EngineFrame = {
    t: 0, dt: 0, rawMs: 16, pose: deps.pose, hold: undefined as unknown as HoldDecision, loaded: false, ready: false, liveVersion: 0, liveChanged: false,
    liveCore: 0, building: 0, ledgerTick: false, drawFrame: true, drawFocus: 0, drawAt: 0, bodyMs: 0,
  }
  const { bodyClock } = deps
  const tick = (t: number): EngineFrame => {
    if (disposed) return f
    const b0 = bodyClock ? bodyClock() : 0
    const rawMs = last ? t - last : 16
    const dt = last ? Math.min(MAX_DT_S, rawMs / 1000) : 0
    last = t
    f.t = t
    f.dt = dt
    f.rawMs = rawMs
    const route = deps.route()
    const rides = route.total > 0 && route.n >= 2
    stream.noteFrame(rawMs)
    // E2: the lookahead before the step (the hold reads it), the focus after it (in place)
    const hd = rides ? stream.look(t) : stream.idle(t)
    f.hold = hd
    if (!c.paused && !c.finished && !hd.holding && rides) {
      if (deps.ride(dt * c.k)) c.finished = true
    }
    deps.overlay(t)
    deps.place(dt)
    // The race's camera take is the camera the world reads this frame (cars, trains, sky, LODs) and the opening swoops to
    const take = hooks.placed(f)
    if (take) {
      deps.camera.take(take)
      taken = true
    } else if (take === null && taken) {
      taken = false
      deps.camera.restore()
    }
    f.drawFrame = true
    f.drawFocus = 0
    hooks.framed(f)
    world.clocks(dt)
    f.liveVersion = deps.liveVersion()
    live.consume(f.liveVersion)
    world.life(dt)
    world.air(dt)
    world.sky(dt)
    stream.tick(t, hd, f)
    f.loaded = stream.loaded
    f.ready = stream.ready
    deps.detail(t, f.building > 0 && !stream.farFirst, stream.farFirst === true)
    f.liveVersion = deps.liveVersion()
    f.liveChanged = live.count(f.liveVersion)
    hooks.streamed(f)
    live.lod(t)
    f.ledgerTick = live.ledger(t)
    hooks.beforeRender(f)
    deps.look(t, rawMs)
    f.drawAt = deps.render(f)
    if (bodyClock) stream.noteBody(f.drawAt - b0 - stream.spentMs)
    f.bodyMs = stream.bodyLastMs
    return f
  }
  return {
    tick,
    frame: f,
    dispose: () => {
      disposed = true
    },
  }
}
