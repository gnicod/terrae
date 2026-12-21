// World v2 junction heights (job J4): one solved height per OSM node id for the whole session.
//
// Every way through a junction is profiled on its own (road-profile.ts), so at the node they disagree by
// a few metres. The node gets ONE height: the mean of the incident profiles at the node weighted by road
// class (the bigger road decides), and every incident way is then eased to it (road-profile.ts easeMany).
// FIRST SOLVE WINS: a cell built later that asks for the same node gets the stored height, never a new mean,
// so two neighbouring cells agree to the bit whichever was built first (the same rule as the WaterRegistry).
// The mean is summed in way-id order, so it does not depend on the order the caller lists the ways in.

import { CLASS_WEIGHT, GRADE_CAP, MOUTH_FLAT_M, ease, easeMany, type NodeTarget, type Profile, type ProfileClass } from './road-profile'

export interface IncidentWay {
  wayId: number
  cls: ProfileClass
  /** The way's own profile height at the node */
  yAtNode: number
  profile?: Profile
  /** The node is an end of this way (a way that ends on another's side is the side road, whatever its class) */
  end?: boolean
  /** junction=roundabout: the node is on a ring, whose nodes all take one height */
  rb?: boolean
}

interface Top {
  w: number
  n: number
  through: number
  topEnds: number
  topThrough: number
}

/** The heaviest class at a node and who carries it (see NodeHeights.tops) */
function topOf(incident: readonly IncidentWay[]): Top {
  let w = 0
  for (const q of incident) w = Math.max(w, CLASS_WEIGHT[q.cls])
  const tops = incident.filter((q) => CLASS_WEIGHT[q.cls] === w)
  return { w, n: tops.length, through: incident.filter((q) => q.end === false).length, topEnds: tops.filter((q) => q.end === true).length, topThrough: tops.filter((q) => q.end === false).length }
}

/**
 * J13d: does a way of the node's heaviest class (`isEnd`: the node is one of its ends) carry the main road through the node, so it
 * gets no level mouth there? Two of the heaviest that both end at it are one road continued (a D road split into OSM ways at a
 * hairpin: before, both got a 28 m level mouth, a step of level road on the climb) when no way passes through the node; the one
 * heaviest way that passes through while a tied way ends on it is the main road of a T. A crossing of two tied through ways, or three
 * or more tied ways, keep their mouths
 */
export function carriesThrough(top: Top, isEnd: boolean): boolean {
  if (top.n !== 2) return false
  // Ends: only when nothing passes through the node (a way across the join makes it a T for both, the probe's side-road step)
  if (isEnd) return top.topEnds === 2 && top.through === 0
  return top.topThrough === 1 && top.topEnds === 1
}

/** A road seen from a node: the base height `d` metres along it, away from the node */
export interface Shoulder {
  d: number
  y: number
}

/**
 * J13d sag: a node two ways meet end to end (a plain continuation) that lies SAG_NODE_MIN_M or more under the chord of the road
 * `d` metres either side of it, with both shoulders above it, sits at the bottom of a gully the road is carried over (Tibidabo
 * s 4536: a 32 m piece ending in a DEM ravine, the next way climbing out of it, so each way saw half of the dip and the node
 * took its floor, 4.7 m under the shoulders at 470.95 and 470.7). Returns the chord's height at the node, or null when the node
 * is no sag. The depth a vertical curve of radius 1000 m has over 80 m is 0.8 m, so 2 m is a dip the DEM made
 */
export const SAG_NODE_MIN_M = 2
/** The shoulders are read this far from the node (a way shorter than this hands over to the next one through a plain continuation) */
export const SAG_REACH_M = 60

export function sagDeck(y0: number, a: Shoulder, b: Shoulder): number | null {
  const span = a.d + b.d
  if (!(span > 0)) return null
  const chord = a.y + ((b.y - a.y) * a.d) / span
  if (chord - y0 < SAG_NODE_MIN_M) return null
  if (Math.min(a.y, b.y) - y0 < SAG_NODE_MIN_M / 2) return null
  return chord
}

export class NodeHeights {
  private readonly heights = new Map<number, number>()
  /**
   * Per node: the heaviest incident class weight and how many ways carry it (a way below it, or tied, has a level mouth there), how
   * many ways pass through it, and how many of the heaviest ways end at it / pass through it (J13d: two of the heaviest that end there
   * are one road continued, and one that passes a tied way ending on it is the main road: neither gets a mouth)
   */
  private readonly tops = new Map<number, Top>()

  /** Ring components (J13b): the OSM nodes of ways tagged junction=roundabout that touch share one object holding the ring's level */
  private readonly rings = new Map<number, { level?: number }>()

