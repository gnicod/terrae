// World v2 dense-cell triangle budget (job J11b), pure.
//
// The world has one triangle cap. Terrain, roads, water, the far rings, the route overlay and the cars are fixed
// costs; what is left is the "dressing" (buildings, trees, life, fields) of the nine R0 cells. Each cell asks the
// ledger for an allowance: the dressing pool is shared by water-filling over the cells' demands (a sparse cell takes
// only what it wants and leaves the rest to the dense ones, so an empty alpine cell does not hoard budget a city cell
// needs), then the cell's allowance is split over the five categories by weight, again capped at each demand.

/**
 * The frame's drawn triangles the world aims at: the plan's 450k cap less the 10 % reserve (extras, rails and portals have been
 * inside the ledger since J12, the reserve stays for the ceiling). The frustum drops a share of what is built (measured at 960x540: Paris 0.60, Alpe d'Huez 0.77, Annecy 0.42), so the
 * ledger works in BUILT triangles: target = DRAWN_CAP / visible, `visible` being the running drawn / built of the live world.
 */
export const DRAWN_CAP = 405_000
/** A world whose terrain and roads leave the dressing less than KEEP of what it asks may spend the reserve, up to this (the plan's cap less a margin) */
export const DRAWN_CEILING = 440_000
/** The detail tiers the caps are keyed by (lib/world3d/detail.ts DetailTier) */
export type CapTier = 'low' | 'medium' | 'high' | 'ultra' | 'epic'
export interface TierCaps {
  cap: number
  ceiling: number
}
/**
 * S2: the drawn cap by tier. Medium keeps J11b's 405k / 440k exactly (the harness default of 405k was tuned there). Ultra has no
 * row of its own in the plan: it rides the High row. `?w3ddiet=off` gives every tier today's pair.
 * S2b: High is 564k / 564k, PROVISIONAL: the most the S23 has been seen to hold its frame time at (Alpe km 9 High before S2b,
 * 564k drawn / 156 calls); no reserve above it. With the terrain and the lines priced, Alpe km 9 with the rider cell's trees back
 * reads ~570k in the ledger's count, so even this cap leaves its latch on (the latch only stops R1 growing and drops the slack
 * cells the rider left; no cell within 300 m changes). The final number is the founder's 45-minute S23 soak at Alpe
 */
/** S2b: the S23-proven drawn triangles (Alpe km 9 High, 564k / 156 calls) */
export const HIGH_CAP = 564_000
export const TIER_CAPS: Readonly<Record<CapTier, TierCaps>> = {
  // The 300k / 330k row is deferred until a real low-end device check: Low keeps today's pair
  low: { cap: DRAWN_CAP, ceiling: DRAWN_CEILING },
  medium: { cap: DRAWN_CAP, ceiling: DRAWN_CEILING },
  high: { cap: HIGH_CAP, ceiling: HIGH_CAP },
  ultra: { cap: HIGH_CAP, ceiling: HIGH_CAP },
  epic: { cap: 600_000, ceiling: 650_000 },
}
/** S2a's High row (480k / 520k), what ?w3dpop=off returns */
export const HIGH_CAPS_S2A: TierCaps = { cap: 480_000, ceiling: 520_000 }
/** The caps of a tier (an unknown tier is Medium); `diet` false is today's single pair; `pop` false is S2a's High / Ultra row */
export function capsFor(tier: string | undefined, diet = true, pop = true): TierCaps {
  if (!diet) return { cap: DRAWN_CAP, ceiling: DRAWN_CEILING }
  if (!pop && (tier === 'high' || tier === 'ultra')) return HIGH_CAPS_S2A
  return TIER_CAPS[(tier ?? 'medium') as CapTier] ?? TIER_CAPS.medium
}
export const KEEP = 0.75
/** The ledger aims this share of DRAWN_CAP: what no ledger sees (near stuff, rider, overlay) lands Alpe km 9 at 415k against a 405k target (J13b) */
export const TARGET_SHARE = 0.88
/** Drawn / built before the first frame says otherwise, and the range the running value may take */
export const VISIBLE_DEFAULT = 0.6
export const VISIBLE_MIN = 0.4
export const VISIBLE_MAX = 0.95
/** R0 cells in the rider's 3x3 */
export const R0_CELLS = 9
/**
 * R1 cells the ledger prices: the 5x5 square less the 3x3. The stream keeps the 7x7 (40 cells) but R1 is optional past the
 * 5x5's reach: `admitR1` stops the idle ring growing once the world is at its cap (Alpe km 9 at rest read 414.6k drawn on 405k,
 * Paris 445k with 27 of 49 cells built). Pricing all 40 starved Paris's R0 buildings (bld 125k to 71k), so only the near ring is priced
 */
