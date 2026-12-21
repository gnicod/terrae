// Free look in the 3D world (founder request): the rider drags to orbit the camera around the
// rider and pinches or wheels to zoom; after a few quiet seconds the camera eases back to the
// normal chase or drone view. Pure maths: the scene feeds it input and asks for the camera.

export interface Vec3 {
  x: number
  y: number
  z: number
}

export interface LookState {
  /** Orbit offset around the rider, radians (any value: yaw is a full circle) */
  yaw: number
  /** Elevation offset, radians (the result is clamped, see orbit) */
  pitch: number
  /** Boom length factor, 1 = the normal view */
  zoom: number
  /** 1 = the full look offset, 0 = the normal view; eases down on the return */
  blend: number
  /** Last input, ms (any clock, as long as tick gets the same) */
  lastInput: number
  /**
   * How much the camera aims at the rider rather than the normal view's target (0..1). A look
   * starts from the aim the camera has and turns onto the rider over LOOK_AIM_MS
   */
  aim: number
  aimFrom: number
  aimAt: number
}

/** Quiet time before the camera goes back */
export const LOOK_COOLDOWN_MS = 3000
/** How long the way back takes */
export const LOOK_RETURN_MS = 1000
/** How long the aim takes to turn onto the rider when a look starts */
export const LOOK_AIM_MS = 500
/** Radians per pixel of drag (a full turn is about one and a half phone widths) */
export const LOOK_RAD_PER_PX = 0.012
export const ZOOM_MIN = 0.45
export const ZOOM_MAX = 2.5
/** Elevation of the camera seen from the rider: never under the horizon by much, never over the top */
export const ELEV_MIN = (-4 * Math.PI) / 180
export const ELEV_MAX = (80 * Math.PI) / 180

export function idleLook(): LookState {
  return { yaw: 0, pitch: 0, zoom: 1, blend: 0, lastInput: -Infinity, aim: 1, aimFrom: 1, aimAt: -Infinity }
}

export function isLooking(s: LookState): boolean {
  return s.blend > 0
}

/**
 * Take over from wherever the camera is now: a drag during the way back continues from the
 * blended offsets, so nothing jumps
 */
function grab(s: LookState, now: number): LookState {
  if (s.blend >= 1) return { ...s, lastInput: now }
  // The aim the camera has now (blend x aim) becomes the start of a new turn onto the rider
  const aim = s.aim * s.blend
  return { yaw: s.yaw * s.blend, pitch: s.pitch * s.blend, zoom: 1 + (s.zoom - 1) * s.blend, blend: 1, lastInput: now, aim, aimFrom: aim, aimAt: now }
}

export function lookDrag(s: LookState, dxPx: number, dyPx: number, now: number): LookState {
  const g = grab(s, now)
  // Drag right turns the view right (the camera orbits left); drag up looks from higher
  return { ...g, yaw: g.yaw - dxPx * LOOK_RAD_PER_PX, pitch: g.pitch + dyPx * LOOK_RAD_PER_PX }
}

export function lookZoom(s: LookState, factor: number, now: number): LookState {
  const g = grab(s, now)
  return { ...g, zoom: Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, g.zoom * factor)) }
}

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

/**
 * The way back: after LOOK_COOLDOWN_MS without input, the blend eases from 1 to 0 over
 * LOOK_RETURN_MS (instant with reduced motion). Back at 0 the offsets reset
 */
export function lookTick(s: LookState, now: number, reducedMotion = false): LookState {
  if (s.blend <= 0) return s
  const aim = s.aim >= 1 ? 1 : reducedMotion ? 1 : s.aimFrom + (1 - s.aimFrom) * easeInOut(Math.max(0, Math.min(1, (now - s.aimAt) / LOOK_AIM_MS)))
  const quiet = now - s.lastInput - LOOK_COOLDOWN_MS
  if (quiet <= 0) return s.blend === 1 && aim === s.aim ? s : { ...s, blend: 1, aim }
  if (reducedMotion || quiet >= LOOK_RETURN_MS) return idleLook()
  return { ...s, aim, blend: 1 - easeInOut(quiet / LOOK_RETURN_MS) }
}

/**
 * The camera with the look applied: the normal camera position orbited around `pivot` (the
 * rider) by yaw and pitch, the boom scaled by zoom, the look target moved from the normal one
 * to the rider as the aim turns; all weighted by blend. The elevation stays within ELEV_MIN..ELEV_MAX
 */
export function orbit(pivot: Vec3, normalPos: Vec3, normalLook: Vec3, s: LookState): { pos: Vec3; look: Vec3 } {
  const b = Math.max(0, Math.min(1, s.blend))
  if (b === 0) return { pos: { ...normalPos }, look: { ...normalLook } }
  const dx = normalPos.x - pivot.x
  const dy = normalPos.y - pivot.y
  const dz = normalPos.z - pivot.z
  const flat = Math.hypot(dx, dz)
  const r = Math.hypot(flat, dy) || 1
  const az = Math.atan2(dz, dx) + s.yaw * b
  const el0 = Math.atan2(dy, flat)
  const el = Math.max(ELEV_MIN, Math.min(ELEV_MAX, el0 + s.pitch * b))
  const rr = r * (1 + (s.zoom - 1) * b)
  const pos = { x: pivot.x + Math.cos(az) * Math.cos(el) * rr, y: pivot.y + Math.sin(el) * rr, z: pivot.z + Math.sin(az) * Math.cos(el) * rr }
  // The aim turns from the normal target onto the rider (aim), weighted by the blend
  const a = b * Math.max(0, Math.min(1, s.aim))
  const look = { x: normalLook.x + (pivot.x - normalLook.x) * a, y: normalLook.y + (pivot.y - normalLook.y) * a, z: normalLook.z + (pivot.z - normalLook.z) * a }
  return { pos, look }
}
