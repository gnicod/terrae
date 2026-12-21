// Places of worship where the European church tower is out of place (churches.ts churchFits):
// simple, generic massings of a mosque with its minaret, a Hindu temple, a pagoda or stupa, a
// Shinto shrine with its torii (the real-world plan, props #31-35). The tiles carry no religion
// tag, so the kind comes from the name when it says, else from the region only where one faith
// is overwhelmingly the landmark (the Maghreb, the Sahara, Arabia, Central Asia: the mosque);
// elsewhere an unnamed place of worship gets nothing rather than a guess. Low-poly, one colour
// per part, into the same merged cells as houses and churches.

import { hexToLinear, type Rect, type Rgb, type TriBuilder } from './buildings'
import type { HouseZone } from './zones'

export type LandmarkKind = 'mosque' | 'mosque-maghreb' | 'mosque-mud' | 'mosque-tiled' | 'hindu-temple' | 'pagoda' | 'stupa' | 'shrine'

const CHURCH = /church|église|eglise|iglesia|chiesa|kirche|cathedral|chapel|chapelle|igreja|كنيسة|教会|教堂|座堂|礼拜堂|基督|天主|圣母|聖母|성당|교회|คริสต|церк|собор/i
const MOSQUE = /mosqu|masjid|mescit|camii|cami\b|mezquit|moschee|džamij|مسجد|جامع|zaou?ia|zawiya|мечеть|清真|มัสยิด/i
const HINDU = /mandir|मंदिर|hindu|kovil|koil|devi|shiva|vishnu|krishna|ganesh|hanuman/i
const BUDDHIST = /pagod|stupa|wat\b|vihara|monaster|gompa|buddh|寺|塔|사$|chedi|pagoda|zedi|paya|วัด|เจดีย์|ວັດ|វត្ត|ဘုရား|chùa|chua\b/i
const SHINTO = /神社|jinja|shrine|宮|taisha|大社/i

/**
 * The landmark for a place of worship named `name` in house family `zone`, or 'church' (a
 * church there: the church builder), or null (nothing: not sure enough what it is)
 */
export function landmarkFor(zone: HouseZone, name: string): LandmarkKind | 'church' | null {
  const n = name || ''
  if (CHURCH.test(n)) return 'church'
  const mosque: LandmarkKind = zone === 'maghreb' ? 'mosque-maghreb' : zone === 'sahara-mud' ? 'mosque-mud' : zone === 'central-asia' ? 'mosque-tiled' : 'mosque'
  if (MOSQUE.test(n)) return mosque
  if (SHINTO.test(n)) return zone === 'japan' ? 'shrine' : null
  if (BUDDHIST.test(n)) return zone === 'southeast-asia' ? 'stupa' : 'pagoda'
  if (HINDU.test(n) || (zone === 'india' && /temple/i.test(n))) return 'hindu-temple'
  if (/temple|templo|tempel/i.test(n)) return zone === 'southeast-asia' ? 'stupa' : zone === 'east-asia' || zone === 'japan' ? 'pagoda' : null
  // Unnamed or unclear: the mosque where it is overwhelmingly the landmark, else nothing
  if (zone === 'maghreb' || zone === 'sahara-mud' || zone === 'arabia' || zone === 'central-asia') return mosque
  return null
}

export interface LandmarkInput {
  rect: Rect
  ground: number[]
  rnd: () => number
}

const C = hexToLinear

