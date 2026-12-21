// Churches from the OpenMapTiles `poi` layer (class place_of_worship), snapped to their
// footprint, styled by region, with a tower taller than the houses around: the landmark a
// rider sees from the road. Places of worship named as mosques, synagogues or temples are
// left as plain buildings (the tiles carry no religion tag, so we don't guess a church).

import { hexToLinear, minAreaRect, ROUTE_HALF_M, TriBuilder, type Rect, type Rgb } from './buildings'
import { CLEAR_BEND_M, CLEAR_MARGIN_M } from './road-clearance'
import type { RouteIndex } from './route-index'
import { tangentAt, type Track } from './route-track'
import { countryOf, type HouseZone } from './zones'

export type TowerTop =
  | 'slate-spire' | 'onion' | 'bell-cage' | 'espadana' | 'pyramid' | 'brick-cap' | 'granite-spire' | 'tall-spire' | 'imperial-dome'

export interface ChurchStyle {
  top: TowerTop
  walls: string
  tower: string
  roof: string
  spire: string
  /** Polychrome glazed tiles in a pattern (the clocher comtois) */
  tiles?: string[]
}

/** Not a church: the place of worship's name says so */
const NOT_CHURCH = /mosqu|mezquit|moschee|moskee|masjid|mescit|camii|džamij|synagog|sinagog|temple|tempio|mandir|gurdwara|pagod|shrine|kingdom hall|مسجد|جامع|मंदिर|寺|神社/i

/**
 * Where a European church tower is out of place among the houses (mostly mosques, temples and
 * shrines there): no church is built rather than the wrong building. Their own landmarks
 * (minarets, kasbah towers, temple props) are the environment artist's props (the plan, #31-35)
 */
const NO_CHURCH = new Set<HouseZone>(['maghreb', 'sahara-mud', 'arabia', 'india', 'east-asia', 'japan', 'central-asia', 'southeast-asia'])
export function churchFits(zone: HouseZone): boolean {
  return !NO_CHURCH.has(zone)
}
export function isChurchName(name: string): boolean {
  return !NOT_CHURCH.test(name)
}

/**
 * Keep a churchyard and its near roadside approaches open to the rider.
 * Index buffered points too, even when the adjoining tile draws the church.
 * Queried only while placing generated vegetation, never during a frame.
 */
export function churchSightlines(points: readonly { x: number; z: number; name: string }[] = []) {
  const reach = 54
  const bins = new Map<number, (typeof points)[number][]>()
  const key = (i: number, j: number) => i * 1_000_003 + j
  for (const p of points) {
    if (!p.name || !isChurchName(p.name) || !Number.isFinite(p.x) || !Number.isFinite(p.z)) continue
    const ix = Math.floor(p.x / reach)
    const iz = Math.floor(p.z / reach)
    for (let i = ix - 1; i <= ix + 1; i++) for (let j = iz - 1; j <= iz + 1; j++) {
      const k = key(i, j)
      const bin = bins.get(k)
      if (bin) bin.push(p)
      else bins.set(k, [p])
    }
  }
  if (!bins.size) return undefined
  return (x: number, z: number, roadM = 0): boolean => {
    const near = bins.get(key(Math.floor(x / reach), Math.floor(z / reach)))
    if (!near) return false
    const radius = roadM <= 15 ? reach : 27
    for (const p of near) if ((x - p.x) ** 2 + (z - p.z) ** 2 <= radius * radius) return true
    return false
  }
}

