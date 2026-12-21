// World v2 S7b: the terrain fragment reads a cell's parcel raster (ground-parcels.ts fill) and lays the parcel's tone over the
// vertex colour per pixel, before the ground detail and the light, so patches, speckle, facets and the night all work on the
// parcel colour. A data lookup like R1's road raster: one RGBA8 sRGB texture per farm cell, linear filtered, no mipmaps.
//
// ALU of the added fragment code (hand count, scalar ops): uv = (w.xz - origin) * inv is 2 sub + 2 mul; mix(c, tone, a) is 3 sub +
// 3 mad: 10 scalar ALU (3 vec4 slots) and 1 texture fetch. The vertex stage is untouched (vPaintW is the chain's own varying).
import * as THREE from 'three'
import type { ParcelGrid } from '../v2/field-patchwork'
import { withWorldPos } from './terrain-look'

export interface ParcelRaster {
  texture: THREE.DataTexture
  bytes: Uint8Array
  nx: number
  nz: number
  /** The shader's code reads these (set when the material compiles) */
  origin: THREE.Vector2
  inv: THREE.Vector2
}

/** An empty raster for a grid: the fill writes the bytes, `texture.needsUpdate` uploads them */
export function createParcelRaster(grid: Pick<ParcelGrid, 'nx' | 'nz' | 'minX' | 'minZ' | 'step'>): ParcelRaster {
  const bytes = new Uint8Array(grid.nx * grid.nz * 4)
  const texture = new THREE.DataTexture(bytes, grid.nx, grid.nz, THREE.RGBAFormat, THREE.UnsignedByteType)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.unpackAlignment = 1
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping
  texture.generateMipmaps = false
  texture.needsUpdate = true
  return {
    texture,
    bytes,
    nx: grid.nx,
    nz: grid.nz,
    origin: new THREE.Vector2(grid.minX, grid.minZ),
    inv: new THREE.Vector2(1 / (grid.nx * grid.step), 1 / (grid.nz * grid.step)),
  }
}

/** GLSL: the parcel tone over diffuseColor (needs vPaintW and the uniforms below) */
export const PARCEL_GLSL = 'uniform sampler2D parcelTex;\nuniform vec2 parcelOrigin;\nuniform vec2 parcelInv;\n'
export const PARCEL_FRAGMENT = '{ vec4 pcl = texture2D(parcelTex, (vPaintW.xz - parcelOrigin) * parcelInv); diffuseColor.rgb = mix(diffuseColor.rgb, pcl.rgb, pcl.a); }\n'

/** Add the parcel raster to a terrain material (its own instance: the uniforms are this cell's) */
export function withParcels<M extends THREE.Material>(m: M, r: ParcelRaster): M {
  if (!m.customProgramCacheKey().includes('|wpos')) withWorldPos(m)
  const prev = m.onBeforeCompile
  const prevKey = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, rd) => {
    prev.call(m, sh, rd)
    sh.uniforms.parcelTex = { value: r.texture }
    sh.uniforms.parcelOrigin = { value: r.origin }
    sh.uniforms.parcelInv = { value: r.inv }
    sh.fragmentShader = PARCEL_GLSL + sh.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n' + PARCEL_FRAGMENT)
  }
  m.customProgramCacheKey = () => prevKey + '|parcel'
  return m
}
