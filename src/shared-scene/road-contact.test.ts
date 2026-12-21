import { MeshBasicMaterial } from 'three'
import { describe, expect, it } from 'vitest'
import { RoadClearance } from '../shared/road-clearance'
import { trackFromLocal } from '../shared/route-track'
import { roadHeight, wheelContact } from './road-contact'
import { addRoadStrips, DASH, newBuf, stripMesh } from './road-mesh'

describe('stacked approaches', () => {
  it('keeps tyre height on the right deck and ignores the shoulder', () => {
    const base = newBuf()
    for (const y of [0, 7]) {
      const t = trackFromLocal([[0, 0], [20, 0]], () => y)!
      t.y.fill(y)
      addRoadStrips(base, newBuf(), t, [0, 10, 20], { half: 3, asphalt: DASH, edgeLines: false, dashes: false })
    }
    const material = new MeshBasicMaterial()
    const mesh = stripMesh(base, material)!
    const sample = roadHeight(mesh.geometry)
    for (const y of [0, 7]) {
      const contact = wheelContact(sample, 10, 1.5, 1, 0, y, 0)!
      expect(contact.y).toBeCloseTo(y + .06, 5)
      expect(contact.pitch).toBeCloseTo(0)
    }
    expect(sample(10, 3.2, 0)).toBeUndefined()
    mesh.geometry.dispose()
    material.dispose()
  })

  it('tests an overhanging footprint at the height of the actual crossing, in either direction', () => {
    for (const reverse of [false, true]) {
      const t = trackFromLocal(reverse ? [[80, 0], [0, 0]] : [[0, 0], [80, 0]], x => x / 5, { step: 80 })!
      t.y.set(reverse ? [16, 0] : [0, 16])
      const rule = new RoadClearance(t)
      expect(rule.hitRect(5, 0, 1, 0, 2, 2, 10, 12)).toBeNull()
      expect(rule.hitRect(40, 0, 1, 0, 2, 2, 10, 12)).not.toBeNull()
      expect(rule.hitR(20, 8.6, 9.5, 0, 1)).toBeNull()
      expect(rule.hitR(20, 8.6, 9.5, 0, 3)).not.toBeNull()
      expect(rule.hit(20, 8.6, 0)).toBeNull()
    }
  })
})
