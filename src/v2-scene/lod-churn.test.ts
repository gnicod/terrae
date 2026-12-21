import { appendFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { buildCellTrees, createTreeMats, LOD_FADE_M, LOD_SLEW } from './cell-trees'
import type { TreeSite } from '../v2/cell-flora'
import type { Steps } from '../shared/steps'

// P16 measure: a rider moves 1 m a step along a straight line through a cell of 200 tree sites; what is the full-geometry share
// of every site at every step (from the instanced meshes themselves: in the near list and its aFade, else 1), and how much does
// one site's share jump in one step. A seamless LOD changes a site's share by about step / band, never by a whole tree.
const run = <T>(g: Steps<T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}

const rng = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed / 4294967296
}

const sitesOf = (n: number, size: number, seed: number): TreeSite[] => {
  const r = rng(seed)
  return Array.from({ length: n }, () => ({ x: (r() - 0.5) * size, y: 0, z: (r() - 0.5) * size, s: 0.8 + r() * 0.4, rot: r() * 6, k: r(), sp: r() < 0.5 ? 'oak' : 'beech', full: true }) as TreeSite)
}

const key = (x: number, z: number) => `${Math.round(x * 100)},${Math.round(z * 100)}`

/** The share of each site drawn at its full geometry now (0 far .. 1 full) */
function shares(group: THREE.Group, sites: readonly TreeSite[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const s of sites) out.set(key(s.x, s.z), 0)
  for (const o of group.children) {
    const m = o as THREE.InstancedMesh
    if (!m.isInstancedMesh || m.userData.lod !== 'near' || !m.visible) continue
    const a = m.instanceMatrix.array as Float32Array
    const f = m.geometry.getAttribute('aFade') as THREE.BufferAttribute | undefined
    for (let i = 0; i < m.count; i++) {
      const k = key(a[i * 16 + 12], a[i * 16 + 14])
      if (out.has(k)) out.set(k, f ? f.getX(i) : 1)
    }
  }
  return out
}

export interface Churn {
  steps: number
  /** Most sites whose share changed in one step */
  maxChanged: number
  /** Largest share jump of one site in one step */
  maxJump: number
  /** Sum of whole-tree swaps (a share going 0 to 1 or back in one step) */
  hardSwaps: number
  /** Distances (m) from the rider at which a hard swap happened: min, max */
  hardAt: [number, number]
}

export function measure(sites: TreeSite[], from: number, to: number, stepM = 1): Churn {
  const mats = createTreeMats()
  const t = run(buildCellTrees(sites, mats))
  const c: Churn = { steps: 0, maxChanged: 0, maxJump: 0, hardSwaps: 0, hardAt: [Infinity, 0] }
  t.lod(from, 0)
  let prev = shares(t.group, sites)
  for (let x = from + stepM; x <= to; x += stepM) {
    t.lod(x, 0)
    // The fade is by distance: a step of the lod pass is the whole motion
    const now = shares(t.group, sites)
    let changed = 0
    for (const s of sites) {
      const k = key(s.x, s.z)
      const j = Math.abs(now.get(k)! - prev.get(k)!)
      if (j > 1e-4) changed++
      c.maxJump = Math.max(c.maxJump, j)
      if (j >= 0.999) {
        c.hardSwaps++
        const d = Math.hypot(s.x - x, s.z)
        c.hardAt = [Math.min(c.hardAt[0], d), Math.max(c.hardAt[1], d)]
      }
    }
    c.maxChanged = Math.max(c.maxChanged, changed)
    c.steps++
    prev = now
  }
  mats.dispose()
  return c
}

describe('P16 tree LOD churn', () => {
  // Before P16 (nearest-80 swap with a 15 m hysteresis): dense wood 200 hard swaps in the 300 m approach at 98-145 m, sparse row 58 at 134-166 m
  it('a dense wood and a sparse row never swap a whole tree: a share moves by step / band at most', () => {
    for (const stepM of [1, 3]) {
      const bound = ((1 + LOD_SLEW) * stepM) / LOD_FADE_M + 1e-6
      const wood = measure(sitesOf(200, 300, 7), -150, 150, stepM)
      const sparse = measure(sitesOf(60, 600, 11), -300, 300, stepM)
      if (process.env.P16_OUT) appendFileSync(process.env.P16_OUT, `step ${stepM} wood ${JSON.stringify(wood)}\nstep ${stepM} sparse ${JSON.stringify(sparse)}\n`)
      for (const c of [wood, sparse]) {
        expect(c.hardSwaps).toBe(0)
        expect(c.maxJump).toBeLessThanOrEqual(bound)
      }
      // The sparse row has no cap: a share moves by exactly step / band
      expect(sparse.maxJump).toBeLessThanOrEqual(stepM / LOD_FADE_M + 1e-6)
    }
  })

  it('every site is fully near inside the radius less the band, fully far beyond the radius', () => {
    const sites = sitesOf(60, 600, 5)
    const mats = createTreeMats()
    const t = run(buildCellTrees(sites, mats))
    t.lod(0, 0)
    const sh = shares(t.group, sites)
    for (const s of sites) {
      const d = Math.hypot(s.x, s.z)
      const f = sh.get(key(s.x, s.z))!
      if (d <= 150 - LOD_FADE_M) expect(f).toBe(1)
      if (d >= 150) expect(f).toBe(0)
    }
    mats.dispose()
  })
})
