// World v2 traffic (jobs J11, J13d phase 4): cars on the roads of the R0 cells, one instanced mesh for the whole world.
//
// The cells hand over their lanes (lib/world-v2/traffic-runs.ts, `group.userData.lanes`); the planner works out
// each lane's distance to the rider's route (and which way it runs against the route) in slices of a frame: a car never
// drives the rider's lane, the rider's own road carries oncoming cars only. The pool of cars drives the runs
// (lib/world-v2/traffic-drive.ts): class speeds, both directions, spacing, curves, crossings, the next way. The lanes
// carry their own heights (the road profile, bridges included). One draw call; the headlamps and tail lamps of the mesh
// glow when the light is low (headlightLevel).
import * as THREE from 'three'
import type { Step } from '../shared/steps'
import { carXZ, headingXZ, CARS } from '../shared/ambient'
import { ON_ROUTE_M, runSteps, type TrafficLane, type TrafficRun, type TrafficRuns } from '../v2/traffic-runs'
import { refill, spawnTraffic, stepTraffic, type TrafficCar } from '../v2/traffic-drive'
import { headlightLevel } from '../v2/traffic-lamps'
import { LIFE_KIT } from '../shared-scene/life-scene'
import { seeded, tintWhiteOnly } from '../shared-scene/gouache'

/** Cars in the pool: v1's Low and High counts (2 and 5) times this: the cells have many roads, not a few side roads */
export const POOL_FACTOR = 6
/** The tyres sit on the strip's crown: the road mesh lies 0.05 (edge) to 0.07 (centre) over the profile the lanes carry */
export const CAR_LIFT_M = 0.06

export interface TrafficHandle {
  mesh: THREE.InstancedMesh
  /** The lanes of the live R0 cells (changes: planning restarts, cars on a surviving run keep driving) */
  setLanes(lanes: readonly TrafficLane[]): void
  /**
   * Work the planner for up to `ms` (distances to the route, then the runs); `dist` is the rider route's distance,
   * `tangent` its unit direction at the nearest point (null off the route)
   */
  tick(ms: number, dist: (x: number, z: number) => number, tangent?: (x: number, z: number) => [number, number] | null): void
  update(dt: number, cam: THREE.Vector3, obstacles?: ReadonlyArray<{ x: number; z: number }>): void
  /** The sun's elevation in degrees: the lamps glow below it (golden hour, dusk, dawn) */
  setSunElevation(el: number): void
  /** Cars on the road now */
  active(): number
  /** Cars within `r` metres of `cam` */
  within(cam: THREE.Vector3, r: number): number
  /** Cars on the rider's road (oncoming) */
  ridden(): number
  /** Where the active cars are drawn (x, y, z of each) */
  positions(): Array<[number, number, number]>
  /** Runs held (review) */
  runs(): number
  /** Lamp glow now, 0..1 */
  lamps(): number
  dispose(): void
}

/** The body of a car as v1 builds it, with a lamp id per vertex: 1 headlamps (pale), 2 tail lamps (red) */
function lampGeometry(): THREE.BufferGeometry {
  const geo = LIFE_KIT.carGeometry()
  const col = geo.getAttribute('color')
  const head = new THREE.Color('#f3f0e0')
  const tail = new THREE.Color('#a8322c')
  const lamp = new Float32Array(col.count)
  for (let i = 0; i < col.count; i++) {
    const r = col.getX(i)
    const g = col.getY(i)
    const b = col.getZ(i)
    if (Math.abs(r - head.r) + Math.abs(g - head.g) + Math.abs(b - head.b) < 0.02) lamp[i] = 1
    else if (Math.abs(r - tail.r) + Math.abs(g - tail.g) + Math.abs(b - tail.b) < 0.02) lamp[i] = 2
  }
  geo.setAttribute('aLamp', new THREE.BufferAttribute(lamp, 1))
  return geo
}

const LAMP_UNIFORM = { value: 0 }

/** The lamps glow through the material's emissive term: a headlamp warm white, a tail lamp red */
function lamped<M extends THREE.MeshLambertMaterial>(m: M): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.uLamps = LAMP_UNIFORM
    sh.vertexShader = 'attribute float aLamp;\nvarying float vLamp;\n' + sh.vertexShader.replace('#include <color_vertex>', '#include <color_vertex>\n  vLamp = aLamp;')
    sh.fragmentShader =
      'uniform float uLamps;\nvarying float vLamp;\n' +
      sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n  totalEmissiveRadiance += uLamps * (step(0.5, vLamp) * step(vLamp, 1.5) * vec3(1.6, 1.45, 1.1) + step(1.5, vLamp) * vec3(1.1, 0.12, 0.08));',
      )
  }
  m.customProgramCacheKey = () => prevKey + '-lamps'
  return m
}

