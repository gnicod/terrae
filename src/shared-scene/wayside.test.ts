import * as THREE from 'three'
import { expect, it } from 'vitest'
import { trackFromLocal } from '../shared/route-track'
import { runSync } from '../shared/steps'
import { GROUND_CODE as G } from '../shared/mvt-classes'
import { canopyScale } from '../shared/trees'
import { plantVerge } from './live-verge'
import type { MeadowSite } from './meadow'
import { countrySites, createWayside, fieldRun, ruralScene, streetScene } from './wayside'
import kit from './ride-wayside.json'

const road = trackFromLocal([[0, 0], [3000, 0]], () => 0)!
const mapped = (code: number) => {
  const meadow: MeadowSite[] = []
  runSync(plantVerge({
    track: road, meadow, stations: Array.from({ length: 83 }, (_, i) => 36 * i),
    ground: x => x >= 500 && x < 700 ? G.water : code,
    height: x => x >= 2200 ? .4 * (x - 2200) : 0,
    owns: x => x > 10, clear: x => x < 1200 || x > 1500,
    zone: () => 'franche-comte', volcanic: () => false, place: () => {}, limit: 1,
  }))
  return meadow.filter(p => p.model)
}

it('keeps new mapped models within their habitat and level, clear footprints', () => {
  for (const [ground, names] of [[G.farmland, ['barley', 'tractor']], [G.wood, ['copse']],
    [G.residential, ['garden-gate', 'cafe', 'boulangerie', 'voiture', 'fontaine', 'calvaire', 'linge']], [G.grass, ['rest-stop', 'hare']]] as const) {
    const sites = mapped(ground)
    expect(new Set(sites.map(p => p.model))).toEqual(new Set(names))
    for (const { x, z } of sites) {
      expect(x > 10 && x < 2200 && (x < 1200 || x > 1500)).toBe(true)
      expect(x < 499 || x > 701).toBe(true)
      expect(Math.abs(z)).toBeGreaterThan(6)
    }
  }
})

it('preserves the layout across streamed sector boundaries and keeps clearance on either road side', () => {
  const plan = (lo: number, hi: number) => {
    const sites: MeadowSite[] = []
    countrySites(sites, road, lo, hi, () => true, x => x > 2500, (x, z) => x < 420 || Math.abs(z) < 6.35 ? null : 0, true)
    return sites
  }
  const sites = plan(0, road.total)
  expect(sites).toEqual([...plan(0, 1600), ...plan(1600, road.total)])
  expect(sites.length).toBeGreaterThan(50)
  expect(sites.every(p => p.x >= 420 && Math.abs(p.z) >= 6.35)).toBe(true)
  expect(sites.some(p => p.model === 'tractor')).toBe(true)
})

it('keeps the Blender meshes inside their road exclusion radius and bounds draw cost', () => {
  const root = new THREE.Group()
  const layer = createWayside(root)
  const sites = [...mapped(G.wood), ...mapped(G.residential), ...mapped(G.farmland), ...mapped(G.grass)]
  layer.refill(sites)
  layer.show('summer', true, true)
  let tris = 0
  for (const child of root.children) {
    const mesh = child as THREE.InstancedMesh
    const { p, f } = kit[mesh.name as keyof typeof kit]
    for (let i = 0; i < p.length; i += 3) expect(Math.hypot(p[i], p[i + 2])).toBeLessThan(1.85)
    tris += mesh.count * f.length / 4
  }
  expect(tris).toBeGreaterThan(0)
  expect(tris).toBeLessThan(6000)
  layer.show('winter', false, true)
  expect(root.children.filter(c => c.visible).map(c => c.name).sort()).toEqual(['calvaire', 'copse', 'fontaine', 'garden-gate', 'voiture'])
  layer.dispose()
  expect(root.children).toHaveLength(0)
})

it('breaks up the canopy while respecting the original crown radius', () => {
  const heights = Array.from({ length: 100 }, (_, i) => canopyScale(i * 5, 50))
  expect(Math.min(...heights)).toBeCloseTo(.55)
  expect(Math.max(...heights)).toBe(1)
})

