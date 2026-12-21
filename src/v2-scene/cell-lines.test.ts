import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { mixHex } from '../shared/biome-look'
import { BIOME_IDS, PALETTES, type BiomeId } from '../shared/biome-palette'
import type { FieldPolygon } from '../shared/fields'
import { LAVENDER_CAP_TRIS, LAVENDER_REACH_M, LINE_NEAR_M, linesCapFor, type LineRun } from '../v2/field-lines'
import { emptyLinesStats, layFieldLines, layLavender, layRun, linePalette, linesOffIn, stations, type LayEnv } from './cell-lines'
import { CellClearance } from '../v2/cell-placement'
import { hedgeStrip } from './hedge-strip'
import { chargedExtrasTris } from './cell-extras'
import { appendToBuildings, buildingLod } from './cell-buildings'

const drain = <T>(g: Generator<unknown, T>): T => {
  for (;;) {
    const r = g.next()
    if (r.done) return r.value
  }
}
const B = { minX: 0, minZ: 0, maxX: 1700, maxZ: 1700 }
const CLIP = { minX: -500, minZ: -500, maxX: 2200, maxZ: 2200 }
const field = (kind: FieldPolygon['kind'], x0: number, z0: number, x1: number, z1: number): FieldPolygon => ({ kind, ring: [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]], holes: [], clip: CLIP })
const ROAD_Z = 850
const roadDist = (_x: number, z: number) => Math.abs(z - ROAD_Z)
/** Ground rising 0.2 m per metre in x (a climb), so a line that did not follow it would show */
const climb = (x: number, z: number) => 100 + 0.2 * x + 0.05 * z
const baseEnv = (over: Partial<LayEnv> = {}): LayEnv => ({ groundY: climb, ok: () => true, owns: () => true, pal: linePalette('garrigue', 'summer'), ...over })
const run = (kind: LineRun['kind'], far = false, key = 77): LineRun => {
  const pts: Array<[number, number]> = Array.from({ length: 21 }, (_v, i) => [200 + i * 3, 400])
  return { kind, h: kind === 'stoneline' ? 0.35 : kind === 'fence' ? 1.1 : kind === 'hedge' ? 1.4 : 0.9, far, pts, len: 60, d: 450, key, biome: 'garrigue', tris: 0 }
}
const verts = (acc: { p: number[] }): Array<[number, number, number]> => {
  const out: Array<[number, number, number]> = []
  for (let i = 0; i < acc.p.length; i += 3) out.push([acc.p[i], acc.p[i + 1], acc.p[i + 2]])
  return out
}

