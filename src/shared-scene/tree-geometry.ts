// One chunky faceted low-poly geometry per tree species (the reference's look: flat-shaded
// facets, no textures). Each vertex carries `aCrown`:
//   1  crown: tinted by the instance colour, folds away when the tree stands bare
//   0  trunk: keeps its bark colour
//  -1  limbs and twigs: folded away in leaf, shown (tinted with the season's twig colour) when bare
// so winter shows a branching silhouette instead of a shrunken crown, repainted live (aBare).
// Heights at scale 1 match SPECIES in lib/world3d/trees.ts.

import * as THREE from 'three'
import { rideModel } from './ride-model'
import { CONE_CROWNS, SPECIES, type Species } from '../shared/trees'

type Part = [THREE.BufferGeometry, THREE.Matrix4, string | null, -1 | 0 | 1]

const UP = new THREE.Vector3(0, 1, 0)

/** Place at x, y, z with a per-axis scale and optional yaw / tilt so no two foliage clusters share axis-aligned facets */
const T = (x: number, y: number, z: number, sx = 1, sy = 1, sz = sx) => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(sx, sy, sz))
const TR = (x: number, y: number, z: number, ry: number, sx = 1, sy = 1, sz = sx, rz = 0, rx = 0) =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(sx, sy, sz))

/** A sculpted gouache conifer bough tier: scalloped alpine bough tips around the skirt so tiers catch light without muddy undersides */
function boughTier(r: number, h: number, s = 8): THREE.BufferGeometry {
  const apexY = h * 0.5
  const baseY = -h * 0.5
  const pos = new Float32Array(s * 9)
  let o = 0
  const ring = (i: number): [number, number, number] => {
    const k = ((i % s) + s) % s
    const a = (k / s) * Math.PI * 2
    const tip = k % 2 === 0
    const rr = r * (tip ? 1.07 : 0.88)
    const yy = baseY + (tip ? -h * 0.05 : h * 0.09)
    return [Math.cos(a) * rr, yy, Math.sin(a) * rr]
  }
  for (let i = 0; i < s; i++) {
    const p0 = ring(i)
    const p1 = ring(i + 1)
    // Increasing angle in (cos a, sin a) runs +x -> +z (clockwise from +y), so (p1, p0, apex) winds outward & upward
    pos[o++] = p1[0]; pos[o++] = p1[1]; pos[o++] = p1[2]
    pos[o++] = p0[0]; pos[o++] = p0[1]; pos[o++] = p0[2]
    pos[o++] = 0; pos[o++] = apexY; pos[o++] = 0
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  return out
}

/** A tapered prism from a to b (a faceted limb), r0 at a, r1 at b */
function limb(a: [number, number, number], b: [number, number, number], r0: number, r1: number, sides = 3): [THREE.BufferGeometry, THREE.Matrix4] {
  const A = new THREE.Vector3(...a)
  const d = new THREE.Vector3(...b).sub(A)
  const len = d.length()
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1, true)
  g.translate(0, len / 2, 0)
  const m = new THREE.Matrix4().compose(A, new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()), new THREE.Vector3(1, 1, 1))
  return [g, m]
}

/** Limbs fanning out of a trunk top: `n` main limbs, each with one fork */
function crownLimbs(base: number, n: number, reach: number, rise: number, r0: number, phase = 0.4, fork = true): Part[] {
  const out: Part[] = []
  for (let i = 0; i < n; i++) {
    // Uneven on purpose: limbs of different reach, rise and spacing read as a tree, not a candelabra
    const j = Math.abs(Math.sin(i * 12.9898 + phase * 78.233)) % 1
    const a = phase + ((i + (j - 0.5) * 0.5) / n) * Math.PI * 2
    const re = reach * (0.7 + 0.55 * j)
    const b0 = base - 0.6 * ((i + 1) % 2) * j
    const tip: [number, number, number] = [Math.cos(a) * re, b0 + rise * (0.75 + 0.5 * (1 - j)), Math.sin(a) * re]
    out.push([...limb([0, b0, 0], tip, r0, r0 * 0.35), null, -1])
    if (!fork) continue
    // A fork part way out, turning up and sideways
    const f = 0.5 + 0.2 * j
    const mid: [number, number, number] = [tip[0] * f, b0 + (tip[1] - b0) * f, tip[2] * f]
    const b = a + (i % 2 ? 0.8 : -0.8)
    out.push([...limb(mid, [mid[0] + Math.cos(b) * re * 0.45, mid[1] + rise * 0.5, mid[2] + Math.sin(b) * re * 0.45], r0 * 0.4, r0 * 0.15), null, -1])
    // A second, shorter fork further out on the other side, then a small twig spray at the tip:
    // the bare winter crown reads as a real branching tree, still a handful of 3-sided prisms
    const f2 = 0.78
    const mid2: [number, number, number] = [tip[0] * f2, b0 + (tip[1] - b0) * f2, tip[2] * f2]
    const b2 = a - (i % 2 ? 0.7 : -0.7)
    out.push([...limb(mid2, [mid2[0] + Math.cos(b2) * re * 0.3, mid2[1] + rise * 0.32, mid2[2] + Math.sin(b2) * re * 0.3], r0 * 0.28, r0 * 0.1), null, -1])
    for (const t of [-0.6, 0.55]) {
      const bt = a + t
      out.push([...limb(tip, [tip[0] + Math.cos(bt) * re * 0.22, tip[1] + rise * (0.18 + 0.1 * j), tip[2] + Math.sin(bt) * re * 0.22], r0 * 0.14, r0 * 0.05), null, -1])
    }
  }
  return out
}

