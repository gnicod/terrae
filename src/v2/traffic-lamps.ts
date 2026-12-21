// World v2 traffic (J13d phase 4 item 3), pure: when the cars' lamps are on.

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/**
 * Lamp glow 0..1 for the sun's elevation in degrees: off from the morning light and midday (32 and 42 degrees),
 * half on at golden hour (17), full at dawn and dusk (6 and 4) and at night
 */
export function headlightLevel(elevationDeg: number): number {
  return 1 - smooth(12, 22, elevationDeg)
}