export const R1_CELLS = 16
/** What an R1 cell (terrain, painted roads, water) costs before one has been built (Alpe 2.7k, Paris 7k, measured) */
export const R1_GUESS = 3_000
/** What the fixed part of an R0 cell (terrain, roads, water) costs before it is known */
export const FIXED_R0_GUESS = 40_000
/** The far rings' triangles before they are built (measured 48-65k at the three sites) */
export const FAR_GUESS = 55_000
/** Never plan the dressing pool below this (a cap that left nothing would only empty the world) */
export const POOL_MIN = 60_000
/**
 * J13b: the reserve lifts a short pool up to this and no further. A world whose soft target already leaves more does not spend it
 * (Alpe d'Huez km 9 planned 211k of dressing on the ceiling and drew 487k on its 405k cap)
 */
export const RESERVE_POOL = 150_000
/** J13b: after calibration, the planned grants may exceed the pool by this much before the dearest cells are planned again */
export const REPLAN_MARGIN = 1.05
/** A cell whose grant covers this share of its demand is not dense: it takes the whole demand (the dense rules cost looks, a few percent do not) */
export const DENSE_MARGIN = 0.92
/**
 * May one more R1 cell start (J13 chore a)? The built triangles of the live world plus one more R1 cell at the live mean, seen
 * through the frustum (`visible`), stay under the drawn cap. Until the ledger is calibrated the guess rules, and a world with
 * fewer than R1_CELLS live R1 cells always grows (the ring the plan priced).
 * reserve is the distant geometry a camera turn can bring back in one frame.
 */
export function admitR1(builtTotal: number, liveR1: readonly number[], visible: number, cap = DRAWN_CAP, reserve = 0): boolean {
  if (liveR1.length < R1_CELLS) return true
  const mean = liveR1.reduce((a, t) => a + t, 0) / liveR1.length
  return (builtTotal + mean) * visible + Math.max(0, reserve) <= cap
}

/** All R1 cells in built triangles: the live ones as they are, the unbuilt ones at their mean (or the guess while none is) */
export function r1Estimate(liveTris: readonly number[], cells = R1_CELLS): number {
  const sum = liveTris.reduce((a, t) => a + t, 0)
  const mean = liveTris.length ? sum / liveTris.length : R1_GUESS
  return sum + mean * Math.max(0, cells - liveTris.length)
}

/** Weight of the guess against the cells seen so far: the first cell built is the rider's and the densest, it must not stand for all nine */
const PRIOR_CELLS = 4
/** The cells still to be seen are dearer than the mean of the ones seen more often than not (Paris: 44-54k planned, 58k on average, one at 138k) */
const UNSEEN_MARGIN = 1.2

export interface Mix {
  bld: number
  trees: number
  life: number
  fields: number
  /** Extras (J12): OSM walls, fences, power lines and the like, rails, crossings, portals, road-edge furniture, snow walls */
  extras: number
  /** Ground cover (J13d phase 4): flowers and plants on the rider's verges; absent counts 0 */
  cover?: number
}

