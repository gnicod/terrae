import type * as THREE from 'three'
import { tintWhiteOnly, windy } from './gouache'

/** One shared treatment for the Valensole rows and mapped field bays.
 * Soil stays dark between the sunlit heads. Keep each vertex's original
 * position for the colour gradient so the pigment moves with the flower. */
export function lavenderPaint<M extends THREE.MeshLambertMaterial>(mat: M) {
  const m = windy(tintWhiteOnly(mat), .07, 'plant')
  m.userData.isFoliage = true
  const prev = m.onBeforeCompile
  const cache = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.vertexShader = sh.vertexShader.replace('#include <project_vertex>', `
      #if defined(USE_COLOR) && defined(USE_INSTANCING_COLOR)
        float petal = smoothstep(.18,.92,position.y);
        vColor.rgb *= mix(vec3(.37,.45,.48),vec3(1.50,1.29,1.55),petal);
      #endif
      #include <project_vertex>`)
  }
  m.customProgramCacheKey = () => cache + '|lavender'
  return m
}
