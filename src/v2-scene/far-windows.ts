// World v2 P17: windows at every distance. The plain roofed box (the far twin and every house the budget left without geometry windows)
// carries a procedural window grid in the fragment stage, laid out from the facade frame the generator wrote per vertex (`aWin`, 4
// Int16 per vertex: u metres along the face, v metres over the ground floor, bay pitch, floor height and door bay; lib/world3d/buildings.ts),
// with the SAME bay and floor counts the geometry windows use (ncL, ncG, FL), so a box and its windowed twin show the same windows.
//
//   - the window is 1.0 x 1.25 m at 0.85 m over the floor, centred on its bay: exactly the twin's glass quad
//   - its colour is farGlass(wall), a flat dark pane; the twin's glass fades from that same colour to its style's glass over the P16 band
//     (buildingLod, `TwinFade.start`), so the swap from box to twin changes nothing the rider can see and nothing pops
//   - the grid is anti-aliased from the screen derivatives of (u, v) and fades to the facade's AVERAGE tone (plain, a little darker)
//     as the window drops under FADE_PX pixels: no moire, no shimmer while riding, on any screen size
//   - PF3 glow: lit panes take the warm emissive at a low sun (same hash cells, same colours as windowGlow); the far average tone carries the
//     mean glow, so a dusk ride shows a lit village at every distance. Off at midday (airGlow 0)
//
// ?w3dfarwin=off (w3ddev, or a dev build) returns today's blank boxes, read where the house material is built.
import * as THREE from 'three'
import { facadeDecl, FACADE_FRAG_GLSL, FACADE_VERT_GLSL } from './facade'
import { nightOff } from './night-flag'
import { WALL_LIGHT } from './wall-detail'
import { engineDebug } from '../engine/debug'

/** ?w3dfarwin=off with the dev hooks on: the plain box stays blank beyond the twins' band */
export function farWinOff(): boolean {
  return engineDebug().farWinOff
}

/** The window the geometry draws (lib/world3d/buildings.ts win()): half width, height, sill over the floor */
export const WIN_HALF_W = 0.5
export const WIN_H = 1.25
export const WIN_SILL = 0.85
/** A window under FADE_PX[0] pixels across (its smaller side) is gone into the average tone; over FADE_PX[1] it is fully drawn */
export const FADE_PX: readonly [number, number] = [1.5, 3]
/** The int16 scale of u, v and the pitch in the attribute (1/32 m) */
export const WIN_SCALE = 32

const sstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** The flat dark pane over a wall colour (linear): the same formula runs in the shader and on the twin's glass fade */
export function farGlass(wall: readonly number[]): [number, number, number] {
  return [wall[0] * 0.2 + 0.01, wall[1] * 0.2 + 0.016, wall[2] * 0.2 + 0.028]
}

/** Decode the fourth component of the frame: floor height and the ground-floor door's bay (-1: none) */
export function winDecode(code: number): { fl: number; door: number } {
  const c = Math.floor(code + 0.5)
  const door = Math.floor(c / 256) - 1
  return { fl: (c - 256 * (door + 1)) / 16, door }
}

/** Is the point (u, v) of a facade inside a window? Mirror of the shader's sharp test (no anti-aliasing) */
export function inWindow(u: number, v: number, pitch: number, code: number): boolean {
  if (pitch <= 0 || v < 0) return false
  const { fl, door } = winDecode(code)
  const k = Math.floor(u / pitch)
  const f = Math.floor(v / fl)
  if (f === 0 && k === door) return false
  const cu = u - (k + 0.5) * pitch
  const cv = v - f * fl - WIN_SILL - WIN_H / 2
  return Math.abs(cu) < WIN_HALF_W && Math.abs(cv) < WIN_H / 2
}

/** Windows on a facade quad spanning u in [u0, u1] and v in [v0, v1] over the ground floor (bays x floors, less the ground-floor door's) */
export function windowCount(u0: number, u1: number, v0: number, v1: number, pitch: number, code: number): number {
  const { fl, door } = winDecode(code)
  const bays = Math.round((u1 - u0) / pitch)
  const from = Math.max(v0, 0)
  const floors = Math.round((v1 - from) / fl)
  const hasDoor = door >= 0 && door < bays && floors > 0 && Math.round(from / fl) === 0
  return Math.max(0, bays * floors - (hasDoor ? 1 : 0))
}

/** The share of a facade bay that is glass (the average tone the grid fades to) */
export function windowShare(pitch: number, fl: number): number {
  return (2 * WIN_HALF_W * WIN_H) / (pitch * fl)
}

/** 0 = the grid is gone (plain average tone), 1 = fully drawn, from the window's smaller side in pixels */
export function gridKeep(windowPx: number): number {
  return sstep(FADE_PX[0], FADE_PX[1], windowPx)
}

/** Pixels per metre at distance d for a screen `heightPx` tall and a vertical field of view `fovDeg` (head-on) */
export function pixelsPerMetre(d: number, heightPx: number, fovDeg: number): number {
  return heightPx / 2 / Math.tan((fovDeg * Math.PI) / 360) / d
}

/** The distance at which a head-on window's smaller side is `px` pixels (FADE_PX[0]: the grid is gone; FADE_PX[1]: fully drawn) */
export function fadeDistanceM(px: number, heightPx = 1080, fovDeg = 60): number {
  return (pixelsPerMetre(1, heightPx, fovDeg) * Math.min(2 * WIN_HALF_W, WIN_H)) / px
}