export const sumMix = (m: Mix): number => m.bld + m.trees + m.life + m.fields + m.extras + (m.cover ?? 0)

/**
 * Contested resource split: buildings keep priority, trees next, life thins first. Extras (J12) take their 7 % out of the
 * buildings' share in a built-up cell and out of the trees' in a sparse one (`weightsFor`); the ground cover's 3 % (J13d) comes out of the trees' in both; both sets sum to 1
 */
export const MIX_WEIGHTS: Mix = { bld: 0.53, trees: 0.24, life: 0.06, fields: 0.07, extras: 0.07, cover: 0.03 }
export const SPARSE_WEIGHTS: Mix = { bld: 0.6, trees: 0.17, life: 0.06, fields: 0.07, extras: 0.07, cover: 0.03 }

/** The weights of a cell by what it asks: more building than tree demand is a built-up cell */
export const weightsFor = (want: Mix): Mix => (want.bld >= want.trees ? MIX_WEIGHTS : SPARSE_WEIGHTS)

/**
 * J13b: the most a cell's near-route demand (`CellDemand.near`) may claim whatever the water-fill gives. The rider sees what stands
 * within ~120 m of the route at every metre; Tibidabo's dressing pool sat at POOL_MIN (6.7k a cell) and the rider's road had
 * 210 triangles of furniture, no tree within 120 m and no extras, where v1 drew 6.5k of walls and ~30 trees
 */
/** Pass 3: 48k (was 36k) once the near houses are priced plain and the trees at their far cost: the rider cell's band fits */
export const NEAR_MAX = 48_000
/**
 * J13b: a re-planned cell keeps at least this much dressing (Alpe d'Huez km 9: nine cells at their 36k near floor spent 233k on a
 * 209k pool and drew 420k on the 405k cap, with no cell above its floor for a grant-based re-plan to take from)
 */
export const NEAR_MIN = 12_000

/** What a cell wants (triangles, uncapped) and its fixed cost */
export interface CellDemand {
  /** Triangles the ledger granted the cell when it planned (set by `plan`) */
  granted?: number
  /** J13b: the cell was planned again after calibration (`overspent`), never twice */
  replanned?: boolean
  /** J13b: the most the re-plan lets the cell spend (what it spent, the overspend taken off) */
  cap?: number
  want: Mix
  /**
   * FR1: the part of `want.trees` that is a wood by the rider's road (the forest fill). The cells still to be planned are assumed to
   * want what the known ones do WITHOUT it: an unseen neighbour of a forest cell is not a forest cell, and pricing it as one shared the
   * pool into nine and starved the rider's wood (it got the equal ninth, a plain cell's trees)
   */
  wood?: number
  /**
   * J13b: the part of `want` that stands by the route (furniture of the rider's road, features, houses and trees within reach of
   * it): granted on top of the cell's share of the pool, up to NEAR_MAX in all; that share is split by weight over the rest as before
   */
  near?: Mix
  /** Terrain + roads + water of the cell */
  fixed: number
  /** S2b: the cell's first plan, kept for its R0 life (plan once) */
  budget?: CellBudget
  /** S2b ledger categories, both inside `fixed`: the cell's terrain triangles, and its landscape lines (F4) priced at their cap before they are laid */
  terrain?: number
  lines?: number
}

/** S2b: what the ledger counts, by category, in built triangles (the R0 cells it knows and the rest of the world) */
export interface LedgerCategories {
  terrain: number
  lines: number
  /** Roads, water, structures of the R0 cells */
  fixed: number
  /** R1 cells, far rings, overlay, cars (worldFixed) */
  world: number
  /** The grants of the planned cells */
  dressing: number
}

/**
 * J13b pass 3: the buildings' first claim on a short near grant. Tibidabo km 0.5's rider cell scaled all five categories down to
 * NEAR_MAX and its buildings got 13.9k of the 24k their street asked (992 houses within 120 m of the route cut, 80 drawn)
 */
