import { describe, expect, it } from 'vitest'
import { awayDir, dirNear, distToMain, mouthAt, mouthCorner, mouthCut, planMouth, type MouthLine } from './junction-geometry'

/** Distance of the point reached at lateral offset o from the main's centre line (main along +x, node at the origin) */
function edgeDistance(aAngle: number, o: number, hb: number, startsAtNode: boolean): number {
  const a: [number, number] = [Math.cos(aAngle), Math.sin(aAngle)]
  const c = mouthCut(a, [1, 0], hb, startsAtNode)!
  const t: [number, number] = startsAtNode ? a : [-a[0], -a[1]]
  const l: [number, number] = [-t[1], t[0]]
  const d = mouthAt(c, o)
  // A point at distance d along a from the node, plus o along the left normal
  const px = a[0] * d + l[0] * o
  const pz = a[1] * d + l[1] * o
  return Math.abs(pz) - 0 * px
}

describe('mouthCut', () => {
  it('a right angle trims square, at the main edge', () => {
    const c = mouthCut([0, 1], [1, 0], 4.2, true)!
    expect(c.t0).toBeCloseTo(4.17, 2)
    expect(Math.abs(c.k)).toBeLessThan(1e-9)
  })

  it('every vertex of the end row lands on the main edge line at any angle, either end of the strip', () => {
    for (const deg of [35, 50, 70, 90, 110, 130, 150, -40, -90, -140]) {
      for (const startsAtNode of [true, false]) {
        for (const o of [-3.5, -1, 0, 2, 4]) {
          expect(edgeDistance((deg * Math.PI) / 180, o, 4.2, startsAtNode)).toBeCloseTo(4.17, 6)
        }
      }
    }
  })

  it('a join under about 11 degrees keeps the square trim (null)', () => {
    expect(mouthCut([Math.cos(0.15), Math.sin(0.15)], [1, 0], 4.2, true)).toBeNull()
  })
})

describe('planMouth', () => {
  // The main bends 40 degrees 6 m past the node; the side road comes in from -z along a 10 m first segment, then bends
  const mk = (xs: number[], zs: number[], at: number): MouthLine => {
    const s = [0]
    for (let i = 1; i < xs.length; i++) s.push(s[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]))
    return { x: xs, z: zs, s, at }
  }
  const main = mk([-60, 0, 6, 40], [0, 0, 0, -28], 1)
  const side = mk([5, 2, 0], [-60, -12, 0], 2)

  it('puts both corners of the end row on the main edge, bend or not', () => {
    const hb = 6
    const away = awayDir(side, false)!
    const md = dirNear(main.x, main.z, main.at)!
    const c0 = mouthCut(away, md, hb, false)!
    const c = planMouth(side, false, 3, main, hb, c0)!
    for (const o of [-3, 3]) {
      const [x, z] = mouthCorner(side, false, c, o)
      expect(distToMain(main, x, z)).toBeCloseTo(hb - 0.03, 1)
    }
  })
})

describe('planMouth on a Y', () => {
  it('gives up (null) when the side road leaves along the main, so the caller starts it at the node as a fork', () => {
    const s = (xs: number[], zs: number[], at: number): MouthLine => {
      const c = [0]
      for (let i = 1; i < xs.length; i++) c.push(c[i - 1] + Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]))
      return { x: xs, z: zs, s: c, at }
    }
    const main = s([-60, 0, 60], [0, 0, 0], 1)
    // a few degrees off the main, a hair wider: its far corner is outside the main's edge at the node already
    const side = s([0, 30, 60], [0, 4, 8], 0)
    const away = awayDir(side, true)!
    const c0 = { t0: 20, k: 0 }
    expect(away[1]).toBeLessThan(0.2)
    expect(planMouth(side, true, 6.3, main, 6, c0!)).toBeNull()
  })
})