  /** A roundabout way's nodes: they join the ring they touch (rings assembled of several ways become one) */
  joinRing(nodeIds: ArrayLike<number>): void {
    let comp: { level?: number } | undefined
    const merge = new Set<{ level?: number }>()
    // Vertices the smoothing inserts carry no OSM id (0): they join nothing (else every ring of the session became one)
    for (let i = 0; i < nodeIds.length; i++) {
      if (!nodeIds[i]) continue
      const c = this.rings.get(nodeIds[i])
      if (c) merge.add(c)
    }
    for (const c of merge) {
      if (!comp) comp = c
      else if (comp.level === undefined) comp.level = c.level
    }
    if (!comp) comp = {}
    for (let i = 0; i < nodeIds.length; i++) if (nodeIds[i]) this.rings.set(nodeIds[i], comp)
    // Nodes of the merged components that are not on this way
    for (const c of merge) if (c !== comp) for (const [id, v] of this.rings) if (v === c) this.rings.set(id, comp)
  }

  /**
   * A knot (J13b pass 3): junction nodes joined by a short way that ends at one of them (a connector, a slip, the short arm of
   * a staggered crossing) take ONE height, so the short way is level from mouth to mouth. The level is the level of a ring in the
   * knot (a ring way is drawn flat at it), else a node already solved (first solve wins), else the class-weighted mean of every
   * incident way at every node (summed in node id then way id order). Returns the level; every unsolved member gets it (a member
   * on a second ring keeps that ring's level)
   */
  solveKnot(members: ReadonlyArray<{ nodeId: number; incident: readonly IncidentWay[] }>): number {
    const sorted = [...members].sort((a, b) => a.nodeId - b.nodeId)
    const ringOf = (m: (typeof sorted)[number]) => (m.incident.some((w) => w.rb) ? this.rings.get(m.nodeId) : undefined)
    // A ring's level comes first: the ring is one surface and its ways are drawn flat at it, so a knot touching a ring takes it
    let level: number | undefined
    for (const m of sorted) {
      const r = ringOf(m)
      if (r?.level !== undefined) {
        level = r.level
        break
      }
    }
    if (level === undefined) {
      // J13d: a node solved already fixes the level, the one of the heaviest road first (a footway's node solved alone from its own
      // bridge deck, 10 m up, used to level the secondary it was tied to: Annecy km 6)
      let best = -1
      for (const m of sorted) {
        const h = this.heights.get(m.nodeId)
        if (h === undefined) continue
        const w = Math.max(0, ...m.incident.map((q) => CLASS_WEIGHT[q.cls]))
        if (w > best) {
          best = w
          level = h
        }
      }
    }
    if (level === undefined) {
      let sum = 0
      let wsum = 0
      for (const m of sorted) {
        for (const w of [...m.incident].sort((a, b) => a.wayId - b.wayId)) {
          const k = CLASS_WEIGHT[w.cls]
          sum += k * w.yAtNode
          wsum += k
        }
      }
      level = wsum > 0 ? sum / wsum : 0
    }
    for (const m of sorted) {
      if (this.heights.has(m.nodeId)) continue
      const r = ringOf(m)
      if (r && r.level === undefined) r.level = level
      this.setTop(m.nodeId, m.incident)
      // A member on another ring (two rings in one knot) keeps its own ring's level
      this.heights.set(m.nodeId, r?.level ?? level)
    }
    return level
  }

  private setTop(nodeId: number, incident: readonly IncidentWay[]): void {
    this.tops.set(nodeId, topOf(incident))
  }

  /** The height of a node, solving it from the incident profiles when nobody has yet. First solve wins */
  solve(nodeId: number, incident: readonly IncidentWay[]): number {
    const known = this.heights.get(nodeId)
    if (known !== undefined) return known
    // On a ring every node takes the ring's level (the first solved node of the ring fixes it): the ring is one surface
    const ring = this.rings.get(nodeId)
    if (ring && incident.some((w) => w.rb)) {
      if (ring.level === undefined) {
        const rbs = incident.filter((w) => w.rb)
        ring.level = rbs.reduce((a, w) => a + w.yAtNode, 0) / rbs.length
      }
      this.setTop(nodeId, incident)
      this.heights.set(nodeId, ring.level)
      return ring.level
    }
    const sorted = [...incident].sort((a, b) => a.wayId - b.wayId)
    let sum = 0
    let wsum = 0
    for (const w of sorted) {
      const k = CLASS_WEIGHT[w.cls]
      sum += k * w.yAtNode
      wsum += k
    }
    this.setTop(nodeId, sorted)
    const h = wsum > 0 ? sum / wsum : 0
    this.heights.set(nodeId, h)
    return h
  }