/** The church a zone builds (Alpine onion domes in Austria, Bavaria and South Tyrol, spires elsewhere) */
export function churchStyleFor(zone: HouseZone, lng: number, lat: number): ChurchStyle {
  const c = countryOf(lng, lat)
  switch (zone) {
    case 'alpine-chalet':
    case 'alpine-valley':
      return c === 'AT' || c === 'DE' || (c === 'IT' && lat > 46.3)
        ? { top: 'onion', walls: '#f2eee6', tower: '#f2eee6', roof: '#5a5f6b', spire: '#3f6b5a' }
        : { top: 'slate-spire', walls: '#e8e2d6', tower: '#d9d2c4', roof: '#4c5260', spire: '#3f4552' }
    case 'provence':
      return { top: 'bell-cage', walls: '#e3cfa6', tower: '#d8c296', roof: '#c46a3c', spire: '#2a2a2e' }
    case 'spain-med':
    case 'castile':
      return { top: 'espadana', walls: zone === 'castile' ? '#cdb68f' : '#f4f1ea', tower: zone === 'castile' ? '#c4a77c' : '#efe9dc', roof: '#b5603a', spire: '#b5603a' }
    case 'lombardy':
      return { top: 'brick-cap', walls: '#e7b98a', tower: '#a5523a', roof: '#b9653f', spire: '#a95a39' }
    case 'brittany':
      return { top: 'granite-spire', walls: '#a9a39a', tower: '#9a948b', roof: '#3f4552', spire: '#8e8980' }
    case 'alsace-germany':
      return { top: 'tall-spire', walls: '#e9c9a1', tower: '#d9b48a', roof: '#a24a32', spire: '#3b3f4a' }
    case 'franche-comte':
      return { top: 'imperial-dome', walls: '#e6dfcf', tower: '#ddd5c3', roof: '#8e4a32', spire: '#3f6b5a', tiles: ['#426354', '#c19a55', '#934936', '#394147'] }
    case 'flanders':
      return { top: 'slate-spire', walls: '#a5523a', tower: '#9a4a35', roof: '#3b3a3f', spire: '#3b3a3f' }
    case 'pyrenees':
    case 'basque':
      return { top: 'pyramid', walls: '#efece4', tower: '#d8d2c6', roof: zone === 'basque' ? '#b4553a' : '#4c5260', spire: zone === 'basque' ? '#b4553a' : '#4c5260' }
    default:
      return { top: 'slate-spire', walls: '#e6e0d4', tower: '#d6cdbd', roof: '#5a6070', spire: '#3f4552' }
  }
}

/** Tower height: always above the roofs around it (by 12 m), at least 26 m, more for big churches */
export function towerHeight(houseTopsAround: number, footprintArea: number): number {
  const base = Math.max(26, houseTopsAround + 12)
  return Math.min(70, base + (footprintArea > 600 ? 8 : 0))
}

/** The church's whole footprint with its tower (the tower stands just off the -u end, or +u) */
export function churchProbes(rect: Rect, towerEnd: -1 | 1 = -1): Array<[number, number]> {
  const tw = Math.max(2.6, Math.min(4, rect.d * 0.42))
  const reach = rect.w / 2 + tw * 1.6
  const out: Array<[number, number]> = []
  for (const a of [-0.5, 0, 0.5]) for (const b of [-0.5, 0.5]) out.push([rect.cx + a * rect.w * rect.ux - b * rect.d * rect.uz, rect.cz + a * rect.w * rect.uz + b * rect.d * rect.ux])
  for (const b of [-tw, tw]) out.push([rect.cx + towerEnd * reach * rect.ux - b * rect.uz, rect.cz + towerEnd * reach * rect.uz + b * rect.ux])
  return out
}

/**
 * A real church may stand right at the edge of our asphalt (village streets are narrower than
 * our road is drawn, and the church is the landmark), but not in the road-clearance corridor (the
 * asphalt, its margin and a bend's extra) nor under its eaves: its walls clear our centre line by
 * this. It was 3.1 m, inside the corridor, until 2026-10-12: the chunk's footprint test dropped
 * every church built that close (Etrepigney's Saint-Etienne, 3.5 m off the road, never showed)
 */
export const CHURCH_CLEAR_M = ROUTE_HALF_M + CLEAR_MARGIN_M + CLEAR_BEND_M + 0.6 + 0.1

/** A church is moved at most this far to clear a road (the nudge off our centre line, then the footprint test) */
export const CHURCH_MAX_PUSH_M = 9

/**
 * A church the footprint test still finds in a carriageway's way (a side road, a bend) is pushed
 * away from `from` (the nearest road point) in half-metre steps, also trying 40 degrees to
 * either side, to at most `maxPush` metres from where the nudge left it. Null when nothing clears
 */