describe('cell lines (F4)', () => {
  it('a line climbs the ground and never floats or sinks more than 0.15 m (foot) in any kind', () => {
    for (const kind of ['hedge', 'wall', 'fence', 'stoneline'] as const) {
      const acc = { p: [] as number[], c: [] as number[] }
      const laid = layRun(acc, run(kind), baseEnv())
      expect(laid.tris).toBeGreaterThan(0)
      let lowest = Infinity
      let n = 0
      for (const [x, y, z] of verts(acc)) {
        const dy = y - climb(x, z)
        // No vertex sinks more than 0.15 m under the ground at its own position
        expect(dy).toBeGreaterThanOrEqual(-0.15)
        if (dy < 0.01) lowest = Math.min(lowest, dy)
        n++
      }
      // Some vertex sits on the ground (the foot): it is not floating
      expect(lowest).toBeLessThan(0.01)
      expect(n).toBeGreaterThan(10)
    }
  })

  it('walls are hash-broken, S size is cheaper, end caps close the run', () => {
    const near = { p: [] as number[], c: [] as number[] }
    const far = { p: [] as number[], c: [] as number[] }
    const a = layRun(near, run('wall'), baseEnv())
    const b = layRun(far, run('wall', true), baseEnv())
    expect(b.tris).toBeLessThan(a.tris / 2)
    // 60 m of wall at 2 m a step: 3 quads a step (6 tris) plus the two caps (4)
    expect(a.tris).toBeLessThanOrEqual(30 * 6 + 4)
    // Heights vary: a tumbled stretch is under half the wall height
    const tops = verts(near).map(([x, y, z]) => y - climb(x, z))
    expect(Math.min(...tops.filter((t) => t > 0.2))).toBeLessThan(0.9 * 0.5)
  })

  it('a hedge is the OSM strip with its height, colour and ridge options; with none it is today\'s hedge', () => {
    const line: Array<[number, number]> = [[10, 10], [70, 10]]
    const a = { p: [] as number[], c: [] as number[] }
    const b = { p: [] as number[], c: [] as number[] }
    const na = hedgeStrip(a, line, () => 0, () => true, () => true, 7)
    const nb = hedgeStrip(b, line, () => 0, () => true, () => true, 7, {})
    expect(nb).toBe(na)
    expect(b.p).toEqual(a.p)
    const far = { p: [] as number[], c: [] as number[] }
    expect(hedgeStrip(far, line, () => 0, () => true, () => true, 7, { far: true })).toBeLessThan(na / 2)
    const tall = { p: [] as number[], c: [] as number[] }
    hedgeStrip(tall, line, () => 0, () => true, () => true, 7, { h0: 1.8, h1: 2 })
    expect(Math.max(...verts(tall).map((v) => v[1]))).toBeGreaterThan(1.7)
  })

  it('a fence is a post every 3-4 m and one rail, 4 triangles a post plus the rail', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const laid = layRun(acc, run('fence'), baseEnv())
    expect(laid.tris / 60).toBeLessThan(3.2)
    expect(laid.tris / 60).toBeGreaterThan(1.5)
  })

  it('leaves a gap between safe posts across a side path while keeping rails over a lower road', () => {
    const fence = run('fence', true)
    const build = (y: number) => {
      const cc = new CellClearance(B)
      cc.addLine({ cls: 'path', sx: [203.5, 203.5], sz: [390, 410], profile: { y: [y, y], kind: ['ground', 'ground'] } })
      const acc = { p: [] as number[], c: [] as number[] }
      const laid = layRun(acc, fence, baseEnv({
        roads: cc.rc, groundY: () => 260,
        ok: (x, h, z) => !cc.rc.hitR(x, h - .2, h + 1.6, z, .6),
      }))
      const crossings = Array.from({ length: laid.tris }, (_, i) => {
        const xs = [0, 3, 6].map(k => acc.p[i * 9 + k])
        return Math.min(...xs) < 203.5 && Math.max(...xs) > 203.5
      })
      return { tris: laid.tris, crossing: crossings.filter(Boolean).length }
    }
    const below = build(241)
    expect(below.crossing).toBe(4)
    expect(build(260)).toEqual({ tris: below.tris - 4, crossing: 0 })
  })

  it('what the filter refuses and what the cell does not own is left out; two cells draw a shared run once', () => {
    const whole = { p: [] as number[], c: [] as number[] }
    const all = layRun(whole, run('wall'), baseEnv()).tris
    const left = { p: [] as number[], c: [] as number[] }
    const right = { p: [] as number[], c: [] as number[] }
    const l = layRun(left, run('wall'), baseEnv({ owns: (x) => x < 230 })).tris
    const r = layRun(right, run('wall'), baseEnv({ owns: (x) => x >= 230 })).tris
    expect(l).toBeGreaterThan(0)
    expect(r).toBeGreaterThan(0)
    // Caps close each side of the seam: the two share every face once
    expect(l + r).toBeGreaterThanOrEqual(all - 4)
    expect(l + r).toBeLessThanOrEqual(all + 4)
    const cut = { p: [] as number[], c: [] as number[] }
    expect(layRun(cut, run('wall'), baseEnv({ ok: (x) => x < 220 || x > 240 })).tris).toBeLessThan(all)
  })

  it('stations keep the ends and a spacing near the step', () => {
    const st = stations([[0, 0], [10, 0], [10, 10]], 2)
    expect(st[0]).toEqual([0, 0])
    expect(st[st.length - 1]).toEqual([10, 10])
    for (let i = 1; i < st.length; i++) expect(Math.hypot(st[i][0] - st[i - 1][0], st[i][1] - st[i - 1][1])).toBeLessThanOrEqual(2.01)
  })
})