it('limits moving props to a checked field lane and keeps local shop types regional', () => {
  expect(streetScene(8 << 10, 'jura')).toBe('calvaire')
  expect(streetScene(7 << 10, 'catalunya')).toBe('lavadero')
  expect(streetScene(7 << 10, 'tuscany')).toBe('trattoria')
  expect(streetScene(0, 'franche-comte')).toBe('boulangerie')
  expect(streetScene(0, 'spain-med')).toBe('garden-gate')
  expect(streetScene(2 << 10, 'lombardy')).toBe('cafe')
  expect(fieldRun(0, 0, 0, 0, () => 0)).toBe(6)
  expect(fieldRun(0, 0, 0, 0, x => x >= 5 ? null : 0)).toBe(4)
  expect(fieldRun(0, 0, 0, 0, x => x < -2 ? .14 : 0)).toBe(0)
  const root = new THREE.Group()
  const layer = createWayside(root)
  layer.refill([{ x: 0, z: 0, y: 1, model: 'hare', travel: 5, petals: '' },
    { x: 30, z: 10, y: 0, model: 'tractor', travel: 4, petals: '' }])
  const m = new THREE.Matrix4()
  for (const t of [0, 1, 2, 6, 12]) {
    layer.show('summer', true, true, t)
    for (const obj of root.children) if (obj.visible) {
      const mesh = obj as THREE.InstancedMesh
      mesh.getMatrixAt(0, m)
      expect(Math.abs(m.elements[12] - (obj.name === 'hare' ? 0 : 30))).toBeLessThanOrEqual(obj.name === 'hare' ? 5 : 4)
      expect(m.elements.every(Number.isFinite)).toBe(true)
    }
  }
  layer.dispose()
})

it('rolls up to the terrace, waits and moves off only along a clear strip', () => {
  const parent = new THREE.Group()
  const layer = createWayside(parent)
  const mesh = parent.getObjectByName('visitor') as THREE.InstancedMesh
  const site: MeadowSite = { model: 'cafe', x: 0, y: 1, z: 0, petals: '', travel: 6 }
  const station = (t: number) => {
    layer.show('summer', true, true, t)
    const matrix = new THREE.Matrix4()
    mesh.getMatrixAt(0, matrix)
    return matrix.elements[12]
  }
  layer.refill([site])
  expect(station(0)).toBeCloseTo(6)
  expect(station(5)).toBeCloseTo(2.8)
  expect(station(15)).toBeCloseTo(2.8)
  expect(station(22)).toBeCloseTo(6)
  layer.refill([{ ...site, travel: 4 }])
  expect(mesh.count).toBe(0)
  layer.dispose()
})

it('keeps rural details on the right land cover and out of villages', () => {
  expect(ruralScene('jura-pastures', 'farm', 620)).toBe('milk-shelter')
  expect(ruralScene('rioja-vines', 'wood', 520)).toBeNull()
  expect(ruralScene('cape-fynbos', 'scrub', 180)).toBe('protea')
  expect(ruralScene('pacific-rainforest', 'wood', 300)).toBe('log-stack')
  expect(ruralScene('sunda-terraces', 'farm', 200)).toBe('rice-dryer')
  expect(ruralScene('red-centre', 'rock', 480)).toBeNull()
  expect(ruralScene('andean-puna', 'rock', 3600)).toBe('trail-cairn')
  const sites: MeadowSite[] = []
  countrySites(sites, road, 0, road.total, () => true, x => x > 2000, () => 0, false, 'outback')
  expect(sites.length).toBeGreaterThan(0)
  expect(sites.every(s => s.model === 'stock-tank' && s.x <= 2000)).toBe(true)
})

it('reserves the visitor cost in a full scene and clears regional batches on departure', () => {
  const parent = new THREE.Group()
  const wayside = createWayside(parent)
  const sites: MeadowSite[] = Object.keys(kit).flatMap((key, i) => Array.from({ length: 8 }, (_, j) => ({
    model: key as keyof typeof kit, x: (i * 8 + j) * 20, y: 0, z: 0, petals: '', travel: 6,
  })))
  wayside.refill(sites)
  wayside.show('summer', true, true)
  const cost = parent.children.reduce((sum, mesh) => sum + (mesh as THREE.InstancedMesh).count * kit[mesh.name as keyof typeof kit].f.length / 4, 0)
  expect(cost).toBeLessThanOrEqual(5900)
  wayside.refill([])
  wayside.show('summer', true, true)
  expect(parent.children.some(m => m.visible)).toBe(false)
  wayside.dispose()
})
