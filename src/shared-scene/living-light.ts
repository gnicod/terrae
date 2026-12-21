import * as THREE from 'three'
import { SCAPE } from '../shared/soundscape'

// Only shafts of sunlight belong in this pass. The atmosphere and weather
// shaders already apply distance fog and low cloud. These camera-facing
// quads track the rider's elevation, so a wide mist layer would slide across
// the road and cut a hard line through the verge. Anchors are
// snapped to fixed 12 m cells, with zero opacity where a cell wraps around.
// No scene colour copy or additional shadow map on phone GPUs.
export function livingLight(scene: THREE.Scene, sun: THREE.Vector3) {
  const pos: number[] = [],
    index: number[] = [],
    corners: number[] = []
  for (let i = 0; i < 30; i++) {
    const first = pos.length / 3
    for (const u of [-1, 1])
      for (const v of [0, 1]) {
        pos.push(((i % 6) - 3) * 12, i * 0.731, (Math.floor(i / 6) - 2) * 12)
        corners.push(u, v)
      }
    index.push(first, first + 1, first + 2, first + 1, first + 3, first + 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  geo.setAttribute('corner', new THREE.Float32BufferAttribute(corners, 2))
  geo.setIndex(index)
  const focus = new THREE.Vector3()
  const air = new THREE.Vector2()
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { focus: { value: focus }, lightDir: { value: sun }, air: { value: air } },
    vertexShader: `
      attribute vec2 corner;
      uniform vec3 lightDir,focus;
      uniform vec2 air;
      varying vec3 uvw;
      void main(){
        float phase = position.y*6.28;
        vec2 shift = position.xz + vec2(5.*sin(phase),4.*cos(phase));
        float t = air.x*.31;
        vec2 rel = mod(shift-focus.xz+vec2(36.,30.),vec2(72.,60.))-vec2(36.,30.);
        float d = length(rel);
        vec3 p = vec3(focus.x+rel.x,focus.y-.25,focus.z+rel.y);
        vec3 sweep = vec3(viewMatrix[0][0],0.,viewMatrix[2][0]);
        float w = 2.65-corner.y*1.98;
        p += sweep * corner.x*w;
        p.y += corner.y*12.;
        p.xz += corner.y*lightDir.xz*12.;
        vec4 eye = viewMatrix*vec4(p,1.);
        gl_Position = projectionMatrix*eye;
        uvw = vec3(corner,(1.-smoothstep(19.,29.,d))*smoothstep(8.,18.,-eye.z)*(.71+.29*sin(t+phase)));
      }`,
    fragmentShader: `
      uniform vec2 air;
      varying vec3 uvw;
      void main(){
        float fade = 1.-smoothstep(.0,1.,abs(uvw.x));
        float gaps = sin(uvw.x*20.+air.x*.38+uvw.y*1.1);
        fade *= .74+.26*gaps;
        fade *= smoothstep(.0,.21,uvw.y)*(1.-smoothstep(.45,1.,uvw.y));
        gl_FragColor=vec4(1.,.79,.42,fade*uvw.z*air.y);
        #include <colorspace_fragment>
      }`,
  })
  mat.forceSinglePass = true
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.name = 'light-through-trees'
  mesh.visible = false
  mesh.userData.lookSkip = true
  scene.add(mesh)
  return {
    update(dt: number, position: THREE.Vector3, scape: number, sunlit: boolean) {
      focus.copy(position)
      air.x += dt
      const wood = (scape & SCAPE.wood) !== 0
      const goal = wood ? 0.095 * THREE.MathUtils.smoothstep(sun.y, 0.14, 0.36) : 0
      air.y = sunlit ? THREE.MathUtils.damp(air.y, goal, 1.7, dt) : 0
      mesh.visible = air.y > 0.002
    },
    dispose() {
      scene.remove(mesh)
      geo.dispose()
      mat.dispose()
    },
  }
}