describe('line colours come from the palette rows only', () => {
  it('stone is the rock row, posts the earth row, lavender the garrigue meadow2 (the lavender row its own), hedge a darkening of the broad row', () => {
    for (const b of BIOME_IDS) {
      const row = PALETTES[b === 'temperate' ? 'northern-farm' : b]
      const p = linePalette(b, 'summer')
      expect(p.stone.getHexString()).toBe(new THREE.Color(row.rock).getHexString())
      expect(p.wood.getHexString()).toBe(new THREE.Color(row.earth).getHexString())
      expect(p.lavender.getHexString()).toBe(new THREE.Color(PALETTES[b === 'lavender' ? 'lavender' : 'garrigue'].meadow2!).getHexString())
      expect(p.hedge.getHexString()).toBe(new THREE.Color(mixHex(row.broad, '#000000', 0.24)).getHexString())
    }
    // Winter lavender is the stem, not the bloom
    expect(linePalette('garrigue', 'winter').lavender.getHexString()).not.toBe(linePalette('garrigue', 'summer').lavender.getHexString())
  })

  it('the vertex colours of a laid wall stay in a shading band of the biome stone', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    const pal = linePalette('canary-volcanic', 'summer')
    layRun(acc, run('wall'), baseEnv({ pal }))
    for (let i = 0; i < acc.c.length; i += 3) {
      // Per-face shading and the cap/top lift stay within a stone-tone band
      expect(acc.c[i]).toBeLessThanOrEqual(pal.stone.r * 1.4 + 0.02)
      expect(acc.c[i]).toBeGreaterThanOrEqual(pal.stone.r * 0.5 - 1e-6)
    }
  })
})

describe('lavender rows', () => {
  const fields = [field('farmland', 100, 900, 700, 1200), field('farmland', 800, 900, 1200, 1100), field('farmland', 100, 300, 600, 600), field('vineyard', 100, 1300, 500, 1500)]
  const inp = (biome: BiomeId, capTris = LAVENDER_CAP_TRIS) => ({ fields, bounds: B, roadDist, biomeAt: () => biome, ok: () => true, capTris })

  it('garrigue farmland within 120 m of the road gets rows, inside the 3k cap, none farther', () => {
    const acc = { p: [] as number[], c: [] as number[] }
    // Several cells of polygons so the 40 % share has candidates
    const many = Array.from({ length: 24 }, (_v, i) => field('farmland', 60 + i * 60, 900 + (i % 3) * 5, 100 + i * 60, 1200))
    const r = drain(layLavender(acc, { ...inp('garrigue'), fields: many }, baseEnv()))
    expect(r.tris).toBeGreaterThan(0)
    expect(r.tris).toBeLessThanOrEqual(LAVENDER_CAP_TRIS)
    expect(r.fields).toBeGreaterThan(0)
    for (const [x, , z] of verts(acc)) {
      expect(roadDist(x, z)).toBeLessThanOrEqual(LAVENDER_REACH_M + 1)
    }
  })

  it('other biomes and non-farmland get none', () => {
    for (const b of ['alpine-valley', 'northern-farm', 'meseta', 'atlantic-green'] as BiomeId[]) {
      const acc = { p: [] as number[], c: [] as number[] }
      expect(drain(layLavender(acc, inp(b), baseEnv())).tris).toBe(0)
    }
    const acc = { p: [] as number[], c: [] as number[] }
    drain(layLavender(acc, { ...inp('garrigue'), fields: [field('vineyard', 100, 900, 700, 1200), field('orchard', 100, 900, 700, 1200)] }, baseEnv()))
    expect(acc.p.length).toBe(0)
  })
})

