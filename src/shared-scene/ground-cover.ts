// Crisp land-cover edges: the ground ESA WorldCover fills (where OSM has nothing) as a small
// per-chunk colour texture at 20 m, nearest-filtered with a dither of about a third of a texel,
// instead of vertex colours blended across the big terrain triangles (soft patches). One texture
// lookup in the terrain shader, before the road paint (roads still paint over it); alpha 0
// where OSM decides, so the vertex colour shows there. The colours are the terrain colour of the
// filled class at each texel (season and biome look, slope, altitude), redone on a season change.

import * as THREE from 'three'
import { pause, runSync, type Steps } from '../shared/steps'

/** Texel size, metres (the WorldCover grid comes at 40 m) */
export const COVER_RES_M = 20
const MAX_TX = 512

export interface GroundCover {
  tex: THREE.DataTexture
  /** x0, z0 (metres) and 1 / width, 1 / depth of the textured box */
  box: THREE.Vector4
  /** Recolour (a season change) */
  repaint(): void
  dispose(): void
}

/**
 * The cover texture over a box, or null when nothing in it is filled. `code(x, z)`: the
 * filled ground code at a point (0 = OSM decides there); `colour(out, x, z, code)`: its terrain
 * colour (linear)
 */
export function buildGroundCover(...args: Parameters<typeof groundCoverSteps>): GroundCover | null {
  return runSync(groundCoverSteps(...args))
}

export function* groundCoverSteps(
  bounds: { minX: number; minZ: number; maxX: number; maxZ: number },
  code: (x: number, z: number) => number,
  colour: (out: THREE.Color, x: number, z: number, code: number) => void,
): Steps<GroundCover | null> {
  const w = Math.max(1, Math.min(MAX_TX, Math.ceil((bounds.maxX - bounds.minX) / COVER_RES_M)))
  const h = Math.max(1, Math.min(MAX_TX, Math.ceil((bounds.maxZ - bounds.minZ) / COVER_RES_M)))
  const sx = (bounds.maxX - bounds.minX) / w
  const sz = (bounds.maxZ - bounds.minZ) / h
  const codes = new Uint8Array(w * h)
  let any = false
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (pause(j * w + i, 512)) yield
      const c = code(bounds.minX + (i + 0.5) * sx, bounds.minZ + (j + 0.5) * sz)
      codes[j * w + i] = c
      if (c) any = true
    }
  }
  if (!any) return null
  const data = new Uint8Array(w * h * 4)
  const tmp = new THREE.Color()
  function* paint(): Steps<void> {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const k = j * w + i
        if (pause(k, 256)) yield
        const c = codes[k]
        if (!c) {
          data[k * 4 + 3] = 0
          continue
        }
        colour(tmp, bounds.minX + (i + 0.5) * sx, bounds.minZ + (j + 0.5) * sz, c)
        // Stored as sRGB bytes (the texture decodes them back to linear: no banding in the shadows)
        tmp.convertLinearToSRGB()
        data[k * 4] = Math.round(Math.min(1, tmp.r) * 255)
        data[k * 4 + 1] = Math.round(Math.min(1, tmp.g) * 255)
        data[k * 4 + 2] = Math.round(Math.min(1, tmp.b) * 255)
        data[k * 4 + 3] = 255
      }
    }
  }
  yield* paint()
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.NearestFilter
  tex.minFilter = THREE.NearestFilter
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return {
    tex,
    box: new THREE.Vector4(bounds.minX, bounds.minZ, 1 / (bounds.maxX - bounds.minX), 1 / (bounds.maxZ - bounds.minZ)),
    repaint: () => {
      runSync(paint())
      tex.needsUpdate = true
    },
    dispose: () => tex.dispose(),
  }
}

/** Put the cover under a painted terrain material (apply over paintedGround: it reads vPaintW) */
export function withGroundCover<M extends THREE.Material>(m: M, gc: GroundCover): M {
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.gcTex = { value: gc.tex }
    sh.uniforms.gcBox = { value: gc.box }
    sh.uniforms.gcTexel = { value: new THREE.Vector2(1 / gc.tex.image.width, 1 / gc.tex.image.height) }
    sh.fragmentShader = 'uniform sampler2D gcTex;\nuniform vec4 gcBox;\nuniform vec2 gcTexel;\n' + sh.fragmentShader.replace(
      '#include <color_fragment>',
      `#include <color_fragment>
{
  vec2 gcUv = (vPaintW.xz - gcBox.xy) * gcBox.zw;
  // A dither of a third of a texel at 2 m: the class edges fray instead of stair-stepping
  vec2 gcN = fract(sin(vec2(dot(floor(vPaintW.xz * 0.5), vec2(12.9898, 78.233)), dot(floor(vPaintW.xz * 0.5), vec2(39.346, 11.135)))) * 43758.5453) - 0.5;
  gcUv += gcN * gcTexel * 0.66;
  if (gcUv.x >= 0.0 && gcUv.y >= 0.0 && gcUv.x <= 1.0 && gcUv.y <= 1.0) {
    vec4 gc = texture2D(gcTex, gcUv);
    diffuseColor.rgb = mix(diffuseColor.rgb, gc.rgb, gc.a);
  }
}`,
    )
  }
  m.customProgramCacheKey = () => prevKey + '|cover'
  return m
}
