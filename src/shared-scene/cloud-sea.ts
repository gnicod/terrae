// A sea of clouds under the rider (realism roadmap L5): when the valley fog deck (post.ts) lies
// below a rider up on a col, or on Tenerife where the trade-wind inversion holds a sea of cloud
// at about 1,500 m most days, its top is a soft billowing surface: one big plane that follows the
// camera at the deck's height, shaded from two octaves of drifting noise (bright sun-lit humps,
// blue-grey hollows), its edge fading into the haze. Summits poke through by depth alone. One
// draw call, a fine central grid only on the islands, Medium and up (world-scene.ts decides).

import * as THREE from 'three'
import { FX } from './gouache'

export const CLOUD_SEA = {
  csTime: { value: 0 },
  csSun: { value: new THREE.Vector3(0, 1, 0) },
  csLit: { value: new THREE.Color('#ffffff') },
  csShade: { value: new THREE.Color('#b9c3d0') },
  csAlpha: { value: 0 },
}

const SIZE = 60000

const VERT = `
uniform float csTime;
varying vec3 vW;
#include <fog_pars_vertex>
void main(){
  vec3 transformed = position;
  #ifdef TRADE_CLOUD
    vec2 p = position.xz + modelMatrix[3].xz + csTime * vec2(3.6, 1.8);
    transformed.y += 11.0 * sin(p.x / 104.0 + cos(p.y / 66.0))
      + 7.0 * cos(p.y / 48.0 + sin(p.x / 51.0)) + 4.0 * sin(dot(p, vec2(.036, .029)));
  #endif
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  vW = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`

const FRAG = `
uniform float csTime;
uniform vec3 csSun;
uniform vec3 csLit;
uniform vec3 csShade;
uniform float csAlpha;
varying vec3 vW;
#include <fog_pars_fragment>
float h2(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float n2(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), u.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), u.x), u.y); }
float billow(vec2 p){ return n2(p) * 0.65 + n2(p * 2.3 + 4.1) * 0.35; }
void main(){
  vec2 p = (vW.xz + csTime * vec2(3.6, 1.8)) / 900.0;
  #ifdef TRADE_CLOUD
    p *= 3.2;
  #endif
  float b = billow(p);
  // A fake normal from the billows' slope, lit by the sun: humps bright, hollows blue-grey
  float e = 0.02;
  vec2 g = vec2(billow(p + vec2(e, 0.0)) - b, billow(p + vec2(0.0, e)) - b) / e;
  vec3 n = normalize(vec3(-g.x * 0.35, 1.0, -g.y * 0.35));
  float lit = clamp(dot(n, normalize(csSun)) * 0.8 + 0.35, 0.0, 1.0);
  vec3 col = mix(csShade, csLit, lit * (0.75 + 0.25 * b));
  #ifdef TRADE_CLOUD
    // Cooler shaded hollows make the inversion distinct from beach sand.
    float crest = smoothstep(.29, .83, .48 * lit + .63 * b);
    col = mix(csShade * vec3(.44, .64, .99), csLit * vec3(.90, .96, 1.04), crest);
  #endif
  // Its edge melts into the haze
  float d = length(vW.xz - cameraPosition.xz);
  float a = csAlpha * (1.0 - smoothstep(${(SIZE * 0.32).toFixed(1)}, ${(SIZE * 0.48).toFixed(1)}, d)) * mix(0.82, 1.0, b);
  gl_FragColor = vec4(col, a);
  #include <fog_fragment>
}`

export interface CloudSea {
  mesh: THREE.Mesh
  /** Follow the camera at the deck's top (world y); alpha 0 hides it */
  update(camera: THREE.Camera, topY: number, alpha: number, dtSec: number): void
  dispose(): void
}

export function makeCloudSea(inversion = false): CloudSea {
  const segments = inversion ? 80 : 10
  const g = new THREE.PlaneGeometry(SIZE, SIZE, segments, segments)
  if (inversion) {
    // Pack most vertices near the road without shrinking the horizon.
    const pos = g.attributes.position
    const pack = (x: number) => x * (.045 + .955 * (2 * x / SIZE) ** 2)
    for (let i = 0; i < pos.count; i++) pos.setXY(i, pack(pos.getX(i)), pack(pos.getY(i)))
  }
  g.rotateX(-Math.PI / 2)
  const m = new THREE.ShaderMaterial({
    defines: inversion ? { TRADE_CLOUD: 1 } : {},
    vertexShader: VERT,
    fragmentShader: FRAG,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]),
    fog: true,
    transparent: true,
    // (it writes depth: the post pass's deck fog then stops at its top instead of washing it out)
    depthWrite: true,
  })
  Object.assign(m.uniforms, CLOUD_SEA, { hFog: FX.hFog })
  const mesh = new THREE.Mesh(g, m)
  mesh.frustumCulled = false
  mesh.renderOrder = 1
  mesh.visible = false
  const cam = new THREE.Vector3()
  return {
    mesh,
    update(camera, topY, alpha, dtSec) {
      camera.getWorldPosition(cam)
      // Only seen from above: inside or under it, the post pass's mist does the work
      const show = alpha > 0.02 && cam.y > topY + 25
      mesh.visible = show
      if (!show) return
      mesh.position.set(cam.x, topY, cam.z)
      CLOUD_SEA.csAlpha.value = alpha * THREE.MathUtils.smoothstep(cam.y - topY, 25, 51)
      CLOUD_SEA.csTime.value += dtSec
    },
    dispose() {
      g.dispose()
      m.dispose()
    },
  }
}
