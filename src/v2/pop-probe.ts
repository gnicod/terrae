// World v2 pop probe (job S2b), pure. "Trees are changing when approaching" (founder, 2026-10-18): what an R0 cell stood with when it
// was first built must be what it stands with after every re-plan, within POP_R_M of the rider. The world keeps each R0 cell's first
// build (its tree sites and building count) for its R0 life; the probe compares that with the live build.

/** The founder's rule: count, species and position stable within this distance of the rider */
export const POP_R_M = 300

export interface PopSite {
  x: number
  z: number
  sp: string
  full: boolean
}

export interface PopCount {
  /** Tree sites within the radius (full trees and cards) */
  trees: number
  /** Full (instanced) trees among them */
  full: number
  /** Order-free signature of positions (decimetres) and species: equal sets give equal values */
  sig: number
}

function h32(s: string, seed: number): number {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0
  return h
}

/** The sites within `r` of (x, z) */
export function popCount(sites: readonly PopSite[] | undefined, x: number, z: number, r = POP_R_M): PopCount {
  const out: PopCount = { trees: 0, full: 0, sig: 0 }
  if (!sites) return out
  const r2 = r * r
  for (const t of sites) {
    const dx = t.x - x
    const dz = t.z - z
    if (dx * dx + dz * dz > r2) continue
    out.trees++
    if (t.full) out.full++
    // Sum of per-site hashes: the set, not the order
    out.sig = (out.sig + h32(`${Math.round(t.x * 10)},${Math.round(t.z * 10)},${t.sp},${t.full ? 1 : 0}`, 2166136261)) >>> 0
  }
  return out
}

export interface PopRow {
  key: string
  planned: PopCount & { bld: number }
  final: PopCount & { bld: number }
  /** The live count within the radius fell below the first build's */
  fell: boolean
  /** Same count but other sites or species (a re-roll) */
  changed: boolean
  /** Builds of the cell in this R0 life (1 = never re-planned) */
  builds: number
}

/** One cell's row: its first build against the live one, both seen from (x, z) */
export function popRow(key: string, first: { sites?: readonly PopSite[]; bld: number }, now: { sites?: readonly PopSite[]; bld: number }, x: number, z: number, builds: number, r = POP_R_M): PopRow {
  const a = popCount(first.sites, x, z, r)
  const b = popCount(now.sites, x, z, r)
  return {
    key,
    planned: { ...a, bld: first.bld },
    final: { ...b, bld: now.bld },
    fell: b.trees < a.trees || now.bld < first.bld,
    changed: a.sig !== b.sig || a.trees !== b.trees || first.bld !== now.bld,
    builds,
  }
}
