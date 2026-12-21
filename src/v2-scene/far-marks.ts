// World v2 far landmarks (job S9), the data and geometry half: the things a local names from 10 km (wind turbines, pylons, ski-lift
// towers, bell towers, masts, lighthouses, water towers) as a handful of low meshes, 10-36 triangles each, merged into ONE static
// geometry (and one blades geometry that turns in the vertex shader). The points come per z10 tile from GET /world/marks?bbox=
// (backend: the OSM extras the import already holds, filtered; no new feed). far-marks-layer.ts draws what this builds.
import * as THREE from 'three'
import { hasSummitModel } from '../shared/skyline'
import type { LocalProjection } from '../shared/projection'
import { farCellOf, tileOfLngLat, type FarCell } from '../v2/far-plan'

export type MarkCode = 'w' | 'p' | 'l' | 'b' | 'h' | 't' | 'm'

export interface Mark {
  k: MarkCode
  /** Session frame, metres */
  x: number
  z: number
  /** Height in metres when OSM has it, else 0 */
  h: number
}

/** Marks kept per kind (nearest first): the budget is about 15k triangles at the cap (15.3k), 4-8k in a typical view */
export const MARK_CAPS: Readonly<Record<MarkCode, number>> = { w: 220, p: 300, l: 100, b: 100, h: 20, t: 40, m: 70 }
/** Triangles of one mark of each kind (static part) and of its blades */
export const MARK_TRIS: Readonly<Record<MarkCode, number>> = { w: 22, p: 12, l: 10, b: 12, h: 30, t: 36, m: 18 }
export const BLADE_TRIS = 6
/** Marks are drawn out to this distance from the rider, metres; fading over the last 4 km */
export const MARK_RANGE_M = 26000
/** Nearer than this the near cells' own extras stand (and the shader hides marks inside the R0 rectangle) */
export const MARK_MIN_M = 1200

/** The z10 tiles a rider needs marks of: those within the range of the rider (a tile is about 25 km wide) */
export function marksTiles(x: number, z: number, proj: LocalProjection, zoom: number): FarCell[] {
  const [lng, lat] = proj.toLngLat(x, z)
  const c = tileOfLngLat(lng, lat, zoom)
  const out: FarCell[] = []
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cell = farCellOf({ z: zoom, x: c.x + dx, y: c.y + dy }, proj)
      const nx = Math.max(cell.minX - x, 0, x - cell.maxX)
      const nz = Math.max(cell.minZ - z, 0, z - cell.maxZ)
      if (Math.hypot(nx, nz) <= MARK_RANGE_M) out.push(cell)
    }
  }
  return out
}

/** The backend answer as marks in the session frame (malformed ones left out), null when it is not an answer */
export function parseMarks(json: unknown, proj: Pick<LocalProjection, 'toLocal'>): Mark[] | null {
  const a = json as { v?: number; marks?: Array<{ k?: unknown; p?: unknown; h?: unknown }> }
  if (!a || a.v !== 1 || !Array.isArray(a.marks)) return null
  const out: Mark[] = []
  for (const m of a.marks) {
    if (typeof m.k !== 'string' || !(m.k in MARK_CAPS) || !Array.isArray(m.p) || !Number.isFinite(m.p[0]) || !Number.isFinite(m.p[1])) continue
    if (m.k === 'm' && hasSummitModel(m.p[0] as number, m.p[1] as number)) continue
    const [x, z] = proj.toLocal(m.p[0] as number, m.p[1] as number)
    out.push({ k: m.k as MarkCode, x, z, h: typeof m.h === 'number' && m.h > 0 ? m.h : 0 })
  }
  return out
}

/** The marks to draw from a rider: inside the range, beyond MARK_MIN_M, the nearest MARK_CAPS of each kind; a mark listed twice (two tiles) once */
export function selectMarks(all: Iterable<Mark>, x: number, z: number): Mark[] {
  const by: Record<MarkCode, Array<{ m: Mark; d: number }>> = { w: [], p: [], l: [], b: [], h: [], t: [], m: [] }
  const seen = new Set<string>()
  for (const m of all) {
    const d = Math.hypot(m.x - x, m.z - z)
    if (d > MARK_RANGE_M || d < MARK_MIN_M) continue
    const key = `${m.k}${Math.round(m.x)},${Math.round(m.z)}`
    if (seen.has(key)) continue
    seen.add(key)
    by[m.k].push({ m, d })
  }
  const out: Mark[] = []
  for (const k of Object.keys(by) as MarkCode[]) {
    by[k].sort((a, b) => a.d - b.d)
    for (const e of by[k].slice(0, MARK_CAPS[k])) out.push(e.m)
  }
  return out
}

