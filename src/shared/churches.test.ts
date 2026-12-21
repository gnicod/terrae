import { describe, expect, it } from 'vitest'
import { TriBuilder } from './buildings'
import { addChurch, churchSightlines, churchStyleFor } from './churches'

describe('church sightlines', () => {
  it('keeps low planting in the churchyard and along the roadside across a tile edge', () => {
    const keepLow = churchSightlines([{ x: 14, z: -2, name: 'Église Saint-Étienne' }])
    expect(keepLow?.(-9, 0, 30)).toBe(true)
    expect(keepLow?.(-34, 1, 10)).toBe(true)
    expect(keepLow?.(-34, 1, 28)).toBe(false)
    expect(keepLow?.(-42, 0, 5)).toBe(false)
  })

  it('leaves unnamed points and non-church sites alone', () => {
    expect(churchSightlines([{ x: 0, z: 0, name: '' }, { x: 1, z: 2, name: 'Synagogue' }])).toBeUndefined()
  })
})

it('faces the dial outwards on all four sides of a Jura belfry', () => {
  const mesh = new TriBuilder()
  const style = churchStyleFor('franche-comte', 5.69, 47.13)
  addChurch(mesh, style, { rect: { cx: 0, cz: 0, w: 24, d: 12, ux: 1, uz: 0 },
    ground: [0, 0, 0, 0, 0], towerH: 30, details: true, rnd: () => .5 })
  // Each dial consists of twelve triangles around one centre.
  const sides = new Set<string>()
  for (let i = 0; i < mesh.p.length; i += 9) {
    const x = mesh.p[i] + 14.4, z = mesh.p[i + 2]
    if (Math.abs(Math.hypot(x, z) - 4.05) > .001 || Math.abs(mesh.p[i + 1] - 13.7) > .001) continue
    expect(x * mesh.n[i] + z * mesh.n[i + 2]).toBeGreaterThan(4)
    sides.add([Math.round(x), Math.round(z)].join(','))
  }
  expect(sides.size).toBe(4)
})

it('anchors hands outside each rotated belfry face', () => {
  const dials: import('./churches').Dial[] = []
  addChurch(new TriBuilder(), churchStyleFor('franche-comte', 5.69, 47.13), {
    rect: { cx: 0, cz: 0, w: 24, d: 12, ux: 0, uz: 1 }, dials,
    ground: [0, 0, 0, 0, 0], towerH: 30, details: true, rnd: () => .5 })
  expect(dials).toHaveLength(4)
  for (const { centre, normal } of dials) {
    expect(centre[0] * normal[0] + (centre[2] + 14.4) * normal[2]).toBeGreaterThan(4.05)
    expect(centre[1]).toBeCloseTo(13.7)
  }
})
