// J16: the session road network of a ride that mixes baked cells and live ones.
//
// RoadNetwork.loadSolved freezes the whole network (a bake solved every profile, nothing is profiled here). In a ride where
// some cells fell back to the live path, the ways of those cells must still be profiled and solved here, so the freeze is
// per cell instead: a cell whose ways all came from blobs does nothing but addWays (the frozen behaviour); any other cell
// takes the normal live path. Blob ways already hold their profile, so the live path skips them (fill returns false)
// road-network.ts is not ours to edit: a per-way flag there would be cleaner than the Reflect below

import { RoadNetwork, type FieldRunner, type NetCell, type NetWay, type SolvedWay } from '../v2/road-network'
import type { Steps } from '../shared/steps'

export class HybridNetwork extends RoadNetwork {
  protected override readonly rebuildMisfits = true
  private readonly blobWays = new Set<number>()

  constructor(runField?: FieldRunner) {
    super(runField)
  }

  override *loadSolvedSteps(ways: readonly NetWay[], solved: ReadonlyMap<number, SolvedWay>, nodes: Iterable<readonly [number, number]>): Generator<void, number[]> {
    const misfits = yield* super.loadSolvedSteps(ways, solved, nodes)
    // The base class froze itself: unfreeze, this class decides per cell
    Reflect.set(this, 'frozen', false)
    // A ride keeps the original sample positions and rebuilds a misfit
    // locally. Free flight can also reuse profiles fitted to another frame.
    const skip = misfits.length ? new Set(misfits) : null
    for (const w of ways) if (solved.has(w.id) && !skip?.has(w.id)) this.blobWays.add(w.id)
    return misfits
  }

  override *ensureProfilesSteps(cell: NetCell): Steps<void> {
    const ways = cell.graph.ways
    let allBlob = true
    for (const w of ways) {
      if (!this.blobWays.has(w.id)) {
        allBlob = false
        break
      }
    }
    if (allBlob) {
      this.addWays(ways)
      return
    }
    yield* super.ensureProfilesSteps(cell)
  }

  /** Ways that came from blobs (stats and tests) */
  get blobWayCount(): number {
    return this.blobWays.size
  }
}