export const NEAR_BLD_FIRST = 0.65
/**
 * J13b: ... and the extras (the rider's road furniture and the features by the route) the next claim, ahead of the verge trees. Alpe
 * km 9's rider cell, re-planned to 19.5k, gave its 7.7 km of rider's road 1.5k of extras against 5.3k of trees: one triangle of
 * furniture in the 100 m by the rider
 */
export const NEAR_EXTRAS_FIRST = 0.2
/** F1: the share of a capped near grant the verge cover keeps (kit first, then the flowers at 7 a metre; a Nice rider cell asks 3-5k of a ~12k cap) */
export const NEAR_COVER_FIRST = 0.4

/**
 * The near demand a cell is granted first: each category capped at its want; past NEAR_MAX the buildings keep up to NEAR_BLD_FIRST
 * of it, the extras up to NEAR_EXTRAS_FIRST, and the rest is scaled down
 */
/**
 * S2b: the verge trees' first claim on a short near grant, ahead of the buildings (plan-once ledger only). Alpe km 9's rider cell,
 * held at NEAR_MIN, gave 0.65 to its houses, 0.2 to the extras and 0.4 to the cover: nothing was left for a tree (30 triangles each)
 */
export const NEAR_TREES_FIRST = 0.2

export function nearGrant(want: Mix, near: Mix | undefined, max = NEAR_MAX, treesFirst = false): Mix {
  const out: Required<Mix> = { bld: 0, trees: 0, life: 0, fields: 0, extras: 0, cover: 0 }
  if (!near) return out
  const keys = Object.keys(out) as Array<keyof Mix>
  for (const k of keys) out[k] = Math.max(0, Math.min(want[k] ?? 0, near[k] ?? 0))
  const sum = sumMix(out)
  if (sum > max) {
    const asked = { ...out }
    // S2b: the trees claim first, then each share is capped by the room the earlier ones left (the shares sum past 1)
    const trees = treesFirst ? Math.min(asked.trees, Math.floor(max * NEAR_TREES_FIRST)) : 0
    const bld = Math.min(asked.bld, Math.floor(max * NEAR_BLD_FIRST), treesFirst ? max - trees : Infinity)
    const extras = Math.min(asked.extras, Math.floor(max * NEAR_EXTRAS_FIRST), treesFirst ? max - trees - bld : Infinity)
    // F1: the verge kit is the near cover ask (about 1k, 2 % of NEAR_MAX): kept whole, like the extras' first share, not scaled with the trees
    const cover = Math.min(asked.cover, Math.floor(max * NEAR_COVER_FIRST), treesFirst ? max - trees - bld - extras : Infinity)
    if (treesFirst) {
      const rest = sum - asked.bld - asked.extras - asked.cover - asked.trees
      const room = Math.max(0, max - trees - bld - extras - cover)
      for (const k of keys) out[k] = k === 'bld' ? bld : k === 'extras' ? extras : k === 'cover' ? cover : k === 'trees' ? trees : rest > 0 ? Math.floor((asked[k] * Math.min(room, rest)) / rest) : 0
      // The room left goes back to the trees' rest, then the buildings, then the extras
      out.trees = Math.min(asked.trees, max - (sumMix(out) - out.trees))
      out.bld = Math.min(asked.bld, max - (sumMix(out) - out.bld))
      out.extras = Math.min(asked.extras, max - (sumMix(out) - out.extras))
      return out
    }
    const rest = sum - asked.bld - asked.extras - asked.cover
    const room = Math.max(0, max - bld - extras - cover)
    for (const k of keys) out[k] = k === 'bld' ? bld : k === 'extras' ? extras : k === 'cover' ? cover : rest > 0 ? Math.floor((asked[k] * Math.min(room, rest)) / rest) : 0
    // What the others do not need goes back to the buildings, then to the extras
    out.bld = Math.min(asked.bld, max - (sumMix(out) - out.bld))
    out.extras = Math.min(asked.extras, max - (sumMix(out) - out.extras))
  }
  return out
}

