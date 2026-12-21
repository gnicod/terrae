// Baked ambient shading on the terrain: one float per vertex (aAO, 1 = open), computed while
// the chunk builds (in slices) and multiplied into the ground colour in the shader, so it
// survives a season repaint and costs nothing at runtime.
//   valleys: ground lower than the ring around it at 30 m darkens (the creases read)
//   under trees: a soft pool under each crown
//   around houses: contact shade at the walls
// Pure, but for the geometry attribute and the material hook.

import * as THREE from 'three'
import { pause, type Steps } from '../shared/steps'

export interface TerrainAO {
  ao: Float32Array
  attr: THREE.BufferAttribute
  positions: ArrayLike<number>
}

/** The attribute on a terrain geometry, open everywhere */
export function addTerrainAO(g: THREE.BufferGeometry, positions: ArrayLike<number>): TerrainAO {
  const ao = new Float32Array(positions.length / 3).fill(1)
  const attr = new THREE.BufferAttribute(ao, 1)
  g.setAttribute('aAO', attr)
  return { ao, attr, positions }
}

/** Valleys: a vertex below the mean of four ground samples 30 m around it */
export function* valleyAOSteps(t: TerrainAO, groundY: (x: number, z: number) => number, r = 30, stride = 3000): Steps<void> {
  const p = t.positions
  for (let i = 0; i < t.ao.length; i++) {
    if (pause(i, stride)) yield
    const x = p[3 * i]
    const y = p[3 * i + 1]
    const z = p[3 * i + 2]
    const ring = (groundY(x + r, z) + groundY(x - r, z) + groundY(x, z + r) + groundY(x, z - r)) / 4
    const d = ring - y
    if (d > 0) t.ao[i] *= 1 - 0.46 * Math.min(1, d / 10)
  }
  t.attr.needsUpdate = true
}

/** Pools of shade under crowns and at walls: discs (x, z, outerRadius, depth 0..1, optional innerRadius for exterior wall skirts) */
export function* discAOSteps(t: TerrainAO, discs: ReadonlyArray<readonly [number, number, number, number] | readonly [number, number, number, number, number]>): Steps<void> {
  if (!discs.length) return
  const p = t.positions
  // Vertices bucketed by 12 m cells
  const cell = 12
  const buckets = new Map<number, number[]>()
  const key = (cx: number, cz: number) => (cx + 50000) * 100000 + (cz + 50000)
  for (let i = 0; i < t.ao.length; i++) {
    if (pause(i, 8000)) yield
    const k = key(Math.floor(p[3 * i] / cell), Math.floor(p[3 * i + 2] / cell))
    let b = buckets.get(k)
    if (!b) buckets.set(k, (b = []))
    b.push(i)
  }
  for (let n = 0; n < discs.length; n++) {
    if (pause(n, 400)) yield
    const [x, z, r, depth, innerR = 0] = discs[n]
    const span = Math.max(1e-3, r - innerR)
    const c0 = Math.floor((x - r) / cell)
    const c1 = Math.floor((x + r) / cell)
    const d0 = Math.floor((z - r) / cell)
    const d1 = Math.floor((z + r) / cell)
    for (let cx = c0; cx <= c1; cx++) {
      for (let cz = d0; cz <= d1; cz++) {
        const b = buckets.get(key(cx, cz))
        if (!b) continue
        for (const i of b) {
          const d = Math.hypot(p[3 * i] - x, p[3 * i + 2] - z)
          if (d >= r) continue
          const f = 1 - Math.max(0, d - innerR) / span
          t.ao[i] *= 1 - depth * f * f
        }
      }
    }
  }
  t.attr.needsUpdate = true
}

/** Darken the light by the baked shade (the geometry must carry aAO) */
export function withBakedAO<M extends THREE.Material>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'attribute float aAO;\nvarying float vAO;\n' + sh.vertexShader.replace('#include <fog_vertex>', '#include <fog_vertex>\nvAO = aAO;')
    // On the light, after the ground colour (land cover, road paint) is set: the sky light the most
    sh.fragmentShader = 'varying float vAO;\n' + sh.fragmentShader.replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.indirectDiffuse *= vAO;\nreflectedLight.directDiffuse *= mix(1.0, vAO, 0.72);')
  }
  m.customProgramCacheKey = () => prevKey + '|ao'
  return m
}
