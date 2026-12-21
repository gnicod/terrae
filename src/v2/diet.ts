// World v2 S2 triangle diet: one dev switch for the whole job. ?w3ddiet=off (needs w3ddev or a dev build) returns today's
// caps (one 405k / 440k pair for every tier), today's shadow casters, today's line kinds in the far band and today's single
// index set for the terrain. The same helper is read by the budget, the shadow caster rule, the line planner and the cell builder.
import { engineDebug } from '../engine/debug'

export function dietOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3ddiet') === 'off' && (dev || q.has('w3ddev'))
}

export function dietOff(): boolean {
  return engineDebug().dietOff
}

/** Dev only: ?w3ddiet=nocaps keeps today's caps and the rest of the diet (casters, far lines), to isolate the caps' effect */
export function dietCapsOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3ddiet') === 'nocaps' && (dev || q.has('w3ddev'))
}
export function dietCapsOff(): boolean {
  return engineDebug().dietCapsOff
}

/**
 * S2b: ?w3dpop=off (needs w3ddev or a dev build) returns today's planning (a cell planned rich and cut after calibration, the near
 * floor outside the pool) and today's terrain grid (40 m over the whole R0 cell, 80 m over R1). One switch for the job
 */
export function popOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dpop') === 'off' && (dev || q.has('w3ddev'))
}
export function popOff(): boolean {
  return engineDebug().popOff
}