/** The glass colour of a twin's pane `k` (0..1) of the way through the P16 band: from the box's shader pane to the style's glass */
export function paneColour(wall: readonly number[], glass: readonly number[], k: number): [number, number, number] {
  const s = farGlass(wall)
  return [s[0] + (glass[0] - s[0]) * k, s[1] + (glass[1] - s[1]) * k, s[2] + (glass[2] - s[2]) * k]
}

/** The grid, injected after color_fragment (diffuseColor holds the wall). Declares fwMask (a sharp lit-able pane), fwAvg (the far average share), fwGeo */
export const FAR_WINDOWS_GLSL = `
float fwMask = 0.0;
float fwAvg = 0.0;
float fwGeo = step(abs(vWin.z + 1.0), 0.1);
vec2 fwW = max(fwidth(vWin.xy), vec2(1e-4));
if (vWin.z > 0.0 && vWin.y >= 0.0) {
  float fwCode = floor(vWin.w + 0.5);
  float fwDoor = floor(fwCode / 256.0) - 1.0;
  float fwFl = (fwCode - 256.0 * (fwDoor + 1.0)) / 16.0;
  float fwK = floor(vWin.x / vWin.z);
  float fwF = floor(vWin.y / fwFl);
  vec2 fwC = vec2(vWin.x - (fwK + 0.5) * vWin.z, vWin.y - fwF * fwFl - ${(WIN_SILL + WIN_H / 2).toFixed(3)});
  vec2 fwE = (vec2(${WIN_HALF_W.toFixed(2)}, ${(WIN_H / 2).toFixed(3)}) - abs(fwC)) / fwW;
  float fwIn = clamp(min(fwE.x, fwE.y) + 0.5, 0.0, 1.0);
  float fwPx = min(${(2 * WIN_HALF_W).toFixed(2)} / fwW.x, ${WIN_H.toFixed(2)} / fwW.y);
  float fwKeep = smoothstep(${FADE_PX[0].toFixed(1)}, ${FADE_PX[1].toFixed(1)}, fwPx);
  float fwHas = (fwF < 0.5 && abs(fwK - fwDoor) < 0.5) ? 0.0 : 1.0;
  float fwShare = ${(2 * WIN_HALF_W * WIN_H).toFixed(3)} / (vWin.z * fwFl);
  fwMask = fwIn * fwKeep * fwHas;
  fwAvg = fwShare * (1.0 - fwKeep) * fwHas;
  float fwCov = fwMask + fwAvg;
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.2 + vec3(0.010, 0.016, 0.028), fwCov);
}
`

/**
 * The plain box's window grid on a house material (call it on the material windowGlow(m, true) made). S4 `facade`: the grid reads the packed
 * facade fields too and paints the region's shop band, balconies, shutters and eave line (facade.ts); false: today's grid, source for source
 */
/**
 * S5b night: the lit pane's facade spill. Declares fwSpill (0 outside the 0.5 m rim round the pane, 1 at its edge) so the glow block can
 * bleed warm light onto the wall; one extra smoothstep per window fragment, no draw, no texture. Applied to either grid source (the anchor
 * is the fwAvg line, whose last factor is that source's grid mask)
 */
export function withSpill(glsl: string): string {
  return glsl
    .replace('float fwAvg = 0.0;', 'float fwAvg = 0.0;\nfloat fwSpill = 0.0;')
    .replace(/(fwAvg = fwShare \* \(1\.0 - fwKeep\) \* (\w+);)/, (_m, a: string, g: string) =>
      `${a}\n  fwSpill = ${g} * fwKeep * (1.0 - fwIn) * (1.0 - smoothstep(0.0, 0.5, length(max(abs(fwC) - vec2(0.5, 0.625), 0.0))));`)
}

export function farWindows<M extends THREE.MeshLambertMaterial>(m: M, facade = false): M {
  if (farWinOff()) return m
  const night = !nightOff()
  const sp = (g: string): string => (night ? withSpill(g) : g)
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  if (facade) {
    m.defines = { ...m.defines, RP_V2FACADE: '' }
    m.onBeforeCompile = (sh, r) => {
      prev.call(m, sh, r)
      sh.vertexShader = 'attribute vec4 aWin;\nvarying vec4 vWin;\nflat varying vec4 vFac;\nflat varying vec4 vFax;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${FACADE_VERT_GLSL}`)
      sh.fragmentShader = `varying vec4 vWin;\nflat varying vec4 vFac;\nflat varying vec4 vFax;\n${facadeDecl()}\n` + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${sp(FACADE_FRAG_GLSL)}`)
      sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `if (vWin.w < -.5) ${WALL_LIGHT}
#include <opaque_fragment>`)
    }
    m.customProgramCacheKey = () => prevKey + '|farwin|facade|stone2' + (night ? '|n' : '')
    return m
  }
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = 'attribute vec4 aWin;\nvarying vec4 vWin;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\nvWin = vec4(aWin.xyz * ${(1 / WIN_SCALE).toFixed(6)}, aWin.w);`)
    sh.fragmentShader = 'varying vec4 vWin;\n' + sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>\n${sp(FAR_WINDOWS_GLSL)}`)
  }
  m.customProgramCacheKey = () => prevKey + '|farwin' + (night ? '|n' : '')
  return m
}