export function pushChurchClear(rect: Rect, blocked: (r: Rect) => boolean, from: { x: number; z: number }, maxPush = CHURCH_MAX_PUSH_M): Rect | null {
  if (!blocked(rect)) return rect
  const ax = rect.cx - from.x
  const az = rect.cz - from.z
  const len = Math.hypot(ax, az) || 1
  for (let d = 0.5; d <= maxPush + 1e-9; d += 0.5) {
    for (const turn of [0, 0.7, -0.7]) {
      const c = Math.cos(turn)
      const s = Math.sin(turn)
      const r = { ...rect, cx: rect.cx + ((ax * c - az * s) / len) * d, cz: rect.cz + ((ax * s + az * c) / len) * d }
      if (!blocked(r)) return r
    }
  }
  return null
}

/** Towers this tall carry a clock face on each side */
export const CLOCK_MIN_M = 26

export interface Dial {
  centre: number[]
  normal: number[]
  radius: number
}

export interface ChurchInput {
  dials?: Dial[]
  rect: Rect
  /** The tower stands at this end of the nave (-1: the -u end, 1: the +u end); away from the road */
  towerEnd?: -1 | 1
  /** Ground heights at the 4 corners and the centre */
  ground: number[]
  towerH: number
  rnd: () => number
  details: boolean
}