const BARK = '#6b4a33'
const BARK_DARK = '#5a3e2c'
const BARK_PINE_TOP = '#9c5a37'
const BARK_GREY = '#8f8a80'
const BARK_OLIVE = '#7d7466'
const BARK_CORK = '#9a4f2a'
const BARK_PALM = '#8a6a4a'
const BARK_DATES = '#b5792a'
const BARK_WHITE = '#e6e1d6'
const BARK_BAOBAB = '#9a8478'

/** Palm fronds: `n` gracefully arched 3-segment leaves radiating in two whorls from the crownshaft */
function fronds(top: [number, number, number], n: number, len: number, droop: number, r0: number, phase = 0): Part[] {
  const out: Part[] = []
  for (let i = 0; i < n; i++) {
    const upper = i % 3 === 0
    const a = phase + (i / n) * Math.PI * 2 + (upper ? 0.14 : 0)
    const j = Math.abs(Math.sin(i * 7.31 + phase)) % 1
    const l = len * (upper ? 0.78 + 0.22 * j : 0.9 + 0.28 * j)
    const rise = upper ? 0.88 : 0.48
    const dr = droop * (upper ? 0.35 + 0.35 * j : 0.75 + 0.55 * j)
    const p1: [number, number, number] = [top[0] + Math.cos(a) * l * 0.36, top[1] + rise, top[2] + Math.sin(a) * l * 0.36]
    const p2: [number, number, number] = [top[0] + Math.cos(a) * l * 0.72, top[1] + rise * 0.35 - dr * 0.28, top[2] + Math.sin(a) * l * 0.72]
    const tip: [number, number, number] = [top[0] + Math.cos(a) * l, top[1] - dr, top[2] + Math.sin(a) * l]
    out.push([...limb(top, p1, r0 * 0.52, r0 * 0.95, 3), null, 1])
    out.push([...limb(p1, p2, r0 * 0.95, r0 * 0.62, 3), null, 1])
    out.push([...limb(p2, tip, r0 * 0.62, r0 * 0.12, 3), null, 1])
  }
  return out
}

