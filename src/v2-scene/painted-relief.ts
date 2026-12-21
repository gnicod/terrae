import type * as THREE from 'three'
import { hillsideMarks } from '../shared-scene/hillside-marks'

// One mipmapped atlas across the whole stream, including both far sets.
// Keep ownership with the materials so a cell swap cannot evict a live map.
let atlas: THREE.DataTexture | undefined
let users = 0

export function paintedRelief<M extends THREE.MeshLambertMaterial>(land: M): M {
  land.flatShading = false
  const marks = atlas ??= hillsideMarks()
  users++
  const release = () => {
    land.removeEventListener('dispose', release)
    if (--users === 0) {
      marks.dispose()
      atlas = undefined
    }
  }
  land.addEventListener('dispose', release)
  const prior = land.onBeforeCompile
  const key = land.customProgramCacheKey()
  land.customProgramCacheKey = () => key + '|painted-relief'
  land.onBeforeCompile = (sh, renderer) => {
    prior.call(land, sh, renderer)
    sh.uniforms.reliefMarks = { value: marks }
    const decl = 'varying vec4 vRelief;\n'
    sh.vertexShader = decl + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vRelief = vec4(position, 1. - abs(normal.y));`)
    // Run before road paint. Use original map metres so skirts, distant
    // curvature and transitions between levels cannot move the pattern.
    sh.fragmentShader = decl + 'uniform sampler2D reliefMarks;\n' + sh.fragmentShader.replace(
      '#include <color_fragment>', `#include <color_fragment>
    {
      vec3 p = vRelief.xyz;
      float grade = smoothstep(.009, .17, vRelief.w);
      vec4 mass = texture2D(reliefMarks, (p.xz + vec2(.075,-.12)*p.y) * .001905);
      vec4 rock = texture2D(reliefMarks, mat2(.004,-.006,.005,.004)*(p.xz+vec2(-.21,.23)*p.y)*.89);
      vec4 tuft = texture2D(reliefMarks, (p.xz*.048+vec2(.016,.008)*p.y)*.89);
      vec3 base = diffuseColor.rgb;
      float snow = smoothstep(.42,.79,min(base.g,base.b));
      float brush = .42*mass.r+.12*mass.g+.21*rock.r+.16*rock.g+.09*tuft.r;
      float patchLight = smoothstep(.46,.56,brush);
      float fleck = .59*rock.g+.31*tuft.g+.10*tuft.b;
      float shale = smoothstep(.54,.635,.72*rock.r+.16*mass.g+.12*tuft.g);
      float alpine = smoothstep(550.,1450.,p.y);
      float grass = smoothstep(.018,.1,base.g-max(base.b,base.r*.86));
      vec3 turf = mix(vec3(.017,.072,.054),vec3(.305,.434,.078),patchLight);
      vec3 stone = mix(vec3(.054,.061,.12),vec3(.381,.361,.366),fleck);
      vec3 dabs = mix(base,turf,grass*(.14+.24*alpine));
      dabs = mix(dabs,stone,alpine*grade*(.38+.48*shale));
      dabs *= (.91+.17*patchLight)*(.98+.32*(tuft.b-.5)+.21*(tuft.a-.5)+.17*(rock.b-.5));
      diffuseColor.rgb = mix(dabs,base,snow);
    }`)
  }
  return land
}
