import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { CellStream, type CellBuilder } from './cell-stream'
import { cellCentre, cellKey, cellOf, type CellId } from '../v2/cells'
import { localProjection } from '../shared/projection'

const proj = localProjection(6.13, 45.9)

/** A builder that makes one tiny mesh per cell and records the order the builds started in */
function makeBuilder(order: string[]): CellBuilder {
  return function* (cell) {
    order.push(cellKey(cell))
    yield
    const g = new THREE.Group()
    g.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()))
    return g
  }
}

function run(cs: CellStream, ticks: number): void {
  for (let i = 0; i < ticks; i++) cs.tick(50)
}

describe('CellStream with a route ahead (SL1)', () => {
  const [x0, z0] = cellCentre(cellOf(0, 0, proj), proj)
  const own = cellOf(x0, z0, proj)
  const east = (n: number): CellId => ({ z: own.z, x: own.x + n, y: own.y })

  it('builds the rider, then the route cells, before the rest of the 3x3', () => {
    const order: string[] = []
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder(order))
    cs.setRider(x0, z0, Math.PI / 2)
    cs.setAhead([east(1), east(2)], [])
    run(cs, 200)
    expect(order[0]).toBe(cellKey(own))
    expect(order[1]).toBe(cellKey(east(1)))
    expect(order[2]).toBe(cellKey(east(2)))
    expect(cs.ringOf(east(2))).toBe(0)
  })

  it('a free ride (no setAhead) never wants a cell outside the 3x3 at R0', () => {
    const order: string[] = []
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder(order))
    cs.setRider(x0, z0, Math.PI / 2)
    run(cs, 200)
    expect(cs.ringOf(east(2))).toBe(1)
  })

  it('changing the ahead list re-plans, the same list does not', () => {
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder([]))
    cs.setRider(x0, z0, 0)
    run(cs, 5)
    cs.setAhead([east(1)], [])
    cs.tick(1)
    const before = cs.wanted().length
    cs.setAhead([east(1)], [])
    cs.tick(1)
    expect(cs.wanted().length).toBeLessThanOrEqual(before)
  })

  it('skips a cell whose tiles are loading and builds the next one, then comes back', () => {
    const order: string[] = []
    let blocked = true
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder(order), {
      dataState: (cell) => (cellKey(cell) === cellKey(east(1)) && blocked ? 'loading' : 'ready'),
    })
    cs.setRider(x0, z0, Math.PI / 2)
    cs.setAhead([east(1), east(2)], [])
    run(cs, 60)
    expect(order).not.toContain(cellKey(east(1)))
    expect(order).toContain(cellKey(east(2)))
    blocked = false
    run(cs, 60)
    expect(order).toContain(cellKey(east(1)))
    expect(cs.ringOf(east(1))).toBe(0)
  })

  it('holds an R1 cell with no data back while an R0 cell is still queued', () => {
    const order: string[] = []
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder(order), {
      dataState: (cell, ring) => (ring === 1 ? 'idle' : cellKey(cell) === cellKey(east(1)) ? 'loading' : 'ready'),
    })
    cs.setRider(x0, z0, Math.PI / 2)
    cs.setAhead([east(1)], [])
    run(cs, 60)
    // East(1) is R0 and loading: it is still queued, so no R1 cell may start
    for (const k of order) {
      const c = k.split('/').map(Number)
      expect(Math.abs(c[1] - own.x) <= 1 && Math.abs(c[2] - own.y) <= 1).toBe(true)
    }
  })
})

describe('CellStream with a lead (ST1)', () => {
  const [x0, z0] = cellCentre(cellOf(0, 0, proj), proj)
  const own = cellOf(x0, z0, proj)
  const high = { r0: 0, r1: 4, headingBias: 0.3, behindCos: -0.5, far: true, nearDetail: false }

  it('builds along the path ahead first and leaves the cells behind out', () => {
    const order: string[] = []
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder(order))
    cs.setRings(high)
    cs.setRider(x0, z0, Math.PI / 2)
    cs.setLead(6000)
    run(cs, 600)
    expect(order[0]).toBe(cellKey(own))
    const at = (dx: number, dy: number) => order.indexOf(cellKey({ z: own.z, x: own.x + dx, y: own.y + dy }))
    expect(at(3, 0)).toBeGreaterThan(0)
    // on the path: two cells ahead before the side neighbour, three ahead before the diagonal one
    expect(at(2, 0)).toBeLessThan(at(0, 1))
    expect(at(3, 0)).toBeLessThan(at(1, 1))
    expect(at(-3, 0)).toBe(-1)
  })

  it('a turn past REHEAD_RAD plans again with a lead, not without one', () => {
    const cs = new CellStream(new THREE.Group(), proj, makeBuilder([]))
    cs.setRings(high)
    cs.setRider(x0, z0, Math.PI / 2)
    cs.setLead(6000)
    cs.tick(1)
    const east = cs.wanted().map((w) => cellKey(w.cell))
    cs.setRider(x0, z0, -Math.PI / 2)
    cs.tick(1)
    expect(cs.wanted().map((w) => cellKey(w.cell))).not.toEqual(east)
    expect(cs.wanted().some((w) => w.cell.x === own.x - 4)).toBe(true)
  })
})

describe('paced terrain work', () => {
  it('uses the next frame budget once, then publishes and reveals on separate draw ticks', () => {
    let ms = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => ms)
    const published = vi.fn()
    let steps = 0
    const cs = new CellStream(new THREE.Group(), proj, function* () {
      for (let i = 0; i < 4; i++) {
        steps++
        ms++
        yield
      }
      return new THREE.Group()
    }, { onLive: published })
    try {
      cs.tick(1)
      expect(steps).toBe(1)
      cs.advanceBuild(2)
      cs.advanceBuild(2)
      expect(steps).toBe(3)
      expect(cs.stats().spareSlices).toBe(1)
      expect(cs.tick(2)).toBe(0)
      expect(steps).toBe(3)
      cs.advanceBuild(2)
      expect(steps).toBe(4)
      expect(published).not.toHaveBeenCalled()
      cs.tick(1)
      expect(published).toHaveBeenCalledOnce()
      expect(cs.stats().live).toBe(0)
      cs.tick(1)
      expect(cs.stats().live).toBe(1)
    } finally {
      cs.dispose()
      clock.mockRestore()
    }
  })

  it('releases an unpublished group on disposal or a distant replan', () => {
    for (const move of [true, false]) {
      const dispose = vi.fn()
      const onLive = vi.fn()
      const cs = new CellStream(new THREE.Group(), proj, function* () {
        yield
        const g = new THREE.Group()
        const geo = new THREE.BufferGeometry()
        geo.addEventListener('dispose', dispose)
        g.add(new THREE.Mesh(geo, new THREE.MeshBasicMaterial()))
        return g
      }, { onLive })
      cs.tick(0)
      cs.advanceBuild(3)
      if (move) {
        cs.setRider(50_000, 0, 0)
        cs.tick(0)
        expect(dispose).toHaveBeenCalledOnce()
      }
      cs.dispose()
      expect(dispose).toHaveBeenCalledOnce()
      expect(onLive).not.toHaveBeenCalled()
    }
  })

  it('does not spend spare slices while waiting for a worker', () => {
    const cs = new CellStream(new THREE.Group(), proj, function* () {
      yield Promise.resolve()
      return new THREE.Group()
    })
    cs.tick(10)
    cs.advanceBuild(3)
    expect(cs.stats().spareSlices).toBe(0)
    cs.dispose()
  })
})