export function createTraffic(scale: number): TrafficHandle {
  const pool = Math.max(4, Math.min(CARS.high * POOL_FACTOR, Math.round(CARS.low * scale * POOL_FACTOR)))
  const rand = seeded(7919)
  const colours = LIFE_KIT.CAR_COLOURS
  const geo = lampGeometry()
  const mat = lamped(tintWhiteOnly(new THREE.MeshLambertMaterial({ vertexColors: true })))
  const mesh = new THREE.InstancedMesh(geo, mat, pool)
  mesh.count = 0
  mesh.frustumCulled = false
  mesh.userData.caster = true
  mesh.userData.kind = 'traffic'
  let lanes: TrafficLane[] = []
  let runs: TrafficRun[] = []
  let cars: TrafficCar[] = []
  let drawn: Array<[number, number, number]> = []
  let ridden = 0
  let pending: TrafficLane[] | null = null
  let planner: ReturnType<typeof plan> | null = null
  const E = new THREE.Euler()
  const Q = new THREE.Quaternion()
  const V = new THREE.Vector3()
  const S = new THREE.Vector3(1, 1, 1)
  const M = new THREE.Matrix4()
  const cam2 = { x: 0, z: 0 }

  // Keep the previous network live until all three phases finish, including
  // neighbourhood and endpoint linking on dense city streets.
  function* plan(next: TrafficLane[], dist: Parameters<TrafficHandle['tick']>[1], tangent: Parameters<TrafficHandle['tick']>[2]): Generator<Step, TrafficRuns> {
    const held = new Map<TrafficLane, Float32Array>()
    const aligned = new Map<TrafficLane, Int8Array>()
    let samples = 0
    for (const lane of next) {
      const d = new Float32Array(lane.n)
      const al = new Int8Array(lane.n)
      for (let i = 0; i < lane.n; i++) {
        if (++samples % 128 === 0) yield
        d[i] = dist(lane.x[i], lane.z[i])
        if (tangent && d[i] < ON_ROUTE_M) {
          const tg = tangent(lane.x[i], lane.z[i])
          if (tg) {
            const a = Math.max(0, i - 1)
            const b = Math.min(lane.n - 1, i + 1)
            const dx = lane.x[b] - lane.x[a]
            const dz = lane.z[b] - lane.z[a]
            const L = Math.hypot(dx, dz) || 1
            const dot = (dx * tg[0] + dz * tg[1]) / L
            al[i] = Math.abs(dot) < 0.5 ? 0 : dot > 0 ? 1 : -1
          }
        }
      }
      held.set(lane, d)
      aligned.set(lane, al)
    }
    return yield* runSteps(next, dist, 80, lane => held.get(lane), lane => aligned.get(lane))
  }

  function adopt(next: { lanes: TrafficLane[]; runs: TrafficRun[] }) {
    // A car whose run is still there keeps driving it; the others leave (and come back far from the camera)
    for (const c of cars) {
      if (!c.active) continue
      const lane = lanes[c.run.road]
      const ri = next.runs.findIndex((r) => next.lanes[r.road] === lane && r.a === c.run.a && r.b === c.run.b && r.ridden === c.run.ridden)
      if (ri >= 0) c.run = next.runs[ri]
      else c.active = false
    }
    lanes = next.lanes
    runs = next.runs
  }

  return {
    mesh,
    setLanes(next) {
      pending = [...next]
      // Invalidate the whole pending plan. A route swap can keep the same lanes.
      planner = null
    },
    tick(ms, dist, tangent) {
      if (!pending) return
      planner ??= plan(pending, dist, tangent)
      const deadline = performance.now() + ms
      do {
        const step = planner.next()
        if (!step.done) continue
        pending = null
        planner = null
        adopt(step.value)
        if (!cars.length && runs.length) cars = spawnTraffic(pool, runs, lanes, cam2, rand, colours.length)
        break
      } while (performance.now() < deadline)
    },
    update(dt, cam, obstacles) {
      if (!runs.length || !cars.length) {
        mesh.count = 0
        drawn = []
        ridden = 0
        return
      }
      cam2.x = cam.x
      cam2.z = cam.z
      stepTraffic(cars, runs, lanes, dt, cam2, obstacles)
      refill(cars, runs, lanes, cam2, rand, colours.length)
      let n = 0
      ridden = 0
      drawn = []
      for (const c of cars) {
        if (!c.active) continue
        const t = lanes[c.run.road]
        const [x, z] = carXZ(c, t)
        const [hx, hz] = headingXZ(c, t)
        // Height and pitch from the lane's own profile
        let i = 0
        while (i < t.n - 2 && t.s[i + 1] < c.s) i++
        const span = t.s[i + 1] - t.s[i] || 1
        const y = t.y[i] + ((t.y[i + 1] - t.y[i]) * (c.s - t.s[i])) / span
        const pitch = Math.atan(((t.y[i + 1] - t.y[i]) / span) * c.dir)
        E.set(0, Math.atan2(-hz, hx), pitch)
        M.compose(V.set(x, y + CAR_LIFT_M, z), Q.setFromEuler(E), S)
        mesh.setMatrixAt(n, M)
        mesh.setColorAt(n, colours[c.colour])
        drawn.push([x, y + CAR_LIFT_M, z])
        if (c.run.ridden) ridden++
        n++
      }
      mesh.count = n
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    },
    setSunElevation(el) {
      LAMP_UNIFORM.value = headlightLevel(el)
    },
    active: () => mesh.count,
    within(cam, r) {
      let k = 0
      for (const p of drawn) if (Math.hypot(p[0] - cam.x, p[2] - cam.z) <= r) k++
      return k
    },
    ridden: () => ridden,
    positions: () => drawn,
    runs: () => runs.length,
    lamps: () => LAMP_UNIFORM.value,
    dispose() {
      geo.dispose()
      mat.dispose()
      mesh.dispose()
    },
  }
}
