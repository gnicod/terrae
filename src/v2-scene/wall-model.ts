import { expandRideModel } from '../shared-scene/ride-model'
import models from './wall-models.json'

/** Four metres of dressed stone on a bank or dry stone along a field.
 * Each call returns new geometry owned by the scene. */
export function roadsideWall(kind: 'bank' | 'field') {
  const geo = expandRideModel(kind, models[kind])
  // The regional model's white stones take the instance tint directly.
  // Bring the darker courses closer to that tint before a second coat of
  // local stone colour, leaving the lichen and recessed core untouched.
  const ink = geo.getAttribute('color')
  const pos = geo.getAttribute('position')
  const normal = geo.getAttribute('normal')
  for (let i = 0; i < ink.count; i++) {
    if (ink.getY(i) > ink.getX(i) || ink.getX(i) < .15) continue
    const foot = 1 - .28 * Math.max(0, .6 - pos.getY(i))
    const joint = 1 - .42 * Math.abs(normal.getX(i))
    const light = (.5 + .5 * ink.getX(i)) * foot * joint
    ink.setXYZ(i, light, light * .95, light * .83)
  }
  return geo
}