  /** A preview tile can read the roof of a tower at one junction and
   * street level at the next. Share impossible rises between the newly
   * solved junctions before easing the roads. Knots move as one and
   * previously drawn neighbours stay fixed. */
  limitRises(groups: number[][], links: { from: number; to: number; rise: number }[], floors?: ReadonlyMap<number, number>): void {
    const movable = new Map<number, number[]>()
    for (const group of groups) {
      if (group.some(id => this.rings.has(id))) continue
      let level = -Infinity
      for (const id of group) {
        movable.set(id, group)
        level = Math.max(level, floors?.get(id) ?? -Infinity)
      }
      if (level > this.heights.get(group[0])!) for (const id of group) this.heights.set(id, level)
    }
    const move = (group: number[], level: number) => {
      for (const id of group) this.heights.set(id, level)
    }
    for (let pass = 0; pass < 12; pass++) {
      let changed = false
      for (const { from, to, rise } of links) {
        const a = this.heights.get(from)!, b = this.heights.get(to)!
        const extra = Math.abs(b - a) - rise
        if (extra <= .005) continue
        const first = movable.get(from), last = movable.get(to)
        if (!first && !last) continue
        const shift = Math.sign(b - a) * extra / (first && last ? 2 : 1)
        if (first) move(first, a + shift)
        if (last) move(last, b - shift)
        changed = true
      }
      if (!changed) break
    }
  }

  /** J14: a node height solved elsewhere (a cell blob), kept as given; the first one wins like a solve does */
  load(nodeId: number, height: number): void {
    if (!this.heights.has(nodeId)) this.heights.set(nodeId, height)
  }

  /** Baked nodes carry the shared elevation but no incident classes.
   * Recover their mouth rules when a live way first needs easing. */
  needsIncident(nodeId: number): boolean {
    return this.heights.has(nodeId) && !this.tops.has(nodeId)
  }

  restoreIncident(nodeId: number, incident: readonly IncidentWay[]): void {
    if (incident.length > 1 && this.needsIncident(nodeId)) this.setTop(nodeId, incident)
  }

  get(nodeId: number): number | undefined {
    return this.heights.get(nodeId)
  }

  has(nodeId: number): boolean {
    return this.heights.has(nodeId)
  }

  size(): number {
    return this.heights.size
  }

  /** `profile` eased to `targetY` at its node `node` (index in the way's node list); see road-profile.ts */
  ease(profile: Profile, node: number, targetY: number): Profile {
    return ease(profile, node, targetY)
  }

  /** `profile` eased to every node of the way that has a stored height (`nodeIds` = the way's OSM node ids) */
  easeWay(profile: Profile, nodeIds: ArrayLike<number>, rb = false, retainEnds = false): Profile {
    if (rb) {
      // A ring way is flat at the ring's level, whole
      for (let i = 0; i < nodeIds.length; i++) {
        const level = this.rings.get(nodeIds[i])?.level
        if (level !== undefined) return { ...profile, y: new Float32Array(profile.y.length).fill(level) }
      }
    }
    const targets: NodeTarget[] = []
    const mine = CLASS_WEIGHT[profile.cls]
    for (let i = 0; i < nodeIds.length; i++) {
      const h = this.heights.get(nodeIds[i])
      if (h === undefined) continue
      const top = this.tops.get(nodeIds[i])
      const isEnd = i === 0 || i === nodeIds.length - 1
      // Where it meets a bigger (or equal) way, the mouth is level; the biggest way alone passes through
      const minor = !!top && top.w > 0 && (mine < top.w || (top.n > 1 && !carriesThrough(top, isEnd)) || (isEnd && top.through > 0))
      // A deck (straight) meeting a heavier way mid-span rests on it there
      const support = profile.straight && !isEnd && !!top && top.w > mine
      targets.push({ node: i, y: h, flat: minor ? MOUTH_FLAT_M : undefined, support: support || undefined })
    }
    // A neighbouring bake can have a different datum. Keep isolated
    // endpoints at their original elevation when there is enough run
    // for the level mouth and a smooth recovery inside the grade limit.
    if (retainEnds && targets.length && !profile.straight && !profile.dive) {
      const first = targets[0], last = targets[targets.length - 1]
      for (const node of [0, nodeIds.length - 1]) {
        const adjacent = node === 0 ? first : last
        if (node === adjacent.node) continue
        const at = profile.nodeAt[node]
        const span = Math.abs(profile.s[at] - profile.s[profile.nodeAt[adjacent.node]]) - (adjacent.flat ?? 0)
        const y = profile.y[at]
        if (Math.abs(y - adjacent.y) * 1.5 <= span * GRADE_CAP[profile.cls]) targets.push({ node, y })
      }
    }
    return targets.length ? easeMany(profile, targets) : profile
  }
}
