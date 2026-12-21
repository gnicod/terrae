// World engine contracts, part 1 (E1): what moves through the world. The engine streams cells, aims the camera and
// lights the scene around a Pose; it never asks how that pose came about. A Vehicle turns input and ground into a
// pose: the bike on its route today (bike-vehicle.ts), a car, a runner, a boat or a free-flight camera later.
// Pure types, no three.js: the game layer and the tests use them without a scene.

import type { GroundQuery } from './ground-query'

/** A point in the session frame, metres (x east, y up, z south: lib/world3d/projection) */
export interface Vec3 {
  x: number
  y: number
  z: number
}

/**
 * Where the vehicle is and how it moves, in world metres. One object per vehicle, reused every frame (pose() returns
 * the same one). `s` and `speed` are the vehicle's own state and always current; the spatial fields are as of the
 * last pose() call (the frame loop calls it once a frame, after step).
 */
export interface Pose {
  pos: Vec3
  /** Direction of travel, radians: 0 = north (-z), clockwise (atan2(dx, -dz)) */
  heading: number
  /** m/s along the way */
  speed: number
  /** The vehicle's own forward on the ground (unit x, z): the body the rig draws, which may differ from `heading`'s span */
  fwd: { x: number; z: number }
  /** Nose-up angle of the body, radians */
  pitch: number
  /** Rise over run under the vehicle (0.08 = 8 %) */
  grade: number
  /** Metres along the vehicle's track (the game layer: HUD, race, ghosts, the stream lookahead); 0 off-track */
  s: number
}

/** What drives the vehicle this step (dt is a parameter of step, not an input) */
export interface VehicleInput {
  /** Rider or motor power, W */
  power: number
  /** 0 = off .. 1 = full brake */
  brake: number
  /** Reserved for vehicles that leave a track (-1 left .. 1 right); the bike follows its route and ignores it */
  steer: number
  /** A fixed speed, m/s (the review tool's and the harness's play(kph)); null rides on power */
  cruise: number | null
}

/**
 * The ground along a vehicle's track: the grade and the rolling resistance of the surface at metres s (the track's s,
 * TrackFollower's). A vehicle on a route reads these; the point query is ground-query.ts
 */
export interface TrackGround {
  gradeAt(s: number): number
  crrAt(s: number): number
}

/**
 * The ground a vehicle's step is handed (E4): the point query over the live cells (heightAt / roadAt / surfaceAt /
 * waterAt) and the ground along its track. The bike reads only the track part (its step takes a TrackGround)
 */
export interface VehicleGround extends GroundQuery, TrackGround {}

export interface Vehicle {
  /** Advance by dt seconds (game time: the time scale is already in) */
  step(dt: number, input: VehicleInput, ground: VehicleGround): void
  /** The pose now (the same object every call) */
  pose(): Pose
}

/** A pose at the origin, standing (the vehicles' starting object) */
export function restPose(s = 0): Pose {
  return { pos: { x: 0, y: 0, z: 0 }, heading: 0, speed: 0, fwd: { x: 1, z: 0 }, pitch: 0, grade: 0, s }
}

/** Input that rides on power with nothing else pressed */
export function idleInput(power: number): VehicleInput {
  return { power, brake: 0, steer: 0, cruise: null }
}
