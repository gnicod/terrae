// Far city blocks on the near cells' ground (urbanFar). The R2 blocks stand on the far ground drawn at build time, but
// between 2 and 10 km many of them fall inside live R1 cells outside the cover rectangle: there both grounds are drawn
// and the finer R1 ground is often metres over the coarse z10 one, so whole blocks went under it (Nice up to 11 m).
// R1 has no houses of its own, so the blocks are not hidden: whenever the live cells change, the blocks in a cell that
// changed are re-seated on its drawn ground (taller, never shorter, footprint down to its lowest corner) and lose the
// Earth's curve the far ground has and the flat R1 cells do not; a cell that goes gives its blocks back their own seat.
// Work happens only for the cells whose drawn surface changed (a few groups a change, none on a quiet frame), and a pass
// stops at its time budget and goes on next frame (a new build's first pass seats every cell in reach at once otherwise).
import type * as THREE from 'three'

/** The live near cells' drawn ground, as the far rings read it */
export interface FarNearGround {
  /** Changes whenever a near cell is built, rebuilt or freed */
  epoch(): number
  /** The near cell (an integer key) a point is in */
  cellAt(x: number, z: number): number
  /** The cell's drawn surface (a new object when it is rebuilt), null when the cell is not live */
  surface(cell: number): { heightAt(x: number, z: number): number } | null
}

/** Blocks further than this from the build's centre are left alone (past every R1 cell) */
export const NEAR_SEAT_M = 16000
/** A re-seat pass gives back the frame after this long (ms) and goes on next frame */
export const SEAT_BUDGET_MS = 1
/** A cell's blocks are seated in pieces of this many (the budget is checked between pieces) */
const SEAT_PIECE = 24
/** The blocks' own sink under the lowest corner (city-far-scene.ts buildCityBlocks) */
const SINK_M = 1.5

export interface CitySeat {
  epoch: number
  /** A pass is under way (it stopped at its budget) */
  pending: boolean
  /** Pieces of a near cell's candidate blocks (their slots in the arrays below), each with the drawn surface it was last
   *  seated on (null: its own seat; undefined: never seated) */
  groups: Array<{ cell: number; list: number[]; seen: unknown }>
  /** The near cells holding candidates */
  cells: number
  /** Per candidate: instance index, own base, own height, own curve */
  idx: Uint32Array
  base: Float32Array
  sy: Float32Array
  curve: Float32Array
  /** Blocks standing on near ground now, and the slowest re-seat (ms) */
  lifted: number
  maxMs: number
}

/** The candidates of a build's city mesh: the blocks within NEAR_SEAT_M of its centre, grouped by near cell */
export function citySeatOf(mesh: THREE.InstancedMesh, near: FarNearGround, centre: { x: number; z: number }): CitySeat {
  const im = mesh.instanceMatrix.array
  const fades = (mesh.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute).array
  const list: number[] = []
  const r2 = NEAR_SEAT_M * NEAR_SEAT_M
  for (let i = 0; i < mesh.count; i++) {
    const dx = im[16 * i + 12] - centre.x
    const dz = im[16 * i + 14] - centre.z
    if (dx * dx + dz * dz <= r2) list.push(i)
  }
  const n = list.length
  const s: CitySeat = { epoch: -1, pending: false, groups: [], cells: 0, idx: new Uint32Array(n), base: new Float32Array(n), sy: new Float32Array(n), curve: new Float32Array(n), lifted: 0, maxMs: 0 }
  const byCell = new Map<number, number[]>()
  for (let k = 0; k < n; k++) {
    const i = list[k]
    s.idx[k] = i
    s.base[k] = im[16 * i + 13]
    s.sy[k] = im[16 * i + 5]
    s.curve[k] = fades[3 * i + 2]
    const c = near.cellAt(im[16 * i + 12], im[16 * i + 14])
    let g = byCell.get(c)
    if (!g) byCell.set(c, (g = []))
    g.push(k)
  }
  s.cells = byCell.size
  for (const [cell, ks] of byCell) for (let a = 0; a < ks.length; a += SEAT_PIECE) s.groups.push({ cell, list: ks.slice(a, a + SEAT_PIECE), seen: undefined })
  return s
}

const CORNERS: Array<[number, number]> = [[-1, -1], [1, -1], [-1, 1], [1, 1]]

/**
 * The blocks of the cells whose drawn surface changed since the last pass, re-seated (or given back their own seat), until
 * `budgetMs` is spent (the rest next call). Returns whether any instance moved (the buffers are flagged)
 */
export function reseatCities(s: CitySeat, mesh: THREE.InstancedMesh, near: FarNearGround, budgetMs = SEAT_BUDGET_MS): boolean {
  const ep = near.epoch()
  if (ep === s.epoch && !s.pending) return false
  // A new epoch restarts the pass: the groups already seated on their cell's surface are skipped at a lookup each
  s.epoch = ep
  s.pending = false
  const t0 = performance.now()
  const im = mesh.instanceMatrix.array
  const fadeAttr = mesh.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute
  const fades = fadeAttr.array
  const at = (x: number, z: number): number => {
    const sf = near.surface(near.cellAt(x, z))
    return sf ? sf.heightAt(x, z) : NaN
  }
  let moved = false
  for (const gr of s.groups) {
    if (moved && performance.now() - t0 > budgetMs) {
      s.pending = true
      break
    }
    const sf = near.surface(gr.cell)
    if (gr.seen === sf) continue
    gr.seen = sf
    moved = true
    for (const k of gr.list) {
      const i = s.idx[k]
      const o = 16 * i
      const base0 = s.base[k]
      const top0 = base0 + s.sy[k]
      let base = base0
      let top = top0
      let curve = s.curve[k]
      const x = im[o + 12]
      const z = im[o + 14]
      const yc = sf ? sf.heightAt(x, z) : NaN
      if (Number.isFinite(yc)) {
        // The block's own height over its ground (at least: its base is under its lowest corner) on the near ground
        const up = yc + (top0 - (base0 + SINK_M))
        if (up > top0) {
          // The half footprint from the instance's x and z columns (a turn about y)
          const ax = 0.5 * im[o]
          const az = 0.5 * im[o + 2]
          const bx = 0.5 * im[o + 8]
          const bz = 0.5 * im[o + 10]
          let lo = yc
          for (const [p, q] of CORNERS) {
            const g = at(x + p * ax + q * bx, z + p * az + q * bz)
            if (g < lo) lo = g
          }
          top = up
          base = Math.min(base0, lo - SINK_M)
          curve = 0
        }
      }
      const was = fades[3 * i + 2] === 0 && s.curve[k] !== 0
      const now = curve === 0 && s.curve[k] !== 0
      if (was !== now) s.lifted += now ? 1 : -1
      im[o + 13] = base
      im[o + 5] = top - base
      fades[3 * i + 2] = curve
    }
  }
  if (moved) {
    mesh.instanceMatrix.needsUpdate = true
    fadeAttr.needsUpdate = true
  }
  s.maxMs = Math.max(s.maxMs, performance.now() - t0)
  return moved
}
