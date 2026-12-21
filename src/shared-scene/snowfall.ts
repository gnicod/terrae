// Light falling snow in winter: a few thousand points in a box that wraps around the camera, so
// flakes are always near the viewer and cost the same anywhere on the route (one draw call, no
// textures). Shown when it snows (a live or picked Snow, any season) or, with no weather, in the
// winter look (SNOWFALL), drifting with the wind. It keeps its own
// clock in onBeforeRender: reduced motion slows it to a drift, the review tool's paced shots hold it.

import * as THREE from 'three'
import { WIND_DIR } from './gouache'
import { waterTimeScale } from '../shared/motion'

const BOX = new THREE.Vector3(70, 36, 70)

const VERT = `
uniform vec3 camPos;
uniform vec3 box;
uniform float time;
uniform vec2 wind;
uniform float pxScale;
attribute float aSeed;
varying float vA;
void main(){
  vec3 p = position;
  // Fall about 1 m/s, drift downwind, a little sway per flake
  p.y -= time * (0.8 + 0.5 * aSeed);
  p.xz += wind * time * 0.6 + vec2(sin(time * 0.9 + aSeed * 30.0), cos(time * 0.7 + aSeed * 21.0)) * 0.35;
  // Wrap into the box around the camera
  vec3 rel = mod(p - camPos + box * 0.5, box) - box * 0.5;
  vec4 mv = viewMatrix * vec4(camPos + rel, 1.0);
  gl_Position = projectionMatrix * mv;
  float d = -mv.z;
  vA = (1.0 - smoothstep(18.0, 34.0, d)) * smoothstep(0.5, 2.0, d);
  gl_PointSize = clamp(pxScale * (0.06 + 0.04 * aSeed) / max(d, 0.5), 1.0, 6.0);
}`

/** Falling or not (world-scene.ts: snowFalling, by the weather or the winter look) */
export const SNOWFALL = { snowing: { value: 0 } }

const FRAG = `
uniform float snowing;
varying float vA;
void main(){
  if (snowing < 0.5) discard;
  vec2 c = gl_PointCoord - 0.5;
  float a = (1.0 - smoothstep(0.2, 0.5, length(c))) * vA * 0.8;
  if (a < 0.02) discard;
  gl_FragColor = vec4(vec3(0.95, 0.97, 1.0) * 1.1, a);
}`

/** The snowfall points (add to the scene; dispose with the world) */
export function makeSnowfall(count = 2400): THREE.Points {
  const p = new Float32Array(count * 3)
  const seed = new Float32Array(count)
  let s = 12345
  const r = () => (s = (s * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < count; i++) {
    p[i * 3] = r() * BOX.x
    p[i * 3 + 1] = r() * BOX.y
    p[i * 3 + 2] = r() * BOX.z
    seed[i] = r()
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(p, 3))
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
  const m = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      camPos: { value: new THREE.Vector3() },
      box: { value: BOX.clone() },
      time: { value: 0 },
      wind: { value: WIND_DIR.clone() },
      pxScale: { value: 600 },
      snowing: SNOWFALL.snowing,
    },
  })
  const pts = new THREE.Points(g, m)
  pts.frustumCulled = false
  pts.renderOrder = 2
  const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  let last = performance.now()
  pts.onBeforeRender = (renderer, _scene, camera) => {
    const now = performance.now()
    const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
    last = now
    m.uniforms.time.value = (m.uniforms.time.value + dt * waterTimeScale(reduced)) % 3600
    m.uniforms.camPos.value.copy(camera.position)
    // Flake size in pixels follows the canvas height
    m.uniforms.pxScale.value = renderer.domElement.height * 0.9
  }
  return pts
}
