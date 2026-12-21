// What stands near our road and must keep clear of it and of the chase camera: tree crowns
// keep off the road and shoulder, and the camera boom shortens before it would enter a
// house or a crown. Pure.

import { ROUTE_HALF_M, ROUTE_SHOULDER_M, type Rect } from './buildings'

/** Crown half-width per unit of tree scale (world-scene's tree models) */
export const CROWN_R = { broad: 4.2, conifer: 3.0 } as const

/** A tree's trunk stands at least this far from our centre line: no crown over the road or shoulder */
export function crownClear(kind: keyof typeof CROWN_R, scale: number): number {
  return ROUTE_HALF_M + ROUTE_SHOULDER_M + 0.6 + CROWN_R[kind] * scale
}

/** The same for a crown of radius `crownR` at scale 1 (tree species, lib/world3d/trees.ts) */
export function crownClearR(crownR: number, scale: number): number {
  return ROUTE_HALF_M + ROUTE_SHOULDER_M + 0.6 + crownR * scale
}

type Occ = { kind: 'circle'; x: number; z: number; r: number; top: number } | { kind: 'rect'; rect: Rect; pad: number; top: number; bottom?: number }

/** Keep the camera this far from a wall or crown (the near plane is 0.3 m) */
const CAM_PAD_M = 0.5
const CELL = 12

export class CameraOccluders {
  private readonly cells = new Map<number, Occ[]>()

  private key(cx: number, cz: number) {
    return (cx + 50000) * 100000 + (cz + 50000)
  }

  private put(o: Occ, x: number, z: number, r: number) {
    for (let a = Math.floor((x - r) / CELL); a <= Math.floor((x + r) / CELL); a++) {
      for (let b = Math.floor((z - r) / CELL); b <= Math.floor((z + r) / CELL); b++) {
        const k = this.key(a, b)
        let arr = this.cells.get(k)
        if (!arr) this.cells.set(k, (arr = []))
        arr.push(o)
      }
    }
  }

  /** A tree crown: a vertical cylinder up to `top` */
  add(x: number, z: number, r: number, top: number): void {
    this.put({ kind: 'circle', x, z, r, top }, x, z, r + CAM_PAD_M)
  }

  /** A house: its rectangle (plus `pad` for eaves) up to `top` */
  addRect(rect: Rect, top: number, pad = 0.6): void {
    this.put({ kind: 'rect', rect, pad, top }, rect.cx, rect.cz, Math.hypot(rect.w, rect.d) / 2 + pad + CAM_PAD_M)
  }

  /** An elevated slab (an overpass deck or gallery roof): blocks the camera between `bottom` and `top` */
  addSlab(rect: Rect, bottom: number, top: number, pad = 0.5): void {
    this.put({ kind: 'rect', rect, pad, top, bottom }, rect.cx, rect.cz, Math.hypot(rect.w, rect.d) / 2 + pad + CAM_PAD_M)
  }

  /** True when the point is inside an occluder (with the camera's margin) */
  inside(x: number, y: number, z: number, skip?: Set<Occ>): boolean {
    return this.hit(x, y, z, skip) !== null
  }

  private hit(x: number, y: number, z: number, skip?: Set<Occ>): Occ | null {
    const arr = this.cells.get(this.key(Math.floor(x / CELL), Math.floor(z / CELL)))
    if (!arr) return null
    for (const o of arr) {
      if (skip?.has(o) || y > o.top + (o.kind === 'rect' && o.bottom !== undefined ? CAM_PAD_M : 0)) continue
      if (o.kind === 'circle') {
        if (Math.hypot(x - o.x, z - o.z) < o.r + CAM_PAD_M) return o
      } else {
        if (o.bottom !== undefined && y < o.bottom - CAM_PAD_M) continue
        const { cx, cz, ux, uz, w, d } = o.rect
        const dx = x - cx
        const dz = z - cz
        const u = dx * ux + dz * uz
        const v = -dx * uz + dz * ux
        const m = o.pad + CAM_PAD_M
        if (Math.abs(u) < w / 2 + m && Math.abs(v) < d / 2 + m) return o
      }
    }
    return null
  }

  /**
   * How far along a→b (0..1) the camera can go before it enters an occluder; 1 = clear.
   * Occluders already around `a` (the rider's head) are ignored
   */
  clearFraction(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    const len = Math.hypot(bx - ax, by - ay, bz - az)
    if (len < 1e-6) return 1
    const skip = new Set<Occ>()
    for (let o = this.hit(ax, ay, az); o; o = this.hit(ax, ay, az, skip)) skip.add(o)
    const steps = Math.max(1, Math.ceil(len / 0.25))
    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      if (this.hit(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, skip)) return Math.max(0, (i - 1) / steps)
    }
    return 1
  }
}