/** A church into the builder: nave, steep roof, tower at one end with its regional top */
export function addChurch(G: TriBuilder, style: ChurchStyle, { rect: r0, ground, towerH, details, dials, towerEnd = -1 }: ChurchInput): void {
  // Mirror the frame so the tower end is always local -u
  const rect = towerEnd === 1 ? { ...r0, ux: -r0.ux, uz: -r0.uz } : r0
  const { w, d, ux, uz, cx, cz } = rect
  const c = hexToLinear
  const walls = c(style.walls)
  const towerC = c(style.tower)
  const roofC = c(style.roof)
  const spireC = c(style.spire)
  const dark: Rgb = c('#2c3542')
  const g0 = Math.min(...ground)
  const g1 = Math.max(...ground)
  const P = (lx: number, ly: number, lz: number) => [cx + lx * ux - lz * uz, g0 + ly, cz + lx * uz + lz * ux]
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, col: Rgb, top?: Rgb) => {
    G.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), col)
    G.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), col)
    G.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), col)
    G.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), col)
    if (top) G.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), top)
  }
  const pyramid = (x: number, z: number, half: number, y0: number, y1: number, col: Rgb, sides = 4) => {
    for (let k = 0; k < sides; k++) {
      const a0 = Math.PI / 4 + (k / sides) * Math.PI * 2
      const a1 = Math.PI / 4 + ((k + 1) / sides) * Math.PI * 2
      const r = half * Math.SQRT2
      G.tri(P(x + Math.cos(a0) * r, y0, z + Math.sin(a0) * r), P(x + Math.cos(a1) * r, y0, z + Math.sin(a1) * r), P(x, y1, z), col)
    }
  }
  /** A lathe (radius, height) profile around (x, z) with `sides` faces; colour per ring and face */
  const lathe = (x: number, z: number, prof: Array<[number, number]>, sides: number, colour: (ring: number, face: number, strip: number) => Rgb, rot = Math.PI / 4, strips = 1) => {
    for (let k = 1; k < prof.length; k++) {
      for (let j = 0; j < sides; j++) {
        const a0 = rot + (j / sides) * Math.PI * 2
        const a1 = rot + ((j + 1) / sides) * Math.PI * 2
        const [r0, y0] = prof[k - 1]
        const [r1, y1] = prof[k]
        const u = Math.cos(a0), v = Math.sin(a0)
        const du = Math.cos(a1) - u, dv = Math.sin(a1) - v
        const point = (t: number, radius: number, h: number) => P(x + (u + du * t) * radius, h, z + (v + dv * t) * radius)
        for (let i = 0; i < strips; i++) {
          const a = i / strips, b = (i + 1) / strips
          G.quad(point(a, r0, y0), point(b, r0, y0), point(b, r1, y1), point(a, r1, y1), colour(k, j, i))
        }
      }
    }
  }
  const hw = w / 2
  const hd = d / 2
  const base = g1 - g0 + 0.3
  // Nave: tall walls and a steep roof
  const naveH = base + Math.max(8, Math.min(14, d * 0.9))
  box(-hw, hw, -1, naveH, -hd, hd, walls)
  const ridge = naveH + hd * 0.9
  G.quad(P(-hw - 0.4, naveH - 0.3, hd + 0.4), P(hw + 0.4, naveH - 0.3, hd + 0.4), P(hw + 0.4, ridge, 0), P(-hw - 0.4, ridge, 0), roofC)
  G.quad(P(hw + 0.4, naveH - 0.3, -hd - 0.4), P(-hw - 0.4, naveH - 0.3, -hd - 0.4), P(-hw - 0.4, ridge, 0), P(hw + 0.4, ridge, 0), roofC)
  G.tri(P(-hw, naveH, hd), P(-hw, naveH, -hd), P(-hw, ridge, 0), walls)
  G.tri(P(hw, naveH, -hd), P(hw, naveH, hd), P(hw, ridge, 0), walls)
  if (details) {
    // Pointed lancet nave windows & stepped masonry buttresses between bays
    for (let u = -hw + 3; u < hw - 3; u += 4.5) {
      for (const sz of [1, -1]) {
        const zFace = sz * (hd + 0.05)
        // Recessed paired panes and a limestone sill. Face both sides
        // of the nave outwards and keep them inside the buttresses.
        const panel = (u0: number, u1: number, y0: number, y1: number, col: Rgb, lift: number) => {
          const pt = (v: number, y: number) => P(u + v * sz, base + y, zFace + sz * lift)
          G.quad(pt(u0, y0), pt(u1, y0), pt(u1, y1), pt(u0, y1), col)
        }
        const brick = style.top === 'brick-cap'
        const glass = c(brick || style.top === 'espadana' ? '#526877' : '#49617b')
        panel(-.39, -.06, 2.92, 6.27, glass, .024)
        panel(.06, .39, 2.92, 6.27, glass, .024)
        panel(-.59, .59, 2.61, 2.8, c(brick ? '#b66d50' : '#d7c8aa'), .075)
        panel(-.48, .48, 4.65, 4.73, towerC, .048)
        const a = (du: number, y: number) => P(u + du, y, zFace)
        if (sz > 0) {
          G.quad(a(-0.48, base + 2.8), a(0.48, base + 2.8), a(0.48, base + 6.4), a(-0.48, base + 6.4), dark)
          G.tri(a(-0.48, base + 6.4), a(0.48, base + 6.4), a(0, base + 7.25), dark)
        } else {
          G.quad(a(0.48, base + 2.8), a(-0.48, base + 2.8), a(-0.48, base + 6.4), a(0.48, base + 6.4), dark)
          G.tri(a(0.48, base + 6.4), a(-0.48, base + 6.4), a(0, base + 7.25), dark)
        }
      }
    }
    for (let u = -hw + 0.8; u <= hw - 0.8; u += 4.5) {
      box(u - 0.24, u + 0.24, -0.6, naveH * 0.78, hd, hd + 0.34, towerC, roofC)
      box(u - 0.24, u + 0.24, -0.6, naveH * 0.78, -hd - 0.34, -hd, towerC, roofC)
    }
    // East gable rose window & arched chancel portal (+hw end, opposite the tower)
    const roseY = naveH - 1.4
    const roseR = Math.min(1.5, hd * 0.32)
    for (let k = 0; k < 10; k++) {
      const a0 = (k / 10) * Math.PI * 2
      const a1 = ((k + 1) / 10) * Math.PI * 2
      G.tri(P(hw + 0.06, roseY, 0), P(hw + 0.06, roseY + Math.sin(a0) * roseR, Math.cos(a0) * roseR), P(hw + 0.06, roseY + Math.sin(a1) * roseR, Math.cos(a1) * roseR), dark)
    }
  }
  // Espadaña (Spain, small churches): a bell gable rising over the west front instead of a tower
  const tw = Math.max(2.6, Math.min(4, d * 0.42))
  const tx = -hw - tw * 0.6
  if (style.top === 'espadana' && w * d < 500) {
    const top = ridge + 6
    G.quad(P(-hw - 0.2, naveH, hd * 0.75), P(-hw - 0.2, naveH, -hd * 0.75), P(-hw - 0.2, top, -hd * 0.45), P(-hw - 0.2, top, hd * 0.45), towerC)
    G.quad(P(-hw - 0.8, naveH, -hd * 0.75), P(-hw - 0.8, naveH, hd * 0.75), P(-hw - 0.8, top, hd * 0.45), P(-hw - 0.8, top, -hd * 0.45), towerC)
    G.quad(P(-hw - 0.8, top, -hd * 0.45), P(-hw - 0.8, top, hd * 0.45), P(-hw - 0.2, top, hd * 0.45), P(-hw - 0.2, top, -hd * 0.45), towerC)
    for (const zz of [-hd * 0.22, hd * 0.22]) G.quad(P(-hw - 0.85, top - 3.6, zz - 0.6), P(-hw - 0.85, top - 3.6, zz + 0.6), P(-hw - 0.85, top - 1.2, zz + 0.6), P(-hw - 0.85, top - 1.2, zz - 0.6), dark)
    if (details) {
      // Paired bronze bells below a terracotta coping. Stay within the
      // existing gable width even on tiny rural chapels.
      const bronze = c('#a07947')
      for (const z of [-hd * .22, hd * .22]) {
        const r = Math.min(.43, hd * .15)
        const bell = (y: number, dz: number) => P(-hw - .89, top - y, z + dz * r)
        G.quad(bell(2.94,-1),bell(2.94,1),bell(1.87,.5),bell(1.87,-.5),bronze)
        G.tri(bell(3.21,0),bell(2.95,.28),bell(2.95,-.28), bronze)
      }
      box(-hw - .93, -hw - .11, top, top + .23, -hd * .49, hd * .49, roofC, roofC)
    }
    return
  }
  // Tower at the west end (the -u end), square, cornice belt, twin arched belfry louvers, then the regional top
  const shaftTop = base + towerH * (style.top === 'tall-spire' || style.top === 'granite-spire' ? 0.5 : style.top === 'slate-spire' ? 0.6 : style.top === 'imperial-dome' || style.top === 'onion' ? 0.68 : 0.85)
  box(tx - tw, tx + tw, -1, shaftTop, -tw, tw, towerC)
  box(tx - tw - 0.14, tx + tw + 0.14, shaftTop - 0.32, shaftTop, -tw - 0.14, tw + 0.14, walls, roofC)
  for (const [fx, fz, nx, nz] of [[0, 1, 0, 1], [0, -1, 0, -1], [1, 0, 1, 0], [-1, 0, -1, 0]] as const) {
    const ox = tx + fx * (tw + 0.05)
    const oz = fz * (tw + 0.05)
    // Tangent × up points out on every face, including the west and
    // north faces that used to lose their clock and shutters to culling.
    const a = (s: number, y: number, lift = 0) => P(ox + nz * s + nx * lift, y, oz - nx * s + nz * lift)
    if (details && (style.top === 'brick-cap' || style.top === 'imperial-dome' || style.top === 'slate-spire')) {
      const band = c(style.top === 'brick-cap' ? '#e7bf94' : '#cbb799')
      for (const h of [shaftTop - 4.93, shaftTop - 4.68]) {
        G.quad(a(-tw,h),a(tw,h),a(tw,h + .13),a(-tw,h + .13),band)
      }
      // The belfry reveals are set above the dial, inside the cornice.
      for (const off of [-.52,.52]) {
        for (const y of [shaftTop - 3.94, shaftTop - 3.26, shaftTop - 2.58]) {
          const slat = (u: number, v: number) => a(u, v, .018)
          G.quad(slat(off-.32,y),slat(off+.32,y),slat(off+.32,y+.14),slat(off-.32,y+.14),spireC)
        }
      }
    }
    for (const off of [-0.52, 0.52]) {
      G.quad(a(off - 0.32, shaftTop - 4.5), a(off + 0.32, shaftTop - 4.5), a(off + 0.32, shaftTop - 1.55), a(off - 0.32, shaftTop - 1.55), dark)
      G.tri(a(off - 0.32, shaftTop - 1.55), a(off + 0.32, shaftTop - 1.55), a(off, shaftTop - 1.05), dark)
    }
    if (details && towerH >= CLOCK_MIN_M) {
      // Clock: a white dial with two dark hands, under the belfry
      const cy = shaftTop - 7
      const R = Math.min(1.1, tw * 0.45)
      const white: Rgb = c('#f4f1ea')
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * Math.PI * 2
        const a1 = ((k + 1) / 12) * Math.PI * 2
        G.tri(a(0, cy), a(Math.cos(a0) * R, cy + Math.sin(a0) * R), a(Math.cos(a1) * R, cy + Math.sin(a1) * R), white)
      }
      if (dials) {
        dials.push({ centre: a(0, cy, .036), normal: [nx * ux - nz * uz, 0, nx * uz + nz * ux], radius: R })
        continue
      }
      const hand = (u: number, v: number) => a(u, cy + v, .025)
      G.quad(hand(-.06, 0), hand(.06, 0), hand(.06, R * .85), hand(-.06, R * .85), dark)
      G.quad(hand(0, -.06), hand(R * .6, -.06), hand(R * .6, .06), hand(0, .06), dark)
    }
  }
  const tipY = base + towerH
  const finial = (fy: number) => {
    if (!details) return
    box(tx - 0.045, tx + 0.045, fy - 0.1, fy + 1.15, -0.045, 0.045, dark)
    box(tx - 0.36, tx + 0.36, fy + 0.68, fy + 0.78, -0.04, 0.04, dark)
  }
  switch (style.top) {
    case 'slate-spire':
    case 'granite-spire':
    case 'tall-spire':
      pyramid(tx, 0, tw * 1.05, shaftTop, tipY, spireC, style.top === 'slate-spire' ? 4 : 8)
      if (style.top === 'granite-spire') for (const [px, pz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) pyramid(tx + px * tw * 0.85, pz * tw * 0.85, 0.4, shaftTop, shaftTop + 3, spireC)
      finial(tipY)
      break
    case 'pyramid':
    case 'brick-cap': {
      const capTop = shaftTop + tw * (style.top === 'brick-cap' ? 1.2 : 1.6)
      pyramid(tx, 0, tw * 1.15, shaftTop, capTop, spireC)
      finial(capTop)
      break
    }
    case 'onion':
      lathe(tx, 0, [[tw, shaftTop], [tw * 1.15, shaftTop + 1.5], [tw * 0.6, shaftTop + 3.5], [tw * 0.35, shaftTop + 4.5], [tw * 0.7, shaftTop + 5.5], [tw * 0.9, shaftTop + 6.8], [tw * 0.45, shaftTop + 8.6], [0.2, shaftTop + 9.6], [0.15, tipY]], 12, () => spireC, 0)
      finial(tipY)
      break
    case 'imperial-dome': {
      // Clocher comtois: a square bell-shaped dome, a lantern, a small bulb and the cross spike,
      // in glazed tiles laid in chevrons
      const tiles = (style.tiles ?? [style.spire]).map(c)
      const strips = details ? 8 : 1
      const pat = (ring: number, _face: number, strip: number) => {
        const chevron = Math.min(strip, strips - 1 - strip)
        return tiles[(ring + chevron) % tiles.length]
      }
      const unit = (tipY - shaftTop) / 9
      const h = (v: number) => shaftTop + v * unit
      lathe(tx, 0, [[tw * 1.02, shaftTop], [tw * 1.08, h(0.8)], [tw * 0.95, h(2.2)], [tw * 0.7, h(3.4)], [tw * 0.42, h(4.4)], [tw * 0.3, h(5.0)]], 4, pat, Math.PI / 4, strips)
      box(tx - tw * 0.3, tx + tw * 0.3, h(5.0), h(6.6), -tw * 0.3, tw * 0.3, towerC)
      lathe(tx, 0, [[tw * 0.36, h(6.6)], [tw * 0.4, h(7.2)], [tw * 0.22, h(8.2)], [0.12, h(8.8)], [0.08, tipY]], 4, pat, Math.PI / 4, strips)
      finial(tipY)
      break
    }
    case 'bell-cage': {
      // Provence: a flat-topped campanile with a wrought-iron cage: four curved ribs and a ring
      const iron: Rgb = spireC
      const top = shaftTop + 0.4
      box(tx - tw - 0.2, tx + tw + 0.2, shaftTop, top, -tw - 0.2, tw + 0.2, towerC, towerC)
      const ribs: Array<[number, number]> = [[tw * 0.8, top], [tw * 0.95, top + 1.6], [tw * 0.6, top + 3.2], [0.1, top + 4.2]]
      for (let j = 0; j < 4; j++) {
        const a = Math.PI / 4 + (j / 4) * Math.PI * 2
        for (let k = 1; k < ribs.length; k++) {
          const [r0, y0] = ribs[k - 1]
          const [r1, y1] = ribs[k]
          const n = [-Math.sin(a) * 0.08, Math.cos(a) * 0.08]
          G.quad(P(tx + Math.cos(a) * r0 - n[0], y0, Math.sin(a) * r0 - n[1]), P(tx + Math.cos(a) * r0 + n[0], y0, Math.sin(a) * r0 + n[1]), P(tx + Math.cos(a) * r1 + n[0], y1, Math.sin(a) * r1 + n[1]), P(tx + Math.cos(a) * r1 - n[0], y1, Math.sin(a) * r1 - n[1]), iron)
        }
      }
      lathe(tx, 0, [[tw * 0.95, top + 1.5], [tw * 0.95, top + 1.7]], 8, () => iron, 0)
      G.quad(P(tx - 0.05, top + 4.2, 0), P(tx + 0.05, top + 4.2, 0), P(tx + 0.05, top + 5.6, 0), P(tx - 0.05, top + 5.6, 0), iron)
      break
    }
    case 'espadana':
      // A big Spanish church: a square tower with a low tile pyramid
      pyramid(tx, 0, tw * 1.1, shaftTop, shaftTop + tw * 1.1, spireC)
      break
  }
}

