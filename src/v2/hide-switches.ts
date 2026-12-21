// World v2 debug switches (BB1 part 3): the founder hides one family of the scene at a time on the phone to find which one draws
// the black box. Kept in localStorage `fp-w3d-hide` (comma list), or the URL param `?w3dhide=a,b` for the render tool.
// E8e: this half is the engine's (the chips, the parse, the tags); the page's storage and the URL live in hide-storage.ts
// (the ride app's side), which hands the engine a HideSource (ride-debug.ts rideHideSource).

export const HIDE_CHIPS = ['clouds', 'sky', 'skyline', 'far', 'cards', 'water', 'snow', 'cover', 'verge', 'traffic', 'intro', 'post'] as const
export type HideChip = (typeof HIDE_CHIPS)[number]

export const HIDE_STORAGE_KEY = 'fp-w3d-hide'
/** Fired on window when the list is saved, so a world that is up reads it live */
export const HIDE_EVENT = 'fp-w3d-hide-change'

const KNOWN = new Set<string>(HIDE_CHIPS)

/** A comma list into the known chips only, in registry order, no duplicates */
export function parseHide(raw: string | null | undefined): HideChip[] {
  if (!raw) return []
  const asked = new Set(raw.split(',').map((s) => s.trim().toLowerCase()))
  return HIDE_CHIPS.filter((c) => asked.has(c) && KNOWN.has(c))
}

export function formatHide(list: readonly string[]): string {
  return parseHide(list.join(',')).join(',')
}

export function toggleHide(list: readonly HideChip[], chip: HideChip): HideChip[] {
  return parseHide((list.includes(chip) ? list.filter((c) => c !== chip) : [...list, chip]).join(','))
}

/** Which chip owns an object, from what the builders left on it */
export function hideTagOf(o: { name: string; userData: Record<string, unknown> }): HideChip | null {
  const tag = o.userData.hide
  if (typeof tag === 'string' && KNOWN.has(tag)) return tag as HideChip
  const kind = o.userData.kind
  if (kind === 'treeCards') return 'cards'
  if (kind === 'flowers' || kind === 'plants') return 'cover'
  if (kind === 'traffic') return 'traffic'
  if (o.userData.water === true) return 'water'
  switch (o.name) {
    case 'far rings':
    case 'distant cities':
      return 'far'
    case 'skyline':
      return 'skyline'
    case 'intro veil':
    case 'intro ribbon':
      return 'intro'
    default:
      return null
  }
}
