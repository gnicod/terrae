import { expect, it } from 'vitest'
import { SPECIES, SPECIES_ALL } from '../shared/trees'
import { speciesGeometry } from './tree-geometry'
import { rockGeometry } from './epic-scene'
import { models } from './ride-model'

it('fits every biome species inside the road clearance envelope', () => {
  for (const sp of SPECIES_ALL) {
    const model = speciesGeometry(sp)
    const p = model.getAttribute('position')
    let radius = 0
    let height = 0
    for (let i = 0; i < p.count; i++) {
      radius = Math.max(radius, Math.hypot(p.getX(i), p.getZ(i)))
      height = Math.max(height, p.getY(i))
    }
    expect(radius).toBeCloseTo(SPECIES[sp].crownR)
    expect(height).toBeCloseTo(SPECIES[sp].height)
    expect(model.getAttribute('aCrown').count).toBe(p.count)
    model.dispose()
  }
})

it('keeps bedrock formations inside the instancing budget', () => {
  for (const stone of ['basic-volcanic', 'carbonate', 'ice', null] as const) {
    const model = rockGeometry(12, stone)
    expect(model.getAttribute('position').count / 3).toBeLessThanOrEqual(80)
    model.dispose()
  }
})

it('keeps the Blender conifers within the original height and clearance budgets', () => {
  for (const [name, height, radius, triangles] of [
    ['arolla', 9.4, 3.02, 150], ['jura-spruce', 9.75, 3.02, 150], ['orchard-elm', 8.4, 3.1, 220],
    ['arolla-far', 9.4, 3.02, 32], ['jura-spruce-far', 9.75, 3.02, 32], ['orchard-elm-far', 8.4, 3.1, 32],
    ['fir', 9.85, 3.02, 200], ['larch', 10.25, 2.63, 356],
    ['wind-larch', 12.93, 4.28, 184], ['spruce', 11, 2.7, 312], ['fir-far', 10, 2.81, 36],
  ] as const) {
    const { p, f } = models[name]
    expect(f.length / 4).toBeLessThanOrEqual(triangles)
    let top = 0, reach = 0
    for (let i = 0; i < p.length; i += 3) {
      top = Math.max(top, p[i + 1])
      reach = Math.max(reach, Math.hypot(p[i], p[i + 2]))
    }
    expect(top).toBeCloseTo(height)
    expect(reach).toBeLessThanOrEqual(radius)
  }
})