export interface CellBudget {
  /** Triangles the cell may spend on the four categories */
  total: number
  mix: Mix
  /** J13b: the near-route part of `mix` (inside it), granted first */
  near: Mix
  /** The cell asked for more than it got */
  dense: boolean
  /** The dressing pool shared by the nine cells and the cell's demand, for the hooks */
  pool: number
  want: number
  /** The fixed cost the plan assumed for the whole world, and the target it aimed at (both in built triangles) */
  fixedEst: number
  /** The cell's own fixed cost (terrain + roads + water) */
  fixed: number
  targetEst: number
}

/** Water-filling: give each its demand when the equal share covers it, else the equal share of what is left */
export function waterFill(demands: readonly number[], pool: number): number[] {
  const order = demands.map((_d, i) => i).sort((a, b) => demands[a] - demands[b])
  const out = new Array<number>(demands.length).fill(0)
  let left = Math.max(0, pool)
  for (let k = 0; k < order.length; k++) {
    const i = order[k]
    const give = Math.min(demands[i], left / (order.length - k))
    out[i] = give
    left -= give
  }
  return out
}

/** Split `total` over the categories by `MIX_WEIGHTS`, each capped at its demand, the rest going to the others */
export function splitMix(want: Mix, total: number): Mix {
  const weights = weightsFor(want)
  const keys = Object.keys(weights) as Array<keyof Mix>
  const out: Required<Mix> = { bld: 0, trees: 0, life: 0, fields: 0, extras: 0, cover: 0 }
  let left = Math.max(0, total)
  let open = keys.filter((k) => (want[k] ?? 0) > 0)
  while (open.length && left > 1e-6) {
    const w = open.reduce((a, k) => a + (weights[k] ?? 0), 0)
    const next: typeof open = []
    let used = 0
    for (const k of open) {
      const share = (left * (weights[k] ?? 0)) / w
      const room = (want[k] ?? 0) - out[k]
      const give = Math.min(share, room)
      out[k] += give
      used += give
      if (room > share + 1e-6) next.push(k)
    }
    left -= used
    if (used < 1e-6) break
    open = next
  }
  for (const k of keys) out[k] = Math.floor(out[k])
  return out
}

/** The cells that are live or building (R0) and what the rest of the world costs */
export class BudgetLedger {
  private readonly cells = new Map<string, CellDemand>()
  /** The last plans, one line each, for the `data-cell-plans` hook */
  readonly history: string[] = []
  /** Fixed cost of everything that is not an R0 cell's own: R1 cells, far rings, overlay, cars (set by the world) */
  worldFixed: () => number = () => 120_000
  /** The tier's drawn cap and ceiling (S2): `target` and `ceiling` below follow them */
  cap = DRAWN_CAP
  capCeiling = DRAWN_CEILING
  target = (DRAWN_CAP * TARGET_SHARE) / VISIBLE_DEFAULT
  ceiling = DRAWN_CEILING / VISIBLE_DEFAULT
  /** Running drawn / built */
  visible = VISIBLE_DEFAULT
  /**
   * S2b plan once: a cell's grant is decided at its first plan and kept for its R0 life (a heal or any rebuild returns the same
   * budget); the near floor comes out of the pool, NEAR_MIN kept for each route cell still to plan; a re-plan after calibration never
   * takes a cell `overspent`'s `protect` names (the rider within POP_R_M). False (?w3dpop=off) is J13b's plan-then-cut
   */
  planOnce = true
  /** S2b: cells whose grant a re-plan cut (each once per life), and those of them `protect` would have named */
  cuts = 0
  /**
   * S2b: the R0 cells the route passes through or within the near-building reach of (the world reads them off the track). The route
   * cells still to plan are counted from it; absent, they are guessed from the known cells (the rider's cell, planned first, would
   * guess all eight others are route cells and take a ninth of the pool: Paris km 2 lost its verge trees)
   */
  routeKeys?: () => ReadonlySet<string> | undefined