function parts(sp: Species): Part[] {
  const ico = (r: number) => new THREE.IcosahedronGeometry(r, 0)
  const dod = (r: number) => new THREE.DodecahedronGeometry(r, 0)
  const cone = (r: number, h: number, s = 6) => new THREE.ConeGeometry(r, h, s, 1, true)
  const cyl = (r1: number, r0: number, h: number, s = 5) => new THREE.CylinderGeometry(r1, r0, h, s, 1, true)
  switch (sp) {
    case 'spruce':
      // Layered alpine spruce: rotated scalloped bough skirts and a crisp spire tip
      return [
        [cyl(0.24, 0.42, 2.3, 6), T(0, 1.15, 0), BARK, 0],
        [boughTier(2.45, 3.8, 8), TR(0, 3.6, 0, 0.0, 1, 1, 1, 0.02), null, 1],
        [boughTier(2.02, 3.5, 8), TR(0.04, 5.5, -0.03, 0.42, 1, 1, 1, -0.02), null, 1],
        [boughTier(1.52, 3.1, 8), TR(-0.03, 7.3, 0.04, 0.85, 1, 1, 1, 0.02), null, 1],
        [boughTier(1.02, 2.7, 6), TR(0.02, 8.9, -0.02, 1.3), null, 1],
        [cone(0.58, 2.2, 5), TR(0, 10.1, 0, 0.3), null, 1],
      ]
    case 'fir':
      // Silver fir: fuller, wider alpine scalloped bough skirts in alternating rotations
      return [
        [cyl(0.27, 0.46, 2.3, 6), T(0, 1.15, 0), BARK, 0],
        [boughTier(3.0, 4.1, 8), TR(0, 3.8, 0, 0.15, 1, 1, 1, 0.02), null, 1],
        [boughTier(2.42, 3.6, 8), TR(-0.04, 5.8, 0.03, 0.58, 1, 1, 1, -0.02), null, 1],
        [boughTier(1.75, 3.2, 8), TR(0.03, 7.6, -0.03, 1.02), null, 1],
        [boughTier(1.04, 2.6, 6), TR(0, 9.1, 0, 1.48), null, 1],
      ]
    case 'larch': {
      // Airy high-alpine larch: rotated scalloped needle tiers on a tall spine; bare in winter with drooping whorls
      const whorls: Part[] = []
      for (const [y, r] of [[3.3, 2.1], [5.2, 1.7], [7.1, 1.25], [8.8, 0.75]] as const) {
        for (let i = 0; i < 4; i++) {
          const a = i * 1.57 + y
          whorls.push([...limb([0, y, 0], [Math.cos(a) * r, y - 0.55, Math.sin(a) * r], 0.085, 0.028), null, -1])
        }
      }
      return [
        [cyl(0.1, 0.34, 10.6, 5), T(0, 5.3, 0), BARK, 0],
        [boughTier(2.55, 3.9, 8), TR(0, 4.4, 0, 0.1, 1, 1, 1, 0.03), null, 1],
        [boughTier(2.02, 3.4, 8), TR(0.04, 6.5, -0.03, 0.62, 1, 1, 1, -0.02), null, 1],
        [boughTier(1.38, 2.9, 6), TR(-0.03, 8.3, 0.03, 1.15), null, 1],
        [cone(0.78, 2.2, 5), TR(0, 9.6, 0, 0.4), null, 1],
        ...whorls,
      ]
    }
    case 'canary-pine':
    case 'pine':
      // Scots / maritime pine: dark fissured base, warm russet upper limbs, layered flat-topped gouache cushions
      return [
        [cyl(0.22, 0.38, 6.2, 6), T(0, 3.1, 0), BARK, 0],
        [...limb([0, 4.9, 0], [1.25, 6.4, 0.4], 0.18, 0.09, 4), BARK_PINE_TOP, 0],
        [...limb([0, 5.3, 0], [-1.05, 6.9, -0.35], 0.16, 0.08, 4), BARK_PINE_TOP, 0],
        [dod(2.35), TR(-0.15, 7.65, -0.1, 0.4, 1.08, 0.52, 1.0, 0.08), null, 1],
        [ico(1.75), TR(1.35, 6.65, 0.48, 1.1, 1.05, 0.56, 0.95, -0.1), null, 1],
        [ico(1.5), TR(-1.25, 7.05, -0.45, 2.0, 1.0, 0.54, 1.02, 0.12), null, 1],
      ]
    case 'stone-pine':
      // Iconic Mediterranean umbrella pine: radiating crooked scaffold limbs holding a sculpted multi-cushion parasol
      return [
        [cyl(0.25, 0.44, 5.4, 6), T(0, 2.7, 0), BARK, 0],
        [...limb([0, 4.7, 0], [1.9, 6.65, 0.45], 0.21, 0.1, 4), BARK, 0],
        [...limb([0, 4.8, 0], [-1.75, 6.7, -0.55], 0.2, 0.1, 4), BARK, 0],
        [...limb([0, 4.9, 0], [0.25, 6.8, -1.65], 0.18, 0.09, 4), BARK, 0],
        [dod(3.8), TR(0, 7.55, 0, 0.35, 1.12, 0.33, 1.08, 0.04), null, 1],
        [ico(2.25), TR(1.95, 7.05, 0.55, 0.9, 1.08, 0.36, 0.96, -0.08), null, 1],
        [ico(2.15), TR(-1.85, 7.1, -0.5, 1.8, 1.05, 0.36, 1.0, 0.08), null, 1],
        [ico(1.95), TR(0.15, 7.15, -1.7, 2.6, 1.05, 0.34, 0.95, 0.05), null, 1],
      ]
    case 'cypress':
      // Sculpted Provençal / Tuscan flame cypress: 5 overlapping rotated faceted lobes tapering to a delicate tip
      return [
        [cyl(0.17, 0.28, 1.1, 5), T(0, 0.55, 0), BARK, 0],
        [ico(1.0), TR(0, 2.35, 0, 0.2, 1.16, 1.55, 1.14, 0.03), null, 1],
        [dod(1.0), TR(0.03, 4.35, -0.02, 0.85, 1.22, 1.75, 1.2, -0.02), null, 1],
        [ico(1.0), TR(-0.02, 6.45, 0.02, 1.55, 1.02, 1.65, 1.0, 0.03), null, 1],
        [ico(1.0), TR(0.02, 8.25, -0.01, 2.25, 0.72, 1.35, 0.7, -0.03), null, 1],
        [cone(0.46, 1.75, 5), TR(0.03, 9.55, 0, 0.5, 1, 1, 1, -0.04), null, 1],
      ]
    case 'oak':
      // Broad sculpted oak: flared trunk, visible stout boughs, and 5 tilted gouache foliage clouds with light/shadow planes
      return [
        [cyl(0.35, 0.62, 3.0, 6), T(0, 1.5, 0), BARK, 0],
        [...limb([0, 2.5, 0], [1.65, 4.3, 0.65], 0.26, 0.14, 4), BARK, 0],
        [...limb([0, 2.6, 0], [-1.45, 4.5, -0.8], 0.24, 0.13, 4), BARK, 0],
        [dod(2.75), TR(0, 6.05, 0, 0.3, 1.08, 0.82, 1.04, 0.08), null, 1],
        [ico(2.2), TR(1.95, 5.0, 0.8, 1.1, 1.05, 0.84, 0.96, -0.18), null, 1],
        [ico(2.05), TR(-1.7, 5.2, -0.95, 2.1, 1.02, 0.85, 1.0, 0.16), null, 1],
        [ico(1.75), TR(-0.55, 5.4, 1.65, 0.7, 1.0, 0.8, 0.95, 0.12, -0.15), null, 1],
        ...crownLimbs(2.8, 5, 3.4, 3.6, 0.22),
      ]
    case 'beech':
      // Smooth silver-grey trunk + ascending forks + lofty multi-dome gouache crown
      return [
        [cyl(0.27, 0.48, 3.6, 6), T(0, 1.8, 0), BARK_GREY, 0],
        [...limb([0, 3.2, 0], [1.15, 5.1, 0.5], 0.2, 0.1, 4), BARK_GREY, 0],
        [...limb([0, 3.3, 0], [-1.05, 5.4, -0.55], 0.19, 0.1, 4), BARK_GREY, 0],
        [dod(2.45), TR(0, 7.25, 0, 0.5, 1.04, 1.15, 1.0, 0.06), null, 1],
        [ico(2.0), TR(1.45, 5.55, 0.7, 1.3, 1.0, 0.92, 0.96, -0.15), null, 1],
        [ico(1.85), TR(-1.35, 5.95, -0.7, 2.2, 0.98, 0.95, 1.0, 0.14), null, 1],
        [ico(1.55), TR(0.25, 8.85, -0.2, 0.9, 0.95, 0.88, 0.95, -0.08), null, 1],
        ...crownLimbs(3.4, 4, 2.4, 5.0, 0.2, 0.9),
      ]
    case 'chestnut':
      return [
        [cyl(0.38, 0.66, 2.8, 6), T(0, 1.4, 0), BARK_DARK, 0],
        [...limb([0, 2.3, 0], [-1.6, 4.2, 0.5], 0.26, 0.14, 4), BARK_DARK, 0],
        [...limb([0, 2.4, 0], [1.5, 4.3, -0.55], 0.24, 0.13, 4), BARK_DARK, 0],
        [dod(3.05), TR(0.1, 6.05, -0.05, 0.4, 1.06, 0.84, 1.02, 0.07), null, 1],
        [ico(2.35), TR(-1.9, 5.0, 0.65, 1.4, 1.04, 0.84, 0.96, 0.16), null, 1],
        [ico(2.1), TR(1.75, 5.1, -0.65, 2.3, 1.0, 0.82, 0.98, -0.15), null, 1],
        ...crownLimbs(2.6, 5, 3.6, 3.4, 0.24, 0.1),
      ]
    case 'holm-oak':
      // Compact dark-barked evergreen Mediterranean oak with dense sculpted dome cushions
      return [
        [cyl(0.28, 0.48, 2.2, 6), T(0, 1.1, 0), BARK_DARK, 0],
        [...limb([0, 1.85, 0], [1.2, 3.2, 0.45], 0.2, 0.1, 4), BARK_DARK, 0],
        [dod(2.55), TR(-0.1, 4.5, -0.05, 0.45, 1.08, 0.78, 1.04, 0.08), null, 1],
        [ico(1.9), TR(1.55, 3.85, 0.6, 1.35, 1.02, 0.78, 0.95, -0.16), null, 1],
        [ico(1.65), TR(-1.35, 3.95, -0.55, 2.25, 1.0, 0.76, 0.96, 0.14), null, 1],
      ]
    case 'cork-oak':
      // Stripped rust-terracotta cork trunk forking into wide asymmetrical dehesa canopy pads
      return [
        [cyl(0.36, 0.58, 2.4, 6), T(0, 1.2, 0), BARK_CORK, 0],
        [...limb([0, 2.1, 0], [1.5, 3.85, 0.35], 0.28, 0.15, 4), BARK_CORK, 0],
        [...limb([0, 2.0, 0], [-1.45, 3.7, 0.3], 0.25, 0.14, 4), BARK_CORK, 0],
        [dod(2.9), TR(0.15, 5.05, 0, 0.35, 1.15, 0.56, 1.06, -0.06), null, 1],
        [ico(2.25), TR(-1.9, 4.5, 0.45, 1.25, 1.06, 0.64, 0.98, 0.12), null, 1],
        [ico(1.95), TR(1.85, 4.55, 0.4, 2.15, 1.04, 0.6, 0.96, -0.12), null, 1],
      ]
    case 'olive':
      // Gnarled split-stem Mediterranean olive with airy silver-green faceted cushions
      return [
        [cyl(0.24, 0.44, 1.45, 6), TR(0, 0.72, 0, 0.2, 1, 1, 1, 0.08), BARK_OLIVE, 0],
        [...limb([0.05, 1.2, 0], [0.95, 2.05, 0.28], 0.17, 0.09, 4), BARK_OLIVE, 0],
        [...limb([-0.05, 1.15, 0], [-0.85, 2.0, -0.25], 0.16, 0.08, 4), BARK_OLIVE, 0],
        [dod(1.72), TR(-0.15, 2.72, -0.1, 0.5, 1.12, 0.68, 1.04, 0.1), null, 1],
        [ico(1.38), TR(1.12, 2.38, 0.34, 1.4, 1.08, 0.68, 0.96, -0.14), null, 1],
        [ico(1.18), TR(-1.02, 2.35, -0.32, 2.3, 1.04, 0.66, 0.96, 0.12), null, 1],
      ]
    case 'garrigue':
      // Sculpted three-lobe Mediterranean herb/scrub cushion
      return [
        [dod(0.95), TR(0, 0.46, 0, 0.35, 1.08, 0.58, 1.02, 0.08), null, 1],
        [ico(0.72), TR(0.76, 0.33, 0.24, 1.2, 1.05, 0.58, 0.95, -0.12), null, 1],
        [ico(0.58), TR(-0.62, 0.29, -0.28, 2.1, 1.0, 0.56, 0.98, 0.1), null, 1],
      ]
    case 'poplar': {
      // Lombardy poplar: sculpted rhythmic flame-column of 4 rotated plumes; bare, a broom of upright limbs
      const broom: Part[] = []
      for (let i = 0; i < 6; i++) {
        const a = i * 1.05
        broom.push([...limb([0, 1.8, 0], [Math.cos(a) * 1.1, 13.5 - (i % 2) * 1.6, Math.sin(a) * 1.1], 0.16, 0.04), null, -1])
      }
      return [
        [cyl(0.2, 0.35, 2.4, 5), T(0, 1.2, 0), BARK_GREY, 0],
        [ico(1.0), TR(0, 4.3, 0, 0.2, 1.48, 2.35, 1.45, 0.03), null, 1],
        [dod(1.0), TR(0.03, 7.4, -0.02, 0.9, 1.56, 2.55, 1.52, -0.02), null, 1],
        [ico(1.0), TR(-0.02, 10.6, 0.02, 1.6, 1.32, 2.35, 1.28, 0.02), null, 1],
        [cone(0.85, 2.6, 5), TR(0, 13.4, 0, 0.4), null, 1],
        ...broom,
      ]
    }
    case 'willow': {
      // Pollarded canal willow: stout trunk, gnarled pollard head, cascading gouache foliage curtains
      const shoots: Part[] = []
      for (let i = 0; i < 8; i++) {
        const a = i * 0.785 + 0.3
        const r = 1.0 + (i % 3) * 0.35
        shoots.push([...limb([0, 2.6, 0], [Math.cos(a) * r, 5.2 + (i % 2) * 0.6, Math.sin(a) * r], 0.07, 0.025), null, -1])
      }
      return [
        [cyl(0.44, 0.58, 2.5, 6), T(0, 1.25, 0), BARK_DARK, 0],
        [dod(0.68), TR(0, 2.6, 0, 0.4, 1.05, 0.72, 1.02), BARK_DARK, 0],
        [dod(2.15), TR(0, 4.25, 0, 0.3, 1.08, 0.88, 1.04, 0.06), null, 1],
        [ico(1.55), TR(1.22, 3.65, 0.45, 1.2, 0.95, 1.05, 0.95, -0.18), null, 1],
        [ico(1.45), TR(-1.18, 3.6, -0.45, 2.1, 0.95, 1.05, 0.95, 0.18), null, 1],
        ...shoots,
      ]
    }
    case 'acacia':
      // Savanna umbrella thorn: leaning forked trunk under razor-flat layered gouache canopy tables
      return [
        [...limb([0, 0, 0], [0.4, 2.6, 0.1], 0.32, 0.2, 5), BARK_DARK, 0],
        [...limb([0.4, 2.6, 0.1], [-1.45, 4.1, 0.5], 0.17, 0.08, 4), BARK_DARK, 0],
        [...limb([0.4, 2.6, 0.1], [1.95, 4.0, -0.4], 0.17, 0.08, 4), BARK_DARK, 0],
        [dod(3.4), TR(0.1, 4.6, 0, 0.4, 1.14, 0.21, 1.02, 0.03), null, 1],
        [ico(1.95), TR(1.95, 4.26, -0.5, 1.2, 1.05, 0.28, 0.96, -0.05), null, 1],
        [ico(1.65), TR(-1.75, 4.3, 0.6, 2.2, 1.04, 0.28, 0.96, 0.05), null, 1],
      ]
    case 'baobab':
      // Sculpted bottle trunk with root buttresses, stubby crown limbs & wet-season canopy pads
      return [
        [cyl(0.92, 1.4, 5.2, 7), T(0, 2.6, 0), BARK_BAOBAB, 0],
        [cyl(0.46, 0.92, 0.9, 7), T(0, 5.65, 0), BARK_BAOBAB, 0],
        ...crownLimbs(5.8, 6, 2.3, 1.6, 0.32, 0.7, false).map(([g, m]) => [g, m, BARK_BAOBAB, 0] as Part),
        [dod(1.5), TR(1.6, 7.4, 0.4, 0.3, 1.05, 0.48, 1.0), null, 1],
        [ico(1.42), TR(-1.4, 7.3, -0.8, 1.1, 1.05, 0.48, 1.0), null, 1],
        [ico(1.32), TR(0.2, 7.7, 1.6, 1.9, 1.05, 0.48, 1.0), null, 1],
        [ico(1.22), TR(-0.4, 7.6, -1.9, 2.6, 1.05, 0.48, 1.0), null, 1],
      ]
    case 'date-palm':
      // Oasis date palm: two-stage gently curving trunk, golden date clusters under a two-whorl frond crown
      return [
        [...limb([0, 0, 0], [0.22, 4.6, 0.08], 0.34, 0.27, 6), BARK_PALM, 0],
        [...limb([0.22, 4.6, 0.08], [0.5, 9.2, 0.2], 0.27, 0.23, 6), BARK_PALM, 0],
        [dod(0.54), TR(0.5, 9.25, 0.2, 0.4, 1, 0.85, 1), BARK_PALM, 0],
        [ico(0.28), T(0.82, 8.95, 0.32, 0.8, 1.15, 0.8), BARK_DATES, 0],
        [ico(0.28), T(0.18, 8.95, 0.06, 0.8, 1.15, 0.8), BARK_DATES, 0],
        ...fronds([0.5, 9.45, 0.2], 11, 3.35, 1.95, 0.16),
      ]
    case 'palm':
      // Sweeping coastal coconut / promenade palm: three-segment S-curve trunk, crownshaft & 12 arching fronds
      return [
        [...limb([0, 0, 0], [0.45, 3.8, 0.05], 0.33, 0.26, 6), BARK_GREY, 0],
        [...limb([0.45, 3.8, 0.05], [1.2, 7.8, 0.16], 0.26, 0.22, 6), BARK_GREY, 0],
        [...limb([1.2, 7.8, 0.16], [2.0, 11.4, 0.3], 0.22, 0.19, 6), BARK_GREY, 0],
        [dod(0.42), T(2.0, 11.48, 0.3, 0.95, 1.1, 0.95), BARK_PALM, 0],
        ...fronds([2.0, 11.65, 0.3], 12, 3.85, 2.45, 0.17, 0.4),
      ]
    case 'saguaro': {
      // Sculpted Sonoran saguaro with domed ribs and asymmetrically upturned arms
      return [
        [cyl(0.36, 0.43, 7, 7), T(0, 3.5, 0), null, 1],
        [ico(0.37), T(0, 7.0, 0, 1, 0.65), null, 1],
        [...limb([0.3, 2.8, 0], [1.2, 3.1, 0], 0.24, 0.24, 6), null, 1],
        [cyl(0.23, 0.24, 2.2, 6), T(1.2, 4.2, 0), null, 1],
        [ico(0.23), T(1.2, 5.3, 0, 1, 0.65), null, 1],
        [...limb([-0.3, 3.6, 0.1], [-1.0, 3.9, 0.2], 0.22, 0.22, 6), null, 1],
        [cyl(0.21, 0.22, 1.7, 6), T(-1.0, 4.75, 0.2), null, 1],
        [ico(0.21), T(-1.0, 5.6, 0.2, 1, 0.65), null, 1],
      ]
    }
    case 'eucalyptus':
      // Ghost gum: luminous pale trunk forking into open, sun-dappled layered canopy clouds
      return [
        [cyl(0.22, 0.4, 6.4, 6), T(0, 3.2, 0), BARK_WHITE, 0],
        [...limb([0, 5.5, 0], [1.85, 8.6, 0.4], 0.17, 0.07, 4), BARK_WHITE, 0],
        [...limb([0, 5.9, 0], [-1.65, 9.4, -0.5], 0.16, 0.06, 4), BARK_WHITE, 0],
        [...limb([0, 6.2, 0], [0.15, 10.3, 0.2], 0.13, 0.05, 4), BARK_WHITE, 0],
        [dod(1.8), TR(1.9, 9.2, 0.4, 0.4, 1.05, 0.68, 0.98, -0.1), null, 1],
        [ico(1.72), TR(-1.6, 10.0, -0.5, 1.3, 1.04, 0.68, 0.98, 0.12), null, 1],
        [ico(1.55), TR(0.1, 11.0, 0.2, 2.2, 1.04, 0.72, 1.0, -0.06), null, 1],
      ]
    case 'birch':
      // Silver birch: slender white trunk with dark fissured base collar, graceful twin upper stems & airy oval puffs
      return [
        [cyl(0.11, 0.23, 5.4, 5), T(0, 2.7, 0), BARK_WHITE, 0],
        [cyl(0.21, 0.25, 0.85, 5), T(0, 0.42, 0), BARK_DARK, 0],
        [...limb([0, 4.2, 0], [0.65, 6.2, 0.28], 0.09, 0.04, 4), BARK_WHITE, 0],
        [dod(1.75), TR(-0.08, 7.35, -0.05, 0.4, 1.0, 1.38, 0.98, 0.07), null, 1],
        [ico(1.32), TR(0.92, 5.85, 0.4, 1.35, 0.96, 1.08, 0.95, -0.14), null, 1],
        [ico(1.12), TR(-0.72, 6.1, -0.38, 2.2, 0.94, 1.05, 0.94, 0.12), null, 1],
        ...crownLimbs(4.4, 4, 1.6, 4.2, 0.12, 0.3),
      ]
    case 'tamarisk':
      // Feathery grey-green clumps on crooked desert/coastal stems
      return [
        [...limb([0, 0, 0], [0.52, 2.2, 0.2], 0.15, 0.08, 4), BARK_DARK, 0],
        [...limb([0, 0, 0], [-0.62, 2.0, -0.3], 0.14, 0.07, 4), BARK_DARK, 0],
        [dod(1.48), TR(0.52, 2.9, 0.2, 0.45, 1.06, 0.76, 1.0, -0.1), null, 1],
        [ico(1.3), TR(-0.7, 2.6, -0.3, 1.4, 1.04, 0.76, 0.98, 0.12), null, 1],
        [ico(1.05), TR(0, 3.52, 0, 2.3, 1.02, 0.76, 1.0, -0.05), null, 1],
      ]
    case 'shrub':
      // Sculpted desert/steppe shrub clump
      return [
        [dod(0.75), TR(0, 0.38, 0, 0.4, 1.06, 0.58, 1.02, 0.08), null, 1],
        [ico(0.56), TR(0.6, 0.28, 0.25, 1.3, 1.04, 0.58, 0.96, -0.1), null, 1],
        [ico(0.46), TR(-0.5, 0.25, -0.3, 2.2, 1.0, 0.56, 0.98, 0.1), null, 1],
      ]
    case 'tropical':
      // Buttressed tropical rainforest broadleaf with spreading high boughs and wide layered canopy domes
      return [
        [cyl(0.4, 0.82, 9, 6), T(0, 4.5, 0), BARK_GREY, 0],
        [...limb([0, 8.2, 0], [2.5, 11.0, 0.55], 0.28, 0.14, 4), BARK_GREY, 0],
        [...limb([0, 8.4, 0], [-2.3, 11.3, -0.65], 0.26, 0.13, 4), BARK_GREY, 0],
        [dod(4.5), TR(0, 12.65, 0, 0.35, 1.06, 0.54, 1.04, 0.04), null, 1],
        [ico(2.85), TR(2.8, 11.4, 0.6, 1.25, 1.04, 0.58, 0.98, -0.08), null, 1],
        [ico(2.65), TR(-2.6, 11.8, -0.8, 2.15, 1.04, 0.58, 0.98, 0.08), null, 1],
      ]
    case 'hedge':
      // Sculpted three-cushion bocage hedgerow clump along field banks
      return [
        [dod(0.96), TR(-0.15, 0.96, 0, 0.18, 1.75, 1.0, 1.08, 0.04), null, 1],
        [ico(0.76), TR(0.95, 1.45, 0.1, 1.05, 1.25, 0.92, 0.95, -0.08), null, 1],
        [ico(0.66), TR(-1.05, 1.18, -0.08, 1.9, 1.15, 0.88, 0.95, 0.06), null, 1],
      ]
  }
}