/**
 * A nave smaller than its footprint's bounding rectangle (a cross-shaped church, a nave with an
 * apse and a vestry) can stand anywhere inside that rectangle: the spot nearest the footprint's
 * centre whose probes clear `clear` from the road, else the one that gets furthest from it
 */
export function slideNave(full: Rect, nave: Rect, probes: (r: Rect) => Array<[number, number]>, distance: (x: number, z: number) => number, clear: number): Rect {
  const su = Math.max(0, (full.w - nave.w) / 2)
  const sv = Math.max(0, (full.d - nave.d) / 2)
  if (su < 0.5 && sv < 0.5) return nave
  const at = (du: number, dv: number): Rect => ({ ...nave, cx: full.cx + du * full.ux - dv * full.uz, cz: full.cz + du * full.uz + dv * full.ux })
  let best = nave
  let bestScore = -Infinity
  let bestMove = Infinity
  // Offsets from the centre, 0 included, every metre along the nave and every half metre across
  const steps = (slack: number, step: number) => {
    const out = [0]
    for (let d = step; d <= slack + 1e-9; d += step) out.push(d, -d)
    if (slack % step > 1e-9) out.push(slack, -slack)
    return out
  }
  for (const du of steps(su, 1)) {
    for (const dv of steps(sv, 0.5)) {
      const r = at(du, dv)
      const score = Math.min(clear, ...probes(r).map(([px, pz]) => distance(px, pz)))
      const move = Math.hypot(du, dv)
      // Clearing the road wins; among equals the smallest move from the centre
      if (score > bestScore + 1e-6 || (Math.abs(score - bestScore) <= 1e-6 && move < bestMove)) {
        best = r
        bestScore = score
        bestMove = move
      }
    }
  }
  return best
}