  /** S2: aim at another tier's caps (a tier change mid-ride too); the target follows the running visible ratio */
  setCaps(c: TierCaps): void {
    this.cap = c.cap
    this.capCeiling = c.ceiling
    this.target = (this.cap * TARGET_SHARE) / this.visible
    this.ceiling = this.capCeiling / this.visible
  }

  /** Fold in a frame: `drawn` triangles got through the frustum out of `built` (the target follows) */
  calibrate(drawn: number, built: number): void {
    if (!(drawn > 0) || !(built > 0)) return
    // A half-planned world is mostly in view: its ratio (0.91 at Alpe with six cells out of nine) would starve the cells still to plan.
    // The estimate stays the default until the nine R0 cells have their grants
    if (this.planned() < R0_CELLS) return
    const v = Math.min(VISIBLE_MAX, Math.max(VISIBLE_MIN, drawn / built))
    this.visible += (v - this.visible) * 0.2
    this.target = (this.cap * TARGET_SHARE) / this.visible
    this.ceiling = this.capCeiling / this.visible
  }

  set(key: string, d: CellDemand): void {
    this.cells.set(key, d)
  }

  delete(key: string): void {
    this.cells.delete(key)
  }

  /** S2b: the ledger by category (the R0 cells known now, unseen ones not guessed) */
  categories(): LedgerCategories {
    const out: LedgerCategories = { terrain: 0, lines: 0, fixed: 0, world: Math.round(this.worldFixed()), dressing: 0 }
    for (const c of this.cells.values()) {
      out.terrain += c.terrain ?? 0
      out.lines += c.lines ?? 0
      out.fixed += c.fixed - (c.terrain ?? 0) - (c.lines ?? 0)
      out.dressing += c.granted ?? 0
    }
    return out
  }

  /** Cells that have their grant */
  planned(): number {
    let n = 0
    for (const c of this.cells.values()) if (c.granted !== undefined) n++
    return n
  }

  get size(): number {
    return this.cells.size
  }

  /** Everything that is not dressing, in built triangles: the R0 cells' own (unseen ones at the running mean) and the rest of the world */
  fixedTotal(): number {
    const known = [...this.cells.values()]
    const sum = known.reduce((a, c) => a + c.fixed, 0)
    // Cells not seen yet cost what the known ones do, the prior counting for four (the first cell built is the rider's, often the densest)
    // The first cell built stands in for the guess while it is alone: a sparse alpine world is not planned at the city prior
    const guess = known.length ? known[0].fixed : FIXED_R0_GUESS
    const mean = (sum + guess * PRIOR_CELLS) / (known.length + PRIOR_CELLS)
    const cells = Math.max(R0_CELLS, known.length)
    return sum + mean * (known.length ? UNSEEN_MARGIN : 1) * (cells - known.length) + this.worldFixed()
  }

  /**
   * The dressing pool left for the nine R0 cells, given what they ask for in all. The world aims at `target` (the 10 % reserve
   * kept); when terrain, roads and the rest leave less than KEEP of the ask under it, the reserve is spent, up to `ceiling`
   */
  pool(ask = 0): number {
    const fixed = this.fixedTotal()
    return Math.max(POOL_MIN, this.target - fixed, Math.min(this.ceiling - fixed, KEEP * ask, RESERVE_POOL))
  }

  /** The pool for the nine cells as they stand (unseen ones asking what the known ones do) */
  poolNow(): number {
    let sumWant = 0
    for (const c of this.cells.values()) sumWant += sumMix(c.want)
    const n = this.cells.size
    return this.pool(n ? sumWant + (sumWant / n) * Math.max(0, R0_CELLS - n) : 0)
  }

