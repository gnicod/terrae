// World v2 PF2: Paper Facets ground shading. The geometry side of the Painted Facets look (the biome is the paint, this is the style).
//
// Everything here is a pure function of the facet's orientation, so it is stable across frames, cells and camera moves (the old
// facetted() hashed the VIEW-space normal and swam when the camera turned):
//   - the facet lattice: the face normal's slope (nx/ny, nz/ny) is rounded to FACET_STEP, so neighbouring triangles of a denser mesh
//     that lean the same way within a step take one normal and read as one plane (a "parent facet"); within FACET_NEAR_M of the eye,
//     blending back to the raw face normal by FACET_FAR_M (the far rings keep today's facets);
//   - the per-facet tone: +-3 % value from a hash of the lattice cell;
//   - rock: a facet steeper than 35 degrees (read off the lattice normal, not a per-vertex slope) takes the palette's rock colour,
//     a little cooler on the side facing away from the sun.
// No texture, no vertex attribute, no new geometry: about 45 ALU per fragment, one shared vec3 uniform (the palette's rock colour).
import * as THREE from 'three'

/** Lattice step in slope units (rise over run): about 4.6 degrees near flat, finer in angle on steep ground */
export const FACET_STEP = 0.08
/** Quantised normals inside this view distance (m), raw face normals beyond FACET_FAR_M, smooth blend between */
export const FACET_NEAR_M = 160
export const FACET_FAR_M = 320
/** Per-facet value range, +-3 % */
export const FACET_TONE = 0.03
/** Rock above this slope (degrees) */
export const ROCK_DEG = 35
export const ROCK_NY = Math.cos((ROCK_DEG * Math.PI) / 180)
/** The rock facets keep the vertex colour this far (luma above this = snow or ice, not rock) */
export const ROCK_SNOW_LUMA: readonly [number, number] = [0.7, 0.85]
/** Rock facets fade out between these view distances (m): the far ground paints its own steep slopes */
export const ROCK_FADE_M: readonly [number, number] = [400, 900]
/** Share of the rock colour a rock facet takes (the rest stays the vertex colour, so a scree band still reads through) */
export const ROCK_MIX = 0.85
/** The shadow side of a rock facet: the multiplier (luma about 1) and how far round from the sun it is fully applied */
export const ROCK_COOL: readonly [number, number, number] = [0.9, 0.97, 1.12]
/** The mown strip's crease: the darker step where the strip meets the verge, as a value multiplier */
export const CREASE_VALUE = 0.9
/** Rock before the palette has spoken (the temperate fallback): the alpine valley row's grey-violet */
export const ROCK_FALLBACK = '#A8A0AA'

/** The shared uniforms every paper-facet terrain material reads (pfRock from the biome row; pfFacet 0..1 from the active theme) */
export const PAPER_FACETS = { pfRock: { value: new THREE.Color(ROCK_FALLBACK) }, pfFacet: { value: 1 } }

/** A normal's lattice cell: the slope (nx/ny, nz/ny) rounded to FACET_STEP. Mirrors the shader */
export function facetCell(nx: number, ny: number, nz: number): [number, number] {
  const y = Math.max(Math.abs(ny), 0.05)
  const sgn = ny < 0 ? -1 : 1
  return [Math.floor((sgn * nx) / y / FACET_STEP + 0.5), Math.floor((sgn * nz) / y / FACET_STEP + 0.5)]
}

/** The unit normal of a lattice cell */
export function facetNormal(c: readonly [number, number]): [number, number, number] {
  const sx = c[0] * FACET_STEP
  const sz = c[1] * FACET_STEP
  const l = Math.hypot(sx, 1, sz)
  return [sx / l, 1 / l, sz / l]
}

/** The facet normal: the lattice normal of a face normal. Every child of one parent facet maps to the same value */
export const quantiseNormal = (nx: number, ny: number, nz: number): [number, number, number] => facetNormal(facetCell(nx, ny, nz))

