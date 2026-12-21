import * as THREE from 'three'
import { approach, type SkyKind } from '../shared/world-weather'

// x = atmospheric moisture inferred from visibility and precipitation,
// y = low sunlight in the valleys, z = rain front, w = remaining daylight.
// All terrain and sky materials read the same moving field.
export const RANGE_WEATHER = {
  rangeState: { value: new THREE.Vector4(0, 0, 0, 1) },
  rangeDrift: { value: new THREE.Vector2() },
}

export function updateRangeWeather(dt: number, sky: SkyKind | undefined, haze: number, cloud: number,
  sunY: number, night: number, wind: THREE.Vector2, strength: number, snap: boolean) {
  const { rangeState: { value: state }, rangeDrift: { value: drift } } = RANGE_WEATHER
  const rain = sky === 'rain' ? .74 : sky === 'storm' ? 1 : 0
  const mist = Math.max(sky === 'fog' ? 1 : 0, rain * .85, Math.min(1, haze + cloud * .2))
  const day = 1 - night
  const low = (1 - THREE.MathUtils.smoothstep(sunY, .08, .5)) * day
  state.set(snap ? mist : approach(state.x, mist, dt, 8, 24), low,
    snap ? rain : approach(state.z, rain, dt, 10, 20), day)
  if (snap) drift.set(0, 0)
  else drift.addScaledVector(wind, strength * 5.2 * dt)
}

// Sample the same moving weather front as the mountain shader at the bicycle.
export function localShower(x: number, z: number, drift: THREE.Vector2) {
  const u = (x - drift.x) * .00053, v = (z - drift.y) * .00053
  const ridge = (n: number) => Math.abs(n - Math.floor(n) - .5)
  return THREE.MathUtils.smoothstep(ridge(u + v * .43) + .39 * ridge(v - u * .32), .1, .45)
}

// Vertex work only. The same kilometre-scale folds cross distant tiles,
// without a transparent rain mesh or per-pixel noise on the mountains.
export const FRONT_GLSL = `
uniform vec4 rangeState;
uniform vec2 rangeDrift;
float rainBank(vec2 point) {
  vec2 p = (point - rangeDrift) * .00053;
  vec2 ribs = abs(fract(vec2(p.x + p.y*.43, p.y - p.x*.32)) - .5);
  return smoothstep(.1,.45,ribs.x + .39*ribs.y);
}
`
