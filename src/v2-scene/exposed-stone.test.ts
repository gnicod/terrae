import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { setEngineDebug } from '../engine/debug'
import { GROUND_CODE as G, BUILDING_CODE } from '../shared/mvt-classes'
import { WORLDCOVER as WC } from '../shared/landcover'
import { stoneAttribute, stoneExposure, stonePainter } from './exposed-stone'
import { createRoadMaterial } from './cell-road-mesh'
import { shadeTerrain } from './terrain-look'
import { screeGeometry } from './cell-cover'

describe('World v2 rock and scree', () => {
  it('uses cover or a cut face, with a fallback for the bare summit', () => {
    expect(stoneExposure(0, 0, 1810, 1, 5.28, 44.17)).toBe(1)
    expect(stoneExposure(0, 0, 1810, 1, 1, 42.8)).toBe(0)
    expect(stoneExposure(0, 0, 850, .5, 1, 42.8)).toBeGreaterThan(.8)
    expect(stoneExposure(G.rock, 0, 80, 1, 0, 0)).toBe(1)
    expect(stoneExposure(0, WC.bare, 80, 1, 0, 0)).toBe(0)
    expect(stoneExposure(0, WC.bare, 800, 1, 0, 0)).toBeGreaterThan(0)
    expect(stoneExposure(0, WC.bare, 800, 1, 0, 0)).toBeLessThan(1)
  })

  it('keeps mapped vegetation, farms, towns, shores and ice', () => {
    for (const code of [G.water, G.wood, G.farmland, G.sand, G.ice, G.residential, BUILDING_CODE]) {
      expect(stoneExposure(code, WC.bare, 1850, .35, 5.28, 44.17)).toBe(0)
    }
    for (const wc of [WC.built, WC.tree, WC.water, WC.wetland, WC.crop, WC.snow]) {
      expect(stoneExposure(0, wc, 1850, .35, 5.28, 44.17)).toBe(0)
    }
    expect(stoneExposure(G.grass, WC.grass, 2200, .91, 11.8, 46.5)).toBe(0)
  })

  it('packs regional colour and refreshes the same vertex after snow or cover changes', () => {
    let line = 3200, cover: number = WC.bare
    const ground = {
      data: { landcoverAt: () => cover },
      look: { snowLineAt: () => line, groundLookAt: () => ({}) },
    } as unknown as Parameters<typeof stonePainter>[0]
    const paint = stonePainter(ground, (lng, lat) => [lng, lat])
    const attr = stoneAttribute(1)
    function sample(lng: number, lat: number, beach = 0) {
      paint(attr, 0, lng, 1840, lat, 1, 0, 0, beach)
      return attr.getY(0)
    }
    const ventoux = sample(5.28, 44.17)
    const dolomites = sample(11.9, 46.5)
    const granite = sample(1, 42.8)
    const basalt = sample(-16.65, 28.27)
    expect(ventoux).toBeGreaterThan(.72)
    expect(dolomites).toBeGreaterThan(granite)
    expect(granite).toBeGreaterThan(basalt)
    expect(basalt).toBeGreaterThan(0)
    expect(sample(0, 0)).toBeGreaterThan(0)
    expect(sample(5.28, 44.17, .5)).toBeCloseTo(ventoux / 2, 2)
    expect(sample(5.28, 44.17, 1)).toBe(0)
    line = 1600
    expect(sample(5.28, 44.17)).toBe(0)
    line = 3200
    cover = WC.water
    expect(sample(5.28, 44.17)).toBe(0)
    expect(attr.getX(0)).toBe(0)
  })

  it('uses three faces per chip and keeps gravel inside the shoulder branch', () => {
    const geom = screeGeometry()
    expect(geom.getAttribute('position').count).toBe(9)
    geom.dispose()
    setEngineDebug({ paintedRelief: true, road2Off: false })
    try {
      const terrain = shadeTerrain(new THREE.MeshLambertMaterial(), false)
      const road = createRoadMaterial()
      for (const m of [terrain, road]) {
        const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.lambert.vertexShader, fragmentShader: THREE.ShaderLib.lambert.fragmentShader }
        m.onBeforeCompile(shader as never, {} as never)
        expect(shader.vertexShader).toContain('vStone = aStone')
        expect(shader.fragmentShader).toContain('vStone.yzw / vStone.x')
        if (m === road) expect(shader.fragmentShader).toMatch(/if \(vRoadUv.z < -2\. && vSurf < 1\.5\) \{[^}]*vec3 gravel/)
        m.dispose()
      }
    } finally {
      setEngineDebug(null)
    }
  })
})