const fract = (v: number) => v - Math.floor(v)
/** The hash the shader uses (GPU sin differs in the last bits; the range and the stability are what the tests hold) */
export const facetHash = (c: readonly [number, number]): number => fract(Math.sin(c[0] * 12.9898 + c[1] * 78.233) * 43758.5453)

/** The per-facet value multiplier, 1 +- FACET_TONE */
export const facetTone = (c: readonly [number, number]): number => 1 + FACET_TONE * (2 * facetHash(c) - 1)

/** True when a facet with this normal is rock (steeper than ROCK_DEG), read off the lattice normal */
export const isRockFacet = (nx: number, ny: number, nz: number): boolean => quantiseNormal(nx, ny, nz)[1] < ROCK_NY

const f = (n: number) => n.toFixed(4)

/**
 * The fragment block, injected after normal_fragment_begin (needs vPaintW, vViewPosition, `normal`, diffuseColor). It re-lights the
 * face with the lattice normal, tones the colour per facet and lays the rock on the steep ones
 */
export function paperFacetsGLSL(rock: boolean): string {
  const [rl0, rl1] = ROCK_SNOW_LUMA
  const [rf0, rf1] = ROCK_FADE_M
  const rockBlock = rock ? `
  float pfLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  // Keep the planes of light crisp, but grade the change of material
  // across triangle boundaries. Snow and distant terrain keep their masks.
  float pfSlope = mix(pfW.y, pfQ.y, pfNear);
  #ifdef RP_LITE_BEDS
    pfSlope = mix(pfSlope, vSlBed.x, .78);
    float pfStone = 1.0 - smoothstep(${f(ROCK_NY - 0.095)}, ${f(ROCK_NY + 0.065)}, pfSlope);
  #else
    float pfStone = 1.0 - smoothstep(${f(ROCK_NY - 0.02)}, ${f(ROCK_NY + 0.02)}, pfSlope);
  #endif
  #ifdef RP_FACET
    pfStone *= 1.0 - RP_FACET;
  #endif
  float pfRk = pfStone * (1.0 - smoothstep(${f(rl0)}, ${f(rl1)}, pfLum)) * (1.0 - smoothstep(${f(rf0)}, ${f(rf1)}, pfD));
  float pfSun = 1.0;
  #if NUM_DIR_LIGHTS > 0
  pfSun = smoothstep(-0.1, 0.35, dot(normal, directionalLights[0].direction));
  #endif
  vec3 pfRockC = pfRock * mix(vec3(${ROCK_COOL.map(f).join(', ')}), vec3(1.0), pfSun);
  diffuseColor.rgb = mix(diffuseColor.rgb, pfRockC, ${f(ROCK_MIX)} * pfRk);` : ''
  return `{
  vec3 pfW = cross(dFdx(vPaintW), dFdy(vPaintW));
  pfW = pfW / max(length(pfW), 1e-9);
  if (pfW.y < 0.0) pfW = -pfW;
  float pfD = length(vViewPosition);
  float pfNear = 1.0 - smoothstep(${f(FACET_NEAR_M)}, ${f(FACET_FAR_M)}, pfD);
  vec2 pfS = pfW.xz / max(pfW.y, 0.05);
  vec2 pfC = floor(pfS / ${f(FACET_STEP)} + 0.5);
  vec3 pfQ = normalize(vec3(pfC.x * ${f(FACET_STEP)}, 1.0, pfC.y * ${f(FACET_STEP)}));
  normal = normalize(mix(normal, normalize((viewMatrix * vec4(pfQ, 0.0)).xyz), pfNear * pfFacet));
  diffuseColor.rgb *= 1.0 + pfFacet * ${f(FACET_TONE)} * (2.0 * fract(sin(pfC.x * 12.9898 + pfC.y * 78.233) * 43758.5453) - 1.0);${rockBlock}
}`
}
