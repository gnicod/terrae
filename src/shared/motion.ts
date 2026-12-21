// Shared motion switches for the 3D world (no three.js here, so the dev hook can import it cheaply).
// frozen: the review tool's paced mode holds every animation still so screenshots compare pixel for
// pixel. Reduced motion (the OS setting) is not a freeze: the water keeps a very slow drift.

export const MOTION = { frozen: false }

/** Water time speed: 1 normally, a slow drift under reduced motion, 0 when the review tool freezes the world */
export function waterTimeScale(reducedMotion: boolean): number {
  if (MOTION.frozen) return 0
  return reducedMotion ? 0.15 : 1
}