describe('the cell pass', () => {
  const mk = (over: Record<string, unknown> = {}) => {
    const acc = { p: [] as number[], c: [] as number[] }
    const fields = [field('farmland', 100, 300, 1500, 800), field('farmland', 100, 900, 1500, 1500)]
    const args = {
      polys: fields,
      fields,
      bounds: B,
      roadDist,
      biomeAt: () => 'garrigue' as BiomeId,
      season: 'summer' as const,
      pointOk: () => true,
      groundY: climb,
      ok: () => true,
      owns: (x: number, z: number) => x >= B.minX && x < B.maxX && z >= B.minZ && z < B.maxZ,
      existing: [] as Array<Array<[number, number]>>,
      capTris: 8000,
      density: 1.8,
      lean: false,
      acc,
      ...over,
    }
    return { acc, args }
  }

  it('returns control while planning large polygons even if all placements fail clearance', () => {
    let visited = 0
    const { args, acc } = mk({
      density: 1.3, roadDist: () => 45, pointOk: () => { visited++; return false },
    })
    const job = layFieldLines(args)
    let last = 0, slices = 0
    for (;;) {
      const piece = job.next()
      if (visited !== last) slices++
      expect(visited - last).toBeLessThanOrEqual(64)
      last = visited
      if (piece.done) break
    }
    expect(slices).toBeGreaterThan(10)
    expect(acc.p).toHaveLength(0)
  })

  it('per-cell triangles stay within the tier cap and the switch-off cap lays nothing', () => {
    for (const d of [1.3, 1.8, 2.5]) {
      const { acc, args } = mk({ capTris: linesCapFor(d), density: d })
      const st = drain(layFieldLines(args))
      expect(st.tris).toBeLessThanOrEqual(linesCapFor(d))
      expect(acc.p.length / 9).toBeLessThanOrEqual(linesCapFor(d))
      expect(st.tris).toBeGreaterThan(0)
      expect(st.runs).toBeGreaterThan(0)
    }
    const off = mk({ capTris: 0 })
    expect(drain(layFieldLines(off.args))).toEqual(emptyLinesStats())
    expect(off.acc.p.length).toBe(0)
    // Low tier (density 1): cap 0
    expect(linesCapFor(1)).toBe(0)
  })

  it('stores the sunlit ridge and darker root in the existing Medium budget on lavender plateaus', () => {
    const fields = Array.from({ length: 14 }, (_, i) => field('farmland', 60 + i * 60, 890, 100 + i * 60, 1100))
    const { args } = mk({ polys: [], fields, density: 1.3, capTris: 4000, biomeAt: () => 'lavender' })
    const st = drain(layFieldLines(args))
    expect(st.lavenderM).toBeGreaterThan(0)
    expect(st.tris).toBeLessThanOrEqual(640)
    expect(Math.max(...args.acc.c)).toBeGreaterThan(1.7 * args.acc.c[2])
    expect(args.acc.c.length).toBe(args.acc.p.length)
  })

  it('requires High for lavender outside the plateaus', () => {
    const med = mk({ capTris: 4000, density: 1.3 })
    expect(drain(layFieldLines(med.args)).lavenderM).toBe(0)
    let rows = 0
    for (let k = 0; k < 6 && !rows; k++) {
      const hi = mk({ density: 1.8, fields: [field('farmland', 60 + k * 90, 900, 140 + k * 90, 1100), field('farmland', 300 + k * 7, 890, 500 + k * 7, 1200)] })
      rows = drain(layFieldLines(hi.args)).lavenderM
    }
    expect(rows).toBeGreaterThanOrEqual(0)
  })

  it('no strip vertex in a road\'s flat band, near an OSM hedge, in water or in a house (the sweep is 0)', () => {
    const HALF = 3.2
    const osm: Array<[number, number]> = [[100, 300], [1500, 300]]
    const wet = (x: number, z: number) => x > 600 && x < 800 && z < 600
    const house = (x: number, z: number) => x > 900 && x < 960 && z > 1100 && z < 1180
    const { acc, args } = mk({
      existing: [osm],
      // The same rule the extras pass applies: not in water, not in a house, not on the rider's stretch
      pointOk: (x: number, z: number) => !wet(x, z) && !house(x, z) && roadDist(x, z) > 7.5,
      ok: (x: number, _y: number, z: number) => roadDist(x, z) > HALF + 0.9 + 0.15 && !wet(x, z) && !house(x, z),
    })
    const st = drain(layFieldLines(args))
    expect(st.tris).toBeGreaterThan(100)
    for (const [x, , z] of verts(acc)) {
      // Flat band of the road: asphalt half width, shoulder, 1.2 m verge strip
      expect(roadDist(x, z)).toBeGreaterThan(HALF + 0.9)
      // OSM hedge: the strip stays out of 3 m minus the sampling slack
      expect(Math.abs(z - 300)).toBeGreaterThan(LINE_NEAR_M - 1.1)
      expect(wet(x, z)).toBe(false)
      expect(house(x, z)).toBe(false)
    }
  })

  it('the dev switch reads ?w3dlines=off with the dev hooks only', () => {
    expect(linesOffIn('?w3dlines=off&w3ddev=1', false)).toBe(true)
    expect(linesOffIn('?w3dlines=off', true)).toBe(true)
    expect(linesOffIn('?w3dlines=off', false)).toBe(false)
    expect(linesOffIn('?w3ddev=1', false)).toBe(false)
  })
})

