// Visual art-direction themes for the 3D world (World v1, World v2 and standalone showcases):
//   - 'facets'    : Painted Facets (Terrae's signature geometric gouache facets — default)
//   - 'ghibli'    : Sunlit Painterly (warm Ghibli / BotW cel-shading, painterly terrain & turquoise foam)
//   - 'diorama'   : Tabletop Diorama (Lonely Mountains / Townscaper clay & wood maquette, crease AO & tilt-shift)
//   - 'real'      : Realistic (smooth natural relief, procedural micro-surface detail & neutral filmic daylight)
//   - 'aquarelle' : Aquarelle & Ink (Ligne Claire fountain-pen contours, watercolor washes & cotton paper tooth)
//   - 'serigraph' : Riviera Poster (mid-century silkscreen travel poster planes, gold rim & litho grain)
//   - 'ukiyoe'    : Ukiyo-e Woodblock (carved sumi-ink key-block lines, Prussian bokashi sky/water & washi paper)
//   - 'pleinair'  : Impressionist Oil (directional impasto brush dabs, broken-colour vibration & linen canvas)

export type WorldTheme = 'facets' | 'ghibli' | 'diorama' | 'real' | 'aquarelle' | 'serigraph' | 'ukiyoe' | 'pleinair'

export const WORLD_THEMES: readonly WorldTheme[] = [
  'facets',
  'ghibli',
  'diorama',
  'real',
  'aquarelle',
  'serigraph',
  'ukiyoe',
  'pleinair',
]

export const DEFAULT_WORLD_THEME: WorldTheme = 'facets'

export const THEME_KEY = 'rideplanner:world3d-theme'

export function isWorldTheme(value: string | null | undefined): value is WorldTheme {
  return !!value && (WORLD_THEMES as readonly string[]).includes(value)
}

export function parseThemeParam(value: string | null | undefined): WorldTheme | null {
  return isWorldTheme(value) ? value : null
}

export function readThemePick(storage: Pick<Storage, 'getItem'> | null): WorldTheme {
  try {
    const v = storage?.getItem(THEME_KEY) ?? null
    return isWorldTheme(v) ? v : DEFAULT_WORLD_THEME
  } catch {
    return DEFAULT_WORLD_THEME
  }
}

export function writeThemePick(storage: Pick<Storage, 'setItem'> | null, theme: WorldTheme): void {
  try {
    storage?.setItem(THEME_KEY, theme)
  } catch {
    // Blocked storage: the pick holds for this visit only
  }
}

export const themeKey = (theme: WorldTheme): string => `world3d.theme_${theme}`