  /**
   * J13b, re-plan after calibration: the cells were planned on the default frustum ratio; once the live ratio is known, a world
   * whose dressing (what each cell spent, `spent`, else its grant) exceeds the pool by `margin` caps the cells: the part of each
   * cell's spend over NEAR_MIN shrinks by the same factor until the nine fit the pool. The capped cells lose their grants (they no
   * longer commit) and the caller rebuilds them. Each cell once per life
   */
  overspent(spent?: (key: string) => number | undefined, margin = REPLAN_MARGIN, protect?: (key: string) => boolean): string[] {
    const kept = (k: string) => this.planOnce && !!protect?.(k)
    if (this.planned() < R0_CELLS) return []
    const pool = this.poolNow()
    const use = new Map<string, number>()
    let sum = 0
    for (const [k, c] of this.cells) {
      if (c.granted === undefined) continue
      const u = Math.min(c.granted, spent?.(k) ?? c.granted)
      use.set(k, u)
      sum += u
    }
    if (sum <= pool * margin) return []
    let room = 0
    for (const [k, u] of use) if (!this.cells.get(k)!.replanned && !kept(k)) room += Math.max(0, u - NEAR_MIN)
    if (room <= 0) return []
    const f = Math.max(0, 1 - (sum - pool) / room)
    const out: string[] = []
    for (const [k, u] of use) {
      const c = this.cells.get(k)!
      if (c.replanned || kept(k)) continue
      const cap = Math.floor(NEAR_MIN + Math.max(0, u - NEAR_MIN) * f)
      if (cap >= u - 1000) continue
      c.cap = cap
      c.granted = undefined
      c.budget = undefined
      c.replanned = true
      out.push(k)
    }
    this.cuts += out.length
    if (out.length) this.history.push(`replan:${out.join(',')},pool=${Math.round(pool)},spent=${Math.round(sum)},f=${f.toFixed(2)},vis=${this.visible.toFixed(2)}`)
    return out
  }