/**
 * The smallest move of a church (any direction, half-metre rings out to `maxPush`) after which
 * every probe clears `clear`. nudgeOffRoad pushes away from the nearest road vertex and can
 * swing between the two sides of a diagonal street; this searches instead. Null when none does
 */
export function moveClear(rect: Rect, probes: (r: Rect) => Array<[number, number]>, distance: (x: number, z: number) => number, clear: number, maxPush: number): Rect | null {
  const ok = (r: Rect) => probes(r).every(([px, pz]) => distance(px, pz) >= clear)
  if (ok(rect)) return rect
  for (let m = 0.5; m <= maxPush + 1e-9; m += 0.5) {
    let best: Rect | null = null
    let bestMin = -Infinity
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2
      const r = { ...rect, cx: rect.cx + Math.cos(a) * m, cz: rect.cz + Math.sin(a) * m }
      if (!ok(r)) continue
      const min = Math.min(...probes(r).map(([px, pz]) => distance(px, pz)))
      if (min > bestMin) { best = r; bestMin = min }
    }
    if (best) return best
  }
  return null
}

/**
 * Where a church stands. With its OSM footprint it stays there, nudged up to 3 m off our road
 * when the street is narrower than our road is drawn; without one, a village-sized church is
 * laid along the nearest road and pushed off it. The tower goes at the end away from the road.
 * Null when it can't stand clear of our road
 */