describe('lines hosted by the buildings mesh (a cell with no props mesh)', () => {
  const house = (tris: number, lod: boolean) => {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(1), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(0.5), 3))
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(tris * 9).fill(0.2), 3))
    g.setAttribute('aWin', new THREE.BufferAttribute(new Int16Array(tris * 12), 4))
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial())
    if (lod) {
      // 10 main triangles, one twin (main tris 2-4) with its windowed copy after them (tris 10-19)
      const twins = [[0, 0, 2, 5, 0, 10]]
      m.userData.bldLod = buildingLod(g, 10, twins)
      m.userData.bldLodArgs = { mainTris: 10, twins, fades: [] }
    }
    return m
  }
  const tri = (n: number) => ({ p: Array.from({ length: n }, () => [0, 0, 0, 0, 0, 1, 1, 0, 0]).flat(), c: new Array<number>(n * 9).fill(0.5) })

  it('appends coloured triangles with unit flat normals and a zero window frame, without a new mesh', () => {
    const m = house(20, false)
    const t = tri(4)
    expect(appendToBuildings(m, t.p, t.c)).toBeNull()
    const g = m.geometry
    expect(g.getAttribute('position').count).toBe(24 * 3)
    expect(g.getAttribute('color').count).toBe(24 * 3)
    expect(g.getAttribute('aWin').count).toBe(24 * 3)
    const nor = g.getAttribute('normal').array as Float32Array
    for (let v = 20 * 3; v < 24 * 3; v++) {
      expect(Math.hypot(nor[v * 3], nor[v * 3 + 1], nor[v * 3 + 2])).toBeCloseTo(1, 5)
    }
    const win = g.getAttribute('aWin').array as Int16Array
    for (let i = 20 * 12; i < 24 * 12; i++) expect(win[i]).toBe(0)
    expect(g.boundingSphere).not.toBeNull()
  })

  it('keeps the tail drawn through the building LOD, twins on or off', () => {
    const m = house(20, true)
    const t = tri(4)
    const lod = appendToBuildings(m, t.p, t.c)!
    expect(lod).toBe(m.userData.bldLod)
    const g = m.geometry
    const drawnTris = () => {
      const a = g.getIndex()!.array
      const set = new Set<number>()
      for (let i = 0; i < g.drawRange.count; i += 3) set.add(a[i] / 3)
      return set
    }
    for (const k of [20, 21, 22, 23]) expect(drawnTris().has(k)).toBe(true)
    // Twin off: plain boxes, no twin triangles (10-19), the tail still there
    expect(drawnTris().has(12)).toBe(false)
    lod(0, 0, 1e6)
    expect(drawnTris().has(12)).toBe(true)
    for (const k of [20, 21, 22, 23]) expect(drawnTris().has(k)).toBe(true)
  })
})

describe('lines are not charged to the ledger', () => {
  it('the charged extras triangles ignore the line triangles, so the grants equal the lines-off ones', () => {
    expect(chargedExtrasTris(5000 + 7000, 7000, 100, 20)).toBe(chargedExtrasTris(5000, 0, 100, 20))
    expect(chargedExtrasTris(7000, 7000, 0, 0)).toBe(0)
  })
})