/** The landmark on its footprint (the frame of the rectangle; the ground's lowest corner as its base) */
export function addLandmark(G: TriBuilder, kind: LandmarkKind, { rect, ground, rnd }: LandmarkInput): void {
  const { ux, uz, cx, cz } = rect
  const w = Math.max(8, Math.min(40, rect.w))
  const d = Math.max(8, Math.min(30, rect.d))
  const g0 = Math.min(...ground)
  const g1 = Math.max(...ground)
  const base = g1 - g0
  const P = (lx: number, ly: number, lz: number) => [cx + lx * ux - lz * uz, g0 + ly, cz + lx * uz + lz * ux]
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, col: Rgb, top: Rgb = col) => {
    G.quad(P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), col)
    G.quad(P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), col)
    G.quad(P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), col)
    G.quad(P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), col)
    G.quad(P(x0, y1, z1), P(x1, y1, z1), P(x1, y1, z0), P(x0, y1, z0), top)
  }
  /** An N-sided prism, centre (lx, lz), radius r0 at y0 to r1 at y1 (a cone when r1 = 0) */
  const ring = (lx: number, lz: number, r0: number, r1: number, y0: number, y1: number, col: Rgb, n = 8) => {
    for (let k = 0; k < n; k++) {
      const a0 = (k / n) * Math.PI * 2
      const a1 = ((k + 1) / n) * Math.PI * 2
      const b0 = [lx + Math.cos(a0) * r0, lz + Math.sin(a0) * r0]
      const b1 = [lx + Math.cos(a1) * r0, lz + Math.sin(a1) * r0]
      const t0 = [lx + Math.cos(a0) * r1, lz + Math.sin(a0) * r1]
      const t1 = [lx + Math.cos(a1) * r1, lz + Math.sin(a1) * r1]
      G.quad(P(b1[0], y0, b1[1]), P(b0[0], y0, b0[1]), P(t0[0], y1, t0[1]), P(t1[0], y1, t1[1]), col)
    }
  }
  /** A dome: a few rings of a half sphere */
  const dome = (lx: number, lz: number, r: number, y: number, col: Rgb, n = 8) => {
    const steps = [0, 0.45, 0.8, 1]
    for (let k = 1; k < steps.length; k++) {
      const a0 = (steps[k - 1] * Math.PI) / 2
      const a1 = (steps[k] * Math.PI) / 2
      ring(lx, lz, r * Math.cos(a0), r * Math.cos(a1), y + r * Math.sin(a0), y + r * Math.sin(a1), col, n)
    }
  }
  /** A hip roof over x0..x1, z0..z1 at height y, pitch k (rise per metre), with flared eaves */
  const hip = (hw: number, hd: number, y: number, k: number, col: Rgb) => {
    const rY = y + hd * k
    const rx = Math.max(0, hw - hd)
    G.quad(P(-hw, y, hd), P(hw, y, hd), P(rx, rY, 0), P(-rx, rY, 0), col)
    G.quad(P(hw, y, -hd), P(-hw, y, -hd), P(-rx, rY, 0), P(rx, rY, 0), col)
    G.tri(P(-hw, y, -hd), P(-hw, y, hd), P(-rx, rY, 0), col)
    G.tri(P(hw, y, hd), P(hw, y, -hd), P(rx, rY, 0), col)
    return rY
  }
  const hw = w / 2
  const hd = d / 2
  // Every landmark stands on a plinth up to its highest corner
  const plinthC = C('#b8b0a2')
  switch (kind) {
    case 'mosque':
    case 'mosque-maghreb':
    case 'mosque-mud':
    case 'mosque-tiled': {
      const wall = C(kind === 'mosque-mud' ? '#b98a5e' : kind === 'mosque-maghreb' ? '#e2c49a' : kind === 'mosque-tiled' ? '#e8dcc4' : '#f2efe6')
      const accent = C(kind === 'mosque-maghreb' ? '#3f7a5a' : kind === 'mosque-tiled' ? '#2f6fa0' : kind === 'mosque-mud' ? '#a87a52' : '#c9b48a')
      const H = base + 6
      box(-hw, hw, -1, base + 0.3, -hd, hd, plinthC)
      box(-hw, hw, base + 0.3, H, -hd, hd, wall)
      // A low parapet; Maghreb: a low green-tiled hip roof over the prayer hall inside it
      box(-hw, hw, H, H + 0.6, -hd, hd, wall, C('#cdb08a'))
      if (kind === 'mosque-maghreb') hip(hw - 0.9, hd - 0.9, H + 0.3, 0.5, accent)
      // The minaret at a corner: square in the Maghreb and the Sahel, slender and round elsewhere
      const mx = -hw + 2
      const mz = -hd + 2
      if (kind === 'mosque-maghreb' || kind === 'mosque-mud') {
        const top = base + (kind === 'mosque-mud' ? 13 : 19)
        const s = kind === 'mosque-mud' ? 2.0 : 1.6
        if (kind === 'mosque-mud') ring(mx, mz, s * 1.3, s * 0.8, base, top, wall, 4)
        else box(mx - s, mx + s, base, top, mz - s, mz + s, wall)
        // The lantern on top and its green cap
        box(mx - s * 0.55, mx + s * 0.55, top, top + 2.4, mz - s * 0.55, mz + s * 0.55, wall)
        ring(mx, mz, s * 0.8, 0, top + 2.4, top + 3.6, accent, 4)
        // Toron sticks out of the tapered tower's corner (its square ring has a corner on -x)
        if (kind === 'mosque-mud') {
          for (let k = 0; k < 6; k++) {
            const y = base + 3 + k * 1.6
            const r = s * 1.3 + (s * 0.8 - s * 1.3) * ((y - base) / (top - base))
            box(mx - r - 0.5, mx - r + 0.2, y, y + 0.15, mz - 0.07, mz + 0.07, C('#6b4a33'))
          }
        }
      } else {
        const top = base + 22
        ring(mx, mz, 1.1, 0.9, base, top, wall, 8)
        // The balcony and the pointed cap
        ring(mx, mz, 1.5, 1.5, top - 4, top - 3.4, wall, 8)
        ring(mx, mz, 1.0, 0, top, top + 3.2, accent, 8)
      }
      // The main dome (not on the Maghreb's flat-roofed mosques, nor the Sahel's mud ones)
      if (kind === 'mosque' || kind === 'mosque-tiled') {
        const r = Math.min(hw, hd) * 0.55
        ring(0, 0, r * 1.05, r * 1.05, H, H + 1.2, wall, 8)
        dome(0, 0, r, H + 1.2, kind === 'mosque-tiled' ? accent : C('#d9cfb8'), 10)
      }
      break
    }
    case 'hindu-temple': {
      const wall = C(rnd() < 0.5 ? '#d8a868' : '#f2efe6')
      const deep = C('#c08a50')
      box(-hw, hw, -1, base + 0.8, -hd, hd, plinthC)
      // The hall in front, the stepped tower (shikhara) behind it
      box(-hw, hw * 0.2, base + 0.8, base + 5, -hd * 0.7, hd * 0.7, wall)
      const sx = hw * 0.55
      const s0 = Math.min(hd, hw * 0.45)
      let y = base + 0.8
      for (let k = 0; k < 5; k++) {
        const s = s0 * (1 - k * 0.17)
        box(sx - s, sx + s, y, y + 2.4, -s, s, k % 2 ? deep : wall)
        y += 2.4
      }
      ring(sx, 0, s0 * 0.25, 0, y, y + 1.8, deep, 8)
      // The saffron flag
      box(sx - 0.05, sx + 0.05, y + 1.8, y + 4.2, -0.05, 0.05, C('#6b4a33'))
      G.tri(P(sx, y + 4.2, 0), P(sx, y + 3.4, 0), P(sx + 1.4, y + 3.8, 0.1), C('#f08a24'))
      break
    }
    case 'pagoda': {
      const wall = C('#c8402e')
      const roof = C('#3f4448')
      const s0 = Math.min(hw, hd, 6)
      box(-s0 - 1, s0 + 1, -1, base + 0.8, -s0 - 1, s0 + 1, plinthC)
      let y = base + 0.8
      for (let k = 0; k < 5; k++) {
        const s = s0 * (1 - k * 0.15)
        box(-s, s, y, y + 2.6, -s, s, wall)
        y = hip(s + 1.2, s + 1.2, y + 2.6, 0.35, roof) - (s + 1.2) * 0.25
      }
      ring(0, 0, 0.25, 0.1, y, y + 3.5, C('#c9a24a'), 6)
      break
    }
    case 'stupa': {
      const white = C('#f4f2ec')
      const gold = C('#d9b44a')
      const r = Math.min(hw, hd, 7)
      box(-r - 1.5, r + 1.5, -1, base + 1.2, -r - 1.5, r + 1.5, white)
      // The bell, its neck and the tall golden spire
      dome(0, 0, r, base + 1.2, white, 12)
      ring(0, 0, r * 0.35, r * 0.3, base + 1.2 + r, base + 2.4 + r, gold, 8)
      ring(0, 0, r * 0.3, 0, base + 2.4 + r, base + 2.4 + r * 2.4, gold, 8)
      break
    }
    case 'shrine': {
      const wood = C('#e6dccb')
      const roof = C('#4a4f55')
      const red = C('#c8402e')
      const s = Math.min(hw, hd, 5)
      box(-s, s, -1, base + 0.6, -s, s, plinthC)
      box(-s * 0.8, s * 0.8, base + 0.6, base + 3.4, -s * 0.6, s * 0.6, wood)
      // A gable roof with deep eaves
      const rY = base + 3.4 + s * 0.6
      G.quad(P(-s, base + 3.2, s * 0.9), P(s, base + 3.2, s * 0.9), P(s, rY, 0), P(-s, rY, 0), roof)
      G.quad(P(s, base + 3.2, -s * 0.9), P(-s, base + 3.2, -s * 0.9), P(-s, rY, 0), P(s, rY, 0), roof)
      // The torii in front (+z), vermilion with a black top beam
      const tz = s + 4
      for (const side of [-1, 1]) box(side * 1.9 - 0.18, side * 1.9 + 0.18, base, base + 4.6, tz - 0.18, tz + 0.18, red)
      box(-2.6, 2.6, base + 3.6, base + 3.9, tz - 0.12, tz + 0.12, red)
      box(-3.1, 3.1, base + 4.6, base + 5.0, tz - 0.25, tz + 0.25, red, C('#26282c'))
      break
    }
  }
}
