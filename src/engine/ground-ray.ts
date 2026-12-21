// The world engine's straight-down ray (E4): the one raycast the ground probes still need, with one reused origin.
//
// GroundQuery (ground-query.ts) answers heights from the cells' samplers and DEMs. Three readers compare what is DRAWN
// instead, and a sampler cannot stand in for them:
// - the road mesh has no sampler at all (it is its own mesh, lifted and conformed over the terrain); the road probe
//   (data-road-bad, the J13 gate) and the traffic height probe measure that mesh against the terrain mesh and the cars;
// - the terrain sampler exists only for cells that build buildings or trees, and the probes are there to test the GPU
//   mesh itself, not a second copy of its heights;
// - the dev pickDown lists every visible mesh under a point (sprites need the camera).
// All of them are dev or sampled probes (every 50 m ridden, three cars a tick), never the riding path.
import * as THREE from 'three'

/** Rays start this high and point down (above any summit the world draws) */
export const RAY_TOP_M = 4000
const DOWN = new THREE.Vector3(0, -1, 0)

export class GroundRay {
  readonly raycaster: THREE.Raycaster
  private readonly origin = new THREE.Vector3()

  constructor(raycaster: THREE.Raycaster) {
    this.raycaster = raycaster
  }

  /** Every hit straight below (x, z) on `o` (its children too when `recursive`), nearest (highest) first */
  hits(o: THREE.Object3D, x: number, z: number, recursive = false): THREE.Intersection[] {
    this.origin.set(x, RAY_TOP_M, z)
    this.raycaster.set(this.origin, DOWN)
    return this.raycaster.intersectObject(o, recursive)
  }

  /** The highest point of `o` straight below (x, z), NaN when the ray misses */
  topY(o: THREE.Object3D, x: number, z: number): number {
    return this.hits(o, x, z)[0]?.point.y ?? Number.NaN
  }
}
