import * as THREE from 'three'
import { BIKE_REAR_WHEEL_M } from '../shared/route-track'

/** One small fan of drops leaving the back tyre. Its trajectory follows
 * the actual lane, road pitch and direction of travel. No texture or
 * framebuffer readback. A stopped bike or camera cut emits nothing. */
export function wheelSpray(scene: THREE.Scene) {
  const count = 64
  const g = new THREE.BufferGeometry()
  const position = new THREE.BufferAttribute(new Float32Array(count * 3), 3)
  position.setUsage(THREE.DynamicDrawUsage)
  g.setAttribute('position', position)
  const m = new THREE.PointsMaterial({ size: .021, color: '#cbdde1', transparent: true, depthWrite: false })
  const spray = new THREE.Points(g, m)
  spray.name = 'Tyre spray'
  spray.visible = false
  spray.userData.lookSkip = true
  spray.frustumCulled = false
  scene.add(spray)
  const last = new THREE.Vector3()
  let age = 0
  let ready = false
  return {
    update(dt: number, p: THREE.Vector3, wet: number, snow = false) {
      if (snow) wet = .86
      const dx = p.x - last.x, dz = p.z - last.z
      const d = Math.hypot(dx, dz)
      const grade = THREE.MathUtils.clamp((p.y - last.y) / Math.max(d, .001), -.25, .25)
      const speed = dt > 0 ? d / dt : 0
      spray.visible = ready && wet > .08 && speed > 1.8 && speed < 40 && d < 2
      last.copy(p)
      ready = true
      if (!spray.visible) return
      const tx = dx / d, tz = dz / d
      age = (age + dt) % 10
      const drive = Math.min(1, speed / 12)
      const n = Math.round(count * wet * drive)
      m.opacity = (snow ? .78 : .44) * wet * drive
      m.color.set(snow ? '#f5fbff' : '#cbdde1')
      m.size = snow ? .046 : .021
      g.setDrawRange(0, n)
      for (let i = 0; i < n; i++) {
        const t = (age * 3 + i * .618034) % 1
        const across = ((i * .414214) % 1 - .5) * (.04 + t * (snow ? .72 : .46))
        const along = BIKE_REAR_WHEEL_M + t * (.45 + drive * 1.35)
        const h = t * (1 - t) * (1 + (i % 7) * .22) * drive
        position.setXYZ(i, p.x - tx * along - tz * across, p.y + .05 + h - grade * along, p.z - tz * along + tx * across)
      }
      position.needsUpdate = true
    },
    dispose() {
      scene.remove(spray)
      g.dispose()
      m.dispose()
    },
  }
}
