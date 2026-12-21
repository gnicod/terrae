import type * as THREE from 'three'
import { ALPENGLOW } from './alpenglow'

// The ground carries linear vertex colours. Break up high pastures and talus
// before interpolation so the detail naturally softens on coarse DEM rings.
// Use the original height, before Earth curvature, skirts or road paint.
const RELIEF = `
#if defined(USE_COLOR) || defined(USE_COLOR_ALPHA)
{
  float altitude = position.y + ridgeBase;
  if (altitude > 720.0) {
    vec3 surface = vColor.rgb;
    float high = smoothstep(720.0, 1850.0, altitude);
    float rock = 1.0 - smoothstep(.66, .96, abs(normal.y));
    float ice = smoothstep(.48, .77, min(surface.r, min(surface.g, surface.b)));
    float lee = 1.0 - smoothstep(-.16, .64, dot(normal, ridgeSun));
    // Two oblique folds split the sunny ribs from the cooler runnels.
    // Metres along the map, independent of the camera or tile origin.
    vec2 span = vec2(dot(position.xz, vec2(.0021, .0017)),
      dot(position.xz, vec2(-.0014, .0031))) + altitude * vec2(.0016, -.0023);
    vec2 bend = abs(fract(span.yx * vec2(.31, .46)) - .5);
    vec2 fold = abs(fract(span + bend * vec2(.82, -.71)) - .5);
    float gully = smoothstep(.08, .56, fold.x + fold.y * .44);
    float meadow = smoothstep(.015, .18, surface.g - surface.b);
    vec3 turf = mix(vec3(.63, .67, .78), vec3(.34, .44, .64), meadow);
    vec3 mineral = mix(vec3(.92, .81, .72), vec3(.36, .44, .61), gully);
    vec3 tint = mix(turf * (1.13 - .35 * gully), mineral, rock);
    // Jagged rock beds break through the grass beneath a cliff. Let
    // existing bright snow and low-gradient pasture retain their hue.
    vec2 bedding = abs(fract(span * vec2(2.42, 1.73) + .47 * fold.yx + altitude * .005) - .5);
    float flute = smoothstep(.12, .5, bedding.x + .26 * bedding.y);
    float talus = smoothstep(.12, .64, rock + .21 * gully) * (1. - ice);
    vec3 scree = mix(vec3(.24,.25,.28), vec3(.47,.405,.323), flute * (1. - .7 * lee));
    surface = mix(surface, scree, talus * high * (.26 + .32 * flute));
    // Soft strata run across exposed spurs. Cold pockets collect below
    // existing snow, while the near road and DEM silhouette stay untouched.
    float vein = 1. - smoothstep(.026,.12,abs(fract(altitude * .018 + span.x * .56 + bend.y * .38) - .5));
    float pocket = smoothstep(.22,.62,ice + .18 * lee) * (1. - rock) * high;
    surface *= 1. - .22 * vein * talus * high;
    surface = mix(surface, vec3(.53,.69,.79), .35 * pocket * gully);
    tint *= 1. + (.19 - .36 * flute) * talus;
    tint *= mix(vec3(1.0), vec3(.73, .81, .89), lee);
    // Keep snow bright on the ridges and blue on their sheltered side.
    tint = mix(tint, mix(vec3(1.0), vec3(.59, .75, .94), lee), ice);
    vColor.rgb = surface * mix(vec3(1.0), tint, high);
  }
}
#endif`

/** Absolute DEM heights in v2 and predefined worlds. V1's mapped and
 * scenic terrain uses route-relative heights, as does its snow line. */
export function mountainLight<M extends THREE.Material>(m: M, baseAlt = 0): M {
  const prev = m.onBeforeCompile
  const key = m.customProgramCacheKey()
  m.onBeforeCompile = (sh, r) => {
    prev.call(m, sh, r)
    sh.uniforms.ridgeBase = { value: baseAlt }
    sh.uniforms.ridgeSun = ALPENGLOW.agSun
    sh.vertexShader = 'uniform float ridgeBase;\nuniform vec3 ridgeSun;\n' + sh.vertexShader.replace(
      '#include <color_vertex>', '#include <color_vertex>\n' + RELIEF,
    )
  }
  m.customProgramCacheKey = () => key + '|mountain-light'
  return m
}