const hash = (a: number, b: number): number => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453
  return s - Math.floor(s)
}

/** Flat-shaded triangles with per-vertex colour and the mark's base + height (aMark) */
class Tris {
  pos: number[] = []
  nor: number[] = []
  col: number[] = []
  mark: number[] = []
  /** Blades only: hub + yaw, rotor-plane coordinates + phase */
  hub: number[] = []
  loc: number[] = []
  private bx = 0
  private by = 0
  private bz = 0
  private bh = 1
  private readonly c = new THREE.Color()

  at(x: number, y: number, z: number, h: number): void {
    this.bx = x
    this.by = y
    this.bz = z
    this.bh = h
  }

  /** A triangle whose normal points away from `inside` (a point within the solid) */
  tri(a: number[], b: number[], c: number[], hex: string, inside: number[] | null): void {
    const ux = b[0] - a[0]
    const uy = b[1] - a[1]
    const uz = b[2] - a[2]
    const vx = c[0] - a[0]
    const vy = c[1] - a[1]
    const vz = c[2] - a[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const l = Math.hypot(nx, ny, nz) || 1
    nx /= l
    ny /= l
    nz /= l
    if (inside && nx * ((a[0] + b[0] + c[0]) / 3 - inside[0]) + ny * ((a[1] + b[1] + c[1]) / 3 - inside[1]) + nz * ((a[2] + b[2] + c[2]) / 3 - inside[2]) < 0) {
      nx = -nx
      ny = -ny
      nz = -nz
    }
    this.c.set(hex)
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2])
      this.nor.push(nx, ny, nz)
      this.col.push(this.c.r, this.c.g, this.c.b)
      this.mark.push(this.bx, this.by, this.bz, this.bh)
    }
  }

  /** A tapered prism (no caps unless asked), `sides` quads, rotated by `rot` */
  prism(x: number, z: number, y0: number, y1: number, r0: number, r1: number, sides: number, hex: string, rot = 0, capHex?: string): void {
    const mid = [x, (y0 + y1) / 2, z]
    for (let i = 0; i < sides; i++) {
      const a0 = rot + (i / sides) * Math.PI * 2
      const a1 = rot + ((i + 1) / sides) * Math.PI * 2
      const p00 = [x + Math.cos(a0) * r0, y0, z + Math.sin(a0) * r0]
      const p10 = [x + Math.cos(a1) * r0, y0, z + Math.sin(a1) * r0]
      const p01 = [x + Math.cos(a0) * r1, y1, z + Math.sin(a0) * r1]
      const p11 = [x + Math.cos(a1) * r1, y1, z + Math.sin(a1) * r1]
      this.tri(p00, p10, p11, hex, mid)
      this.tri(p00, p11, p01, hex, mid)
      if (capHex) this.tri(p01, p11, [x, y1, z], capHex, mid)
    }
  }

  /** A pyramid roof: `sides` triangles from a ring at y0 up to an apex at y1 */
  roof(x: number, z: number, y0: number, y1: number, r: number, sides: number, hex: string, rot = 0): void {
    const mid = [x, y0, z]
    for (let i = 0; i < sides; i++) {
      const a0 = rot + (i / sides) * Math.PI * 2
      const a1 = rot + ((i + 1) / sides) * Math.PI * 2
      this.tri([x + Math.cos(a0) * r, y0, z + Math.sin(a0) * r], [x + Math.cos(a1) * r, y0, z + Math.sin(a1) * r], [x, y1, z], hex, mid)
    }
  }

  /** A flat vertical quad of width w centred on (x, z), facing yaw, from y0 to y1 */
  panel(x: number, z: number, y0: number, y1: number, w: number, yaw: number, hex: string): void {
    const dx = Math.cos(yaw) * (w / 2)
    const dz = Math.sin(yaw) * (w / 2)
    this.tri([x - dx, y0, z - dz], [x + dx, y0, z + dz], [x + dx, y1, z + dz], hex, null)
    this.tri([x - dx, y0, z - dz], [x + dx, y1, z + dz], [x - dx, y1, z - dz], hex, null)
  }

  /** A box of half sizes hx (along yaw) and hz, with 4 sides and a top: 10 triangles */
  box(x: number, z: number, y0: number, y1: number, hx: number, hz: number, yaw: number, hex: string): void {
    const c = Math.cos(yaw)
    const s = Math.sin(yaw)
    const at = (u: number, v: number, y: number) => [x + u * c - v * s, y, z + u * s + v * c]
    const mid = [x, (y0 + y1) / 2, z]
    const co = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]]
    for (let i = 0; i < 4; i++) {
      const [u0, v0] = co[i]
      const [u1, v1] = co[(i + 1) % 4]
      this.tri(at(u0, v0, y0), at(u1, v1, y0), at(u1, v1, y1), hex, mid)
      this.tri(at(u0, v0, y0), at(u1, v1, y1), at(u0, v0, y1), hex, mid)
    }
    this.tri(at(-hx, -hz, y1), at(hx, -hz, y1), at(hx, hz, y1), hex, mid)
    this.tri(at(-hx, -hz, y1), at(hx, hz, y1), at(-hx, hz, y1), hex, mid)
  }

  /** A blade in rotor-plane coordinates (a = up at angle 0, b = across): 2 triangles, hub-relative, turned in the vertex shader */
  blade(hub: number[], yaw: number, phase: number, ang: number, r: number, hex: string, axis: number[]): void {
    const d = [Math.cos(ang), Math.sin(ang)]
    const w = [-Math.sin(ang), Math.cos(ang)]
    const corners = [
      [0.6 * d[0] - 1.7 * w[0], 0.6 * d[1] - 1.7 * w[1]],
      [0.6 * d[0] + 1.7 * w[0], 0.6 * d[1] + 1.7 * w[1]],
      [r * d[0] + 0.3 * w[0], r * d[1] + 0.3 * w[1]],
      [r * d[0] - 0.3 * w[0], r * d[1] - 0.3 * w[1]],
    ]
    this.c.set(hex)
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.pos.push(hub[0], hub[1], hub[2])
      this.nor.push(axis[0], axis[1], axis[2])
      this.col.push(this.c.r, this.c.g, this.c.b)
      this.mark.push(this.bx, this.by, this.bz, this.bh)
      this.hub.push(hub[0], hub[1], hub[2], yaw)
      this.loc.push(corners[i][0], corners[i][1], phase)
    }
  }

  geometry(blades: boolean): THREE.BufferGeometry | null {
    if (!this.pos.length) return null
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('aMark', new THREE.Float32BufferAttribute(this.mark, 4))
    if (blades) {
      g.setAttribute('aHub', new THREE.Float32BufferAttribute(this.hub, 4))
      g.setAttribute('aLoc', new THREE.Float32BufferAttribute(this.loc, 3))
    }
    return g
  }

  get tris(): number {
    return this.pos.length / 9
  }
}

