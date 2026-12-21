import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { SCAPE } from '../shared/soundscape'
import { lightFor } from './gouache'
import { weatherSky } from './biome-sky'
import { scenicDaylight, scenicLight } from './scenic-look'
import { livingLight } from './living-light'

describe('Virtual Worlds and real-road lighting', () => {
  it.each(['dawn', 'morning', 'golden'] as const)('retains %s sun shafts until weather obscures the sun', (preset) => {
    const source = lightFor(preset)
    const result = scenicDaylight(source, preset)
    expect(result.grade.godRays).toBe(source.grade.godRays)
    expect(result.grade.halo).toBe(source.grade.halo)
    expect(result.grade.bloom).toBeCloseTo(source.grade.bloom * 0.95)
    expect(weatherSky(result, { sky: 'rain', haze: 0.2 }).grade.godRays).toBe(0)
    expect(source.grade.godRays).toBeGreaterThan(0)
  })

  it('lowers only preset midday light and keeps the selected azimuth', () => {
    const light = lightFor('midday')
    const result = scenicDaylight(light, 'midday')
    expect(result.el).toBe(36)
    expect(result.az).toBe(light.az)
    expect(result.sunI).toBeCloseTo(scenicLight(light).sunI * 1.15)
    expect(scenicDaylight(light, 'night', 1)).toBe(light)
  })

  it('limits near shafts to sunlit woods and releases the draw on disposal', () => {
    const scene = new THREE.Scene()
    const position = new THREE.Vector3()
    const shafts = livingLight(scene, new THREE.Vector3(0, 1, 0))
    const mesh = scene.getObjectByName('light-through-trees')!
    shafts.update(1, position, 0, true)
    expect(mesh.visible).toBe(false)
    shafts.update(1, position, SCAPE.wood, true)
    expect(mesh.visible).toBe(true)
    shafts.update(1, position, SCAPE.wood, false)
    expect(mesh.visible).toBe(false)
    shafts.dispose()
    expect(scene.children).toHaveLength(0)
  })
})