// Share the instanced library across both renderers. Fit each Blender
// silhouette to the same clearance envelope used by tree placement.
function blenderTree(sp: Species) {
  const shape = sp === 'stone-pine' ? 'parasol' : sp === 'eucalyptus' ? 'ghost-gum' : sp
  const model = rideModel(shape)
  const pos = model.getAttribute('position')
  let radius = 0
  let height = 0
  for (let i = 0; i < pos.count; i++) {
    radius = Math.max(radius, Math.hypot(pos.getX(i), pos.getZ(i)))
    height = Math.max(height, pos.getY(i))
  }
  const scale = SPECIES[sp].crownR / radius
  return model.scale(scale, SPECIES[sp].height / height, scale)
}

export function speciesGeometry(sp: Species): THREE.BufferGeometry {
  return blenderTree(sp)
}

/**
 * World v2 (J13b pass 3): the species' far geometry, drawn past the full trees' reach (cell-trees LOD): the trunk as a 3-sided
 * prism, the crown as one shape over all its parts (a 5-sided cone for a needle tree, an icosahedron for a broadleaf) and the
 * first two limbs for the bare season. Same attributes as speciesGeometry, so the same materials draw it
 */
export function speciesGeometryLow(sp: Species, needles: boolean): THREE.BufferGeometry {
  // P16: only the tiered conifers are a cone; a pine's flat crown, a cypress spindle and the stone pine's parasol are ellipsoids of their own box
  if (needles && !CONE_CROWNS.has(sp)) needles = false
  const p: number[] = []
  const n: number[] = []
  const c: number[] = []
  const crown: number[] = []
  const col = new THREE.Color()
  const push = (g0: THREE.BufferGeometry, hex: string | null, kind: number) => {
    const g = g0.index ? g0.toNonIndexed() : g0
    g.computeVertexNormals()
    p.push(...g.attributes.position.array)
    n.push(...g.attributes.normal.array)
    col.set(hex ?? '#ffffff')
    for (let i = 0; i < g.attributes.position.count; i++) {
      c.push(col.r, col.g, col.b)
      crown.push(kind)
    }
    if (g !== g0) g.dispose()
    g0.dispose()
  }
  const box = new THREE.Box3()
  const crownBox = new THREE.Box3()
  // Fit the silhouette to the exported crown and root. Keep the two
  // lightweight bare branches from the species kit for distant winter trees.
  const model = blenderTree(sp)
  let root = 0
  let trunkColour: string | null = null
  if (model) {
    const pos = model.getAttribute('position')
    const ink = model.getAttribute('color')
    const crown = model.getAttribute('aCrown')
    const point = new THREE.Vector3()
    for (let i = 0; i < pos.count; i++) {
      point.fromBufferAttribute(pos, i)
      if (crown.getX(i) === 1) crownBox.expandByPoint(point)
      else if (point.y < root) {
        root = point.y
        trunkColour = '#' + new THREE.Color().fromBufferAttribute(ink, i).getHexString()
      }
    }
    model.dispose()
  }
  let trunk = false
  let limbs = 0
  for (const [geo, m, hex, kind] of parts(sp)) {
    const g = geo.clone()
    g.applyMatrix4(m)
    geo.dispose()
    if (kind === 1) {
      g.computeBoundingBox()
      if (!model) crownBox.union(g.boundingBox!)
      g.dispose()
    } else if (kind === 0 && !trunk) {
      trunk = true
      g.computeBoundingBox()
      box.copy(g.boundingBox!)
      if (model) box.min.y = root
      g.dispose()
      const r = Math.max(0.12, (box.max.x - box.min.x) / 2)
      const h = box.max.y - box.min.y
      const t = new THREE.CylinderGeometry(r * 0.7, r, h, 3, 1, true)
      t.translate((box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2)
      push(t, trunkColour ?? hex, 0)
    } else if (kind === -1 && limbs < 2) {
      limbs++
      push(g, hex, -1)
    } else g.dispose()
  }
  if (!crownBox.isEmpty()) {
    const cx = (crownBox.min.x + crownBox.max.x) / 2
    const cz = (crownBox.min.z + crownBox.max.z) / 2
    const rx = (crownBox.max.x - crownBox.min.x) / 2
    const rz = (crownBox.max.z - crownBox.min.z) / 2
    const h = crownBox.max.y - crownBox.min.y
    if (needles) {
      const g = new THREE.ConeGeometry(1, h, 5, 1, true)
      g.scale(rx, 1, rz)
      g.translate(cx, crownBox.min.y + h / 2, cz)
      push(g, null, 1)
    } else {
      const g = new THREE.IcosahedronGeometry(1, 0)
      g.scale(rx, h / 2, rz)
      g.translate(cx, crownBox.min.y + h / 2, cz)
      push(g, null, 1)
    }
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  out.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3))
  out.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  out.setAttribute('aCrown', new THREE.Float32BufferAttribute(crown, 1))
  return out
}
