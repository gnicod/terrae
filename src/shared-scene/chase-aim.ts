import type { Vector3 } from 'three'

export const CHASE_BACK_M = 5.1
export const CHASE_UP_M = 2.18

export function chaseFov(speed: number) {
  return 52 + Math.max(0, Math.min(1, (speed * 3.6 - 20) / 25)) * 6
}

// Aim from the actual damped eye so bends and changes of FOV never push the bike sideways.
export function aimChase(eye: Vector3, rider: Vector3, fov: number, target: Vector3) {
  const dx = rider.x - eye.x
  const dz = rider.z - eye.z
  const distance = Math.hypot(dx, dz)
  if (distance < 0.01) return target.copy(rider)
  const pitch = Math.atan2(rider.y + 0.95 - eye.y, distance) + Math.atan(0.38 * Math.tan(fov * Math.PI / 360))
  return target.set(eye.x + 3 * dx, eye.y + 3 * distance * Math.tan(pitch), eye.z + 3 * dz)
}
