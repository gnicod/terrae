// World v2 S5 item 6: the rider's own lamp at night, a soft cone of warm white on the road ahead. Not a light (no shadow, no extra pass):
// the road shader adds it to its emissive term from two uniforms, and only while `w` > 0 (the road costs nothing by day). The cone is
// ~3 m wide at the wheel, ~12 m wide and gone at 28 m; the route line (the overlay's own material) is not touched.
import * as THREE from 'three'

/** xyz the lamp's place on the bike (world), w the strength 0..1 (the night amount, written per frame); dir the horizontal heading (unit) */
export const RIDER_LAMP = {
  pos: { value: new THREE.Vector4(0, 0, 0, 0) },
  dir: { value: new THREE.Vector3(0, 0, -1) },
}

/** Metres ahead where the cone is gone */
export const RIDER_LAMP_REACH_M = 22
/** The lamp's strength at full night (a warm white added to the lit road) */
export const RIDER_LAMP_GAIN = 0.14

const mount = new THREE.Vector3()
export function setRiderLamp(pose: ((mount: THREE.Vector3, forward: THREE.Vector3) => void) | undefined, night: number): void {
  if (!pose || night <= 0) {
    RIDER_LAMP.pos.value.w = 0
    return
  }
  pose(mount, RIDER_LAMP.dir.value)
  RIDER_LAMP.pos.value.set(mount.x, mount.y, mount.z, night)
}

/** The fragment block for a material that knows vRoadW (world position of the road fragment) */
export const RIDER_LAMP_GLSL = `
if (uRiderLamp.w > 0.0) {
  vec2 rlV = vRoadW.xz - uRiderLamp.xz;
  float rlA = dot(rlV, uRiderDir.xz);
  float rlL = abs(rlV.x * uRiderDir.z - rlV.y * uRiderDir.x);
  float rlW = 1.5 + max(rlA, 0.0) * 0.2;
  float rlCone = smoothstep(rlW, rlW * 0.25, rlL) * smoothstep(-0.5, 2.0, rlA) * (1.0 - smoothstep(4.0, ${RIDER_LAMP_REACH_M.toFixed(1)}, rlA));
  totalEmissiveRadiance += vec3(1.0, 0.86, 0.62) * (rlCone * uRiderLamp.w * ${RIDER_LAMP_GAIN.toFixed(2)});
}`