/** Metres a mark's foot sinks into the ground: the far mesh is coarser than the DEM sample, so nothing floats */
export const MARK_SINK_M = 10

export interface MarkGeometry {
  solid: THREE.BufferGeometry | null
  blades: THREE.BufferGeometry | null
  marks: number
  tris: number
  /** Marks left out for want of a ground height */
  noGround: number
}

/** One kind's pieces at a foot (x, y, z) with the mark's own height (0 = the kind's usual) */
function addMark(s: Tris, b: Tris, m: Mark, y: number): void {
  const sink = y - MARK_SINK_M
  const yaw = hash(Math.floor(m.x / 6000), Math.floor(m.z / 6000)) * Math.PI * 2
  const spin = hash(m.x, m.z)
  switch (m.k) {
    case 'w': {
      // OSM height is the tip height; a hub stands at about 0.7 of it (the near kit's rule)
      const hub = m.h > 30 && m.h < 250 ? m.h * 0.7 : 90
      const r = hub * 0.55
      s.at(m.x, y, m.z, hub + r)
      s.prism(m.x, m.z, sink, y + hub, 3.4, 1.7, 6, '#eceeef', yaw)
      s.box(m.x, m.z, y + hub - 2, y + hub + 2.2, 5.5, 1.8, yaw, '#e3e6e8')
      const axis = [Math.cos(yaw), 0, Math.sin(yaw)]
      b.at(m.x, y, m.z, hub + r)
      const h = [m.x + axis[0] * 6, y + hub + 0.4, m.z + axis[2] * 6]
      for (let i = 0; i < 3; i++) b.blade(h, yaw, spin, (i / 3) * Math.PI * 2, r, '#f4f5f6', axis)
      break
    }
    case 'p': {
      const H = m.h > 15 && m.h < 200 ? m.h : 46
      s.at(m.x, y, m.z, H)
      s.prism(m.x, m.z, sink, y + H, 4.2, 0.9, 4, '#7f878d', yaw + Math.PI / 4)
      s.panel(m.x, m.z, y + H * 0.8, y + H * 0.8 + 2.4, 24, yaw, '#6f777d')
      s.panel(m.x, m.z, y + H * 0.6, y + H * 0.6 + 2.2, 17, yaw, '#6f777d')
      break
    }
    case 'l': {
      s.at(m.x, y, m.z, 12)
      s.prism(m.x, m.z, sink, y + 12, 0.95, 0.6, 4, '#707a76', yaw)
      s.panel(m.x, m.z, y + 10, y + 11.4, 5, yaw, '#4f5a56')
      break
    }
    case 'b': {
      const H = m.h > 10 && m.h < 120 ? m.h : 28
      const shaft = H * 0.72
      s.at(m.x, y, m.z, H)
      s.prism(m.x, m.z, sink, y + shaft, 3.6, 3.2, 4, '#d6c7a9', yaw + Math.PI / 4)
      s.roof(m.x, m.z, y + shaft, y + H, 3.7, 4, '#a4614c', yaw + Math.PI / 4)
      break
    }
    case 'h': {
      const H = m.h > 8 && m.h < 100 ? m.h : 30
      s.at(m.x, y, m.z, H)
      s.prism(m.x, m.z, sink, y + H * 0.8, 3.8, 2.5, 6, '#f1eee6', yaw)
      s.prism(m.x, m.z, y + H * 0.8, y + H * 0.93, 2.7, 2.7, 6, '#d8e8ee', yaw)
      s.roof(m.x, m.z, y + H * 0.93, y + H, 3, 6, '#b0453a', yaw)
      break
    }
    case 't': {
      const H = m.h > 10 && m.h < 100 ? m.h : 36
      const tank = H * 0.28
      s.at(m.x, y, m.z, H)
      s.prism(m.x, m.z, sink, y + H - tank, 1.9, 1.9, 6, '#c9c3b6', yaw)
      s.prism(m.x, m.z, y + H - tank, y + H - tank * 0.2, 4.6, 6.2, 8, '#d3cdc0', yaw)
      s.roof(m.x, m.z, y + H - tank * 0.2, y + H, 6.2, 8, '#8f8a80', yaw)
      break
    }
    case 'm': {
      const H = m.h > 15 && m.h < 400 ? m.h : 60
      s.at(m.x, y, m.z, H)
      s.prism(m.x, m.z, sink, y + H * 0.88, 1.5, 0.7, 4, '#b9bec2', yaw)
      s.prism(m.x, m.z, y + H * 0.88, y + H, 0.7, 0.35, 4, '#c4513f', yaw)
      s.panel(m.x, m.z, y + H * 0.7, y + H * 0.7 + 1.6, 7, yaw, '#9aa0a5')
      break
    }
  }
}

/** The merged geometry of marks standing at `groundAt` heights (null = no height known: the mark is left out) */
export function buildMarkGeometry(marks: readonly Mark[], groundAt: (x: number, z: number) => number | null): MarkGeometry {
  const s = new Tris()
  const b = new Tris()
  let n = 0
  let noGround = 0
  for (const m of marks) {
    const y = groundAt(m.x, m.z)
    if (y === null) {
      noGround++
      continue
    }
    addMark(s, b, m, y)
    n++
  }
  return { solid: s.geometry(false), blades: b.geometry(true), marks: n, tris: s.tris + b.tris, noGround }
}