export function placeChurch(foot: Array<[number, number]> | null, x: number, z: number, track: Track, index: RouteIndex): { rect: Rect; towerEnd: -1 | 1 } | null {
  let rect: Rect | null = foot ? minAreaRect(foot) : null
  if (foot && (!rect || rect.w > 90)) return null
  if (!rect) {
    const near = index.nearest(x, z, 200)
    const [tx, tz] = near.i >= 0 ? tangentAt(track, track.s[near.i]) : [1, 0]
    rect = { cx: x, cz: z, w: 20, d: 10, ux: tx, uz: tz }
  }
  if (rect.w < 10 || rect.d < 6) rect = { ...rect, w: Math.max(rect.w, 14), d: Math.max(rect.d, 8) }
  // A cross-shaped church's bounding rectangle is far bigger than its nave (the transept arms
  // and apse fill the corners): we draw a nave, at nave proportions, centred on the footprint
  const full = rect
  if (foot) rect = { ...rect, w: Math.min(rect.w, 30), d: Math.min(rect.d, 13, Math.max(8, rect.w * 0.45)) }
  const dPlus = index.distanceToLine(rect.cx + rect.ux * rect.w, rect.cz + rect.uz * rect.w, 400).d
  const dMinus = index.distanceToLine(rect.cx - rect.ux * rect.w, rect.cz - rect.uz * rect.w, 400).d
  const towerEnd: -1 | 1 = dPlus > dMinus ? 1 : -1
  if (foot) {
    // The nave slides inside its own footprint, away from the road, then moves the least that clears
    // it (Etrepigney: a 33 x 22 m footprint 3.4 m from the road; the tower goes at whichever end
    // needs the smaller move, the far-from-road end first)
    const dist = (px: number, pz: number) => index.distanceToLine(px, pz, 14).d
    let best: { rect: Rect; towerEnd: -1 | 1 } | null = null
    let bestMove = Infinity
    for (const te of [towerEnd, -towerEnd as -1 | 1]) {
      const probesOf = (r: Rect) => churchProbes(r, te)
      const slid = slideNave(full, rect, probesOf, dist, CHURCH_CLEAR_M)
      const moved = moveClear(slid, probesOf, dist, CHURCH_CLEAR_M, CHURCH_MAX_PUSH_M)
      if (!moved) continue
      const move = Math.hypot(moved.cx - full.cx, moved.cz - full.cz)
      if (move < bestMove - 0.5) { best = { rect: moved, towerEnd: te }; bestMove = move }
    }
    return best
  }
  const probesOf = (r: Rect) => churchProbes(r, towerEnd)
  const clear = 5
  const blocked = (r: Rect) => probesOf(r).some(([px, pz]) => index.distanceToLine(px, pz, 8).d < clear)
  for (let tries = 0; !foot && tries < 8 && blocked(rect); tries++) {
    const near = index.nearest(rect.cx, rect.cz, 200)
    if (near.i < 0) break
    const ax: number = rect.cx - track.x[near.i]
    const az: number = rect.cz - track.z[near.i]
    const len: number = Math.hypot(ax, az) || 1
    rect = { ...rect, cx: rect.cx + (ax / len) * 4, cz: rect.cz + (az / len) * 4 }
  }
  return blocked(rect) ? null : { rect, towerEnd }
}