  /**
   * The allowance of the cell `key`, whose demand is `mine` (registered by this call). The cells are planned one after the other,
   * the rider's first, on a world that is not built yet: what the earlier ones were granted is committed, and this cell and the
   * ones still to come (assumed to want what the known ones do) share what is left, so a late, better informed cell makes up for an
   * early cell that was granted too much or too little
   */
  plan(key: string, mine: CellDemand): CellBudget {
    // A cell planned again keeps its once-per-life mark and its cap
    const prev = this.cells.get(key)
    // S2b: planned once: the cell built again (a heal, a seam) keeps its first plan
    if (this.planOnce && prev?.budget && prev.granted !== undefined) {
      mine.granted = prev.granted
      mine.budget = prev.budget
      mine.replanned = prev.replanned
      mine.cap = prev.cap
      this.cells.set(key, mine)
      this.history.push(`${key}:kept=${Math.round(prev.granted)}`)
      if (this.history.length > 40) this.history.shift()
      return prev.budget
    }
    if (prev?.replanned) {
      mine.replanned = true
      mine.cap = prev.cap
    }
    const cap = mine.cap ?? Infinity
    this.cells.set(key, mine)
    let committed = 0
    let planned = 0
    let sumWant = 0
    let sumWood = 0
    for (const [k, c] of this.cells) {
      sumWant += sumMix(c.want)
      sumWood += c.wood ?? 0
      if (k === key || c.granted === undefined) continue
      committed += c.granted
      planned++
    }
    // The cells still to come are assumed to want what the known ones do, less the forest fill (FR1)
    const meanWant = (sumWant - sumWood) / this.cells.size
    const ask = sumWant + meanWant * Math.max(0, R0_CELLS - this.cells.size)
    const pool = this.pool(ask)
    const want = sumMix(mine.want)
    const unplanned = Math.max(0, R0_CELLS - planned - 1)
    // A cell never starts below its equal share of the floor pool
    const left = Math.max(pool - committed, (POOL_MIN / R0_CELLS) * (unplanned + 1))
    let nearMax = Math.min(NEAR_MAX, cap)
    let fillLeft = left
    if (this.planOnce) {
      // S2b: the near floor is the route cells' reserve, not a grant outside the pool (J13b planned Alpe km 9's cells at 48k each on a
      // 60k pool and cut them to 12k once calibrated). The route cells still to plan come from `routeKeys` (else guessed from the known
      // ones); each is promised NEAR_MIN, the far cells to come their floor share; a far cell water-fills what the promises leave
      const mineRoute = sumMix(nearGrant(mine.want, mine.near, Infinity)) > 0
      const keys = this.routeKeys?.()
      let routeLeft: number
      if (keys) {
        routeLeft = 0
        for (const k of keys) if (k !== key && this.cells.get(k)?.granted === undefined) routeLeft++
        routeLeft = Math.min(unplanned, routeLeft)
      } else {
        let route = 0
        for (const [k, c] of this.cells) if (k !== key && sumMix(nearGrant(c.want, c.near, Infinity)) > 0) route++
        const others = this.cells.size - 1
        const routeFrac = others > 0 ? route / others : mineRoute ? 1 : 0
        routeLeft = Math.round(unplanned * routeFrac)
      }
      const floorCell = POOL_MIN / R0_CELLS
      // The route cells to come are promised NEAR_MIN each (their asks are not known yet): where the pool holds J13b's near floors
      // (Nice, Paris) the grants are J13b's; on a floor pool (Alpe km 9) every route cell gets NEAR_MIN and nothing is cut later
      if (mineRoute) nearMax = Math.min(nearMax, Math.max(NEAR_MIN, left - (unplanned - routeLeft) * floorCell - routeLeft * NEAR_MIN))
      else fillLeft = Math.max(floorCell * (unplanned + 1), left - routeLeft * NEAR_MIN)
    }
    const near = nearGrant(mine.want, mine.near, nearMax, this.planOnce)
    const nearSum = sumMix(near)
    // The near part is a floor under the cell's share of the pool (J13b: on top of it, Alpe km 9 drew 487k on 405k), never past the want
    const total = Math.min(want, cap, Math.max(nearSum, waterFill([want, ...new Array<number>(unplanned).fill(Math.max(meanWant, want - (mine.wood ?? 0)))], fillLeft)[0]))
    const dense = total < want * DENSE_MARGIN - 1
    let mix: Mix = { ...mine.want }
    if (dense) {
      // The near part first, the rest by weight over what is still wanted
      const rest = splitMix({ bld: mine.want.bld - near.bld, trees: mine.want.trees - near.trees, life: mine.want.life - near.life, fields: mine.want.fields - near.fields, extras: mine.want.extras - near.extras, cover: (mine.want.cover ?? 0) - (near.cover ?? 0) }, total - nearSum)
      mix = { bld: near.bld + rest.bld, trees: near.trees + rest.trees, life: near.life + rest.life, fields: near.fields + rest.fields, extras: near.extras + rest.extras, cover: (near.cover ?? 0) + (rest.cover ?? 0) }
    }
    mine.granted = dense ? total : want
    this.history.push(`${key}:fixed=${Math.round(mine.fixed)},want=${Math.round(want)},got=${Math.round(total)},near=${Math.round(nearSum)},nearMax=${Math.round(nearMax)},pool=${Math.round(pool)},vis=${this.visible.toFixed(2)},cells=${this.cells.size}`)
    if (this.history.length > 40) this.history.shift()
    const out: CellBudget = { total: Math.floor(mine.granted), mix, near: dense ? near : nearGrant(mine.want, mine.near, Infinity), dense, pool: Math.round(pool), want: Math.round(want), fixedEst: Math.round(this.fixedTotal()), fixed: Math.round(mine.fixed), targetEst: Math.round(this.target) }
    if (this.planOnce) mine.budget = out
    return out
  }
}
