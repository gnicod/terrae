import * as THREE from 'three'
import { models } from './model-library'

export { models }

export function isRideModel(name: string): name is keyof typeof models {
  return Object.hasOwn(models, name)
}

/** Blender exports shared vertices and triangle material indices. Expand once
 * per species to keep sharp normals and the tree shader's crown attribute. */
export function rideModel(name: keyof typeof models) {
  return expandRideModel(name, models[name])
}

export function expandRideModel(name: string, source: typeof models[keyof typeof models]) {
  const { p, f, c } = source
  // Blender vertex groups carry rigid joints and full panes through the
  // triangle expansion. Leave all other models' buffers untouched.
  const part = 'parts' in source ? new Float32Array(p.length / 3) : null
  if (part && 'parts' in source) {
    let bay = 0
    for (const [label, start, end] of source.parts) {
      const id = label === 'pane' ? ++bay : label === 'lamp' ? 100 : label === 'head' ? -1 : label === 'tail' ? -2 : -3
      part.fill(id, Number(start), Number(end))
    }
  }
  const expanded = part ? new Float32Array(f.length / 4 * 3) : null
  const inks = c.map((hex) => new THREE.Color('#' + hex))
  const positions: number[] = []
  const colours: number[] = []
  const crown: number[] = []
  for (let i = 0; i < f.length; i += 4) {
    const ink = inks[f[i + 3]]
    for (let j = 0; j < 3; j++) {
      const k = f[i + j] * 3
      if (expanded && part) expanded[i / 4 * 3 + j] = part[f[i + j]]
      positions.push(p[k], p[k + 1], p[k + 2])
      colours.push(ink.r, ink.g, ink.b)
      crown.push(ink.g === 1 ? 1 : 0)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3))
  geo.setAttribute('aCrown', new THREE.Float32BufferAttribute(crown, 1))
  if (expanded) geo.setAttribute('aPart', new THREE.BufferAttribute(expanded, 1))
  geo.computeVertexNormals()
  // The paired upper and lower faces of a whorl otherwise cancel
  // the sky light. Bend needle normals towards the sky while leaving
  // bark and silhouette alone. Apply this before the live tree rescale.
  if (name === 'spruce' || name === 'jura-spruce' || name === 'jura-spruce-far' ||
      name === 'fir' || name === 'fir-far' || name === 'silver-fir' || name === 'larch' || name === 'wind-larch') {
    const n = geo.getAttribute('normal')
    const v = new THREE.Vector3()
    for (let i = 0; i < n.count; i++) {
      if (!crown[i]) continue
      v.fromBufferAttribute(n, i)
      v.y = .58 * v.y + .54
      v.normalize()
      n.setXYZ(i, v.x, v.y, v.z)
    }
  }
  // Flower heads and grass tips face the sky. Bias their
  // lighting upward so the two sides don't alternate between pink and navy.
  if (name === 'retama' || name === 'lavandin' || name === 'lavandin-far' || name === 'spinifex' || name === 'spinifex-far') {
    const n = geo.getAttribute('normal')
    const v = new THREE.Vector3()
    for (let i = 0; i < n.count; i++) {
      v.fromBufferAttribute(n, i)
      v.y += 1.65
      v.normalize()
      n.setXYZ(i, v.x, v.y, v.z)
    }
  }
  return geo
}
