// World v2 window glow, the shader half: the GLSL block the houses' glass takes (some panes lit, some not) and the glow amount from the sun's
// height. Split out of gouache-air.ts (S5c) to keep that file under 400 lines; the source of the block is byte for byte what it was
// (fixture __fixtures__/s5c-window-glow.json, window-glow.test.ts). `windowGlow(m)`, which patches a material with it, stays in gouache-air.ts.
//
//   windowGlowAmount(el)    0..1: full below 8 degrees (dawn, dusk), gone by 16, off at midday
//   windowGlowGlsl(far, n)  the block; `far` adds P17's shader windows (fwMask, fwAvg, fwGeo, fwSpill from far-windows.ts), `n` the night's mix
const LUMA = 'vec3(0.2126, 0.7152, 0.0722)'
const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The windows' glow 0..1 from the sun's elevation: full below 8 degrees (dawn, dusk), gone by 16 (golden and later), off at midday */
export function windowGlowAmount(elDeg: number): number {
  return 1 - sstep(8, 16, elDeg)
}

/** The mean share of panes lit (step(0.45, hash)) and of the glow colour, for the far average tone that stands for a grid under 1.5 px */
export const GLOW_LIT_SHARE = 0.55

/** S5b: the lit window's facade spill strength (the pane's own glow is 0.9 x 1.3; the wall gets a sixth of it at the pane edge) */
export const SPILL_GAIN = '0.16'

/** The glow block as one GLSL string: `far` adds P17's shader windows (fwMask, fwAvg, fwGeo from far-windows.ts) and drops the 100-130 m cut */
export function windowGlowGlsl(far: boolean, night = false): string {
  // S5 night: ~45 % of the panes lit (the dusk's 55 %), the glow warmer and 30 % brighter; the dusk branch below is today's source
  const lit = night ? 'mix(0.45, 0.55, airNight)' : '0.45'
  const warm = night ? `mix(wgWarm, vec3(1.0, 0.66, 0.28), 0.5 * airNight)` : 'wgWarm'
  const gain = night ? '(1.0 + 0.3 * airNight)' : '1.0'
  const farLit = night ? `mix(${GLOW_LIT_SHARE.toFixed(2)}, 0.45, airNight)` : GLOW_LIT_SHARE.toFixed(2)
  const gainMul = night ? ' * ' + gain : ''
  return `#include <emissivemap_fragment>
if (airGlow > 0.001) {
  float wgL = dot(diffuseColor.rgb, ${LUMA});
  float wgGlass = step(diffuseColor.r * 1.6, diffuseColor.b) * (1.0 - smoothstep(0.05, 0.08, wgL));
  vec3 wgC = floor(vWgW * vec3(0.32, 0.36, 0.32) + 0.5);
  float wgH = fract(sin(dot(wgC, vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  float wgNear = ${far ? '1.0' : '1.0 - smoothstep(100.0, 130.0, length(vViewPosition))'};
  vec3 wgWarm = mix(vec3(1.0, 0.36, 0.07), vec3(1.0, 0.48, 0.14), fract(wgH * 7.3));
${far ? `  wgGlass = max(wgGlass, max(fwGeo, fwMask));
  totalEmissiveRadiance += vec3(1.0, 0.42, 0.1) * (fwAvg * ${farLit} * airGlow * 0.9${gainMul});
${far && night ? `  totalEmissiveRadiance += ${warm} * (fwSpill * step(${lit}, wgH) * airGlow * airNight * ${SPILL_GAIN});
` : ''}` : ''}  totalEmissiveRadiance += ${warm} * (wgGlass * step(${lit}, wgH) * wgNear * airGlow * 0.9${gainMul});
}`
}
