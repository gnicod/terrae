// One cutout atlas and one instanced mesh per species. Boughs, leaf sprays and
// bark share the colour and depth passes. UVs in the top right sample solid white.
import * as THREE from 'three'
import { CONE_CROWNS, SPECIES, SPECIES_ALL, type Species } from '../shared/trees'
import { rng } from '../v2/cell-flora'

const HARDWOOD = new Set<Species>(['oak', 'beech', 'chestnut', 'holm-oak', 'cork-oak', 'birch', 'poplar', 'willow', 'tropical', 'olive'])
const PINES = new Set<Species>(['pine', 'stone-pine', 'canary-pine'])
export const hasCanopy = (sp: Species) => CONE_CROWNS.has(sp) || HARDWOOD.has(sp) || PINES.has(sp)

// Rasterise once, without a DOM or external texture requests. Keep pigment
// in the transparent pixels so filtered edges never acquire a black border.
export function canopyAtlas(): THREE.DataTexture {
  const size = 256
  const pixels = new Uint8Array(size * size * 4).fill(255)
  const random = rng(9017)
  for (let i = 3; i < size * size * 2; i += 4) pixels[i] = 0
  function dab(x: number, y: number, r: number, ink: number) {
    for (let j = Math.max(0, Math.ceil(y - r)); j <= Math.min(y < 128 ? 127 : 255, y + r); j++) {
      for (let i = Math.max(0, Math.ceil(x - r)); i <= Math.min(255, x + r); i++) {
        if ((i - x) ** 2 + (j - y) ** 2 > r * r) continue
        const k = (j * size + i) * 4
        pixels[k] = pixels[k + 1] = pixels[k + 2] = ink
        pixels[k + 3] = 255
      }
    }
  }
  // An evergreen spray from the stem (bottom) to the leader (top).
  for (let i = 0; i < 120; i++) dab(64, 3 + i, 4 - .024 * i, 160)
  for (let i = 0; i < 36; i++) {
    const sign = i % 2 ? 1 : -1
    const base = 5 + i * 2.92
    const reach = (1 - i / 43) * (37 + random() * 18)
    const rise = 10 + Math.min(112 - base, random() * 24)
    const tone = 160 + random() * 75
    for (let j = 0; j < 42; j++) {
      const t = j / 42
      const x = 64 + sign * t * reach
      const y = base + rise * t * (.6 + .4 * t)
      dab(x, y, 4.5 - 3 * t, tone)
      const length = 4 + random() * 8
      for (let k = 1; k < length; k++) dab(x + sign * k * .65, y + (j % 2 ? k : -k * .64), 1.65 - k * .07, tone + 19)
    }
  }
  // Overlapping groups of leaves with gaps between the outer shoots.
  for (let i = 0; i < 44; i++) {
    const angle = i * 2.4
    const radius = Math.sqrt(i / 44) * (35 + random() * 14)
    const x = 192 + radius * Math.cos(angle), y = 64 + radius * Math.sin(angle)
    const tone = 143 + random() * 80
    dab(x, y, 7, tone)
    for (let j = 0; j < 16; j++) {
      const a = random() * Math.PI * 2
      const d = 7 + random() * 9
      dab(x + d * Math.cos(a), y + d * Math.sin(a), 1.6 + random() * 2.8, tone + random() * 32)
    }
  }
  // The spare quadrant holds a low, fine grass fan behind the 3D blades.
  for (let y = 128; y < size; y++) {
    for (let x = 0; x < 128; x++) pixels[(y * size + x) * 4 + 3] = 0
  }
  for (let i = 0; i < 44; i++) {
    const x = 24 + random() * 80
    const length = (1 - Math.abs(x - 64) / 105) * (65 + random() * 54)
    const lean = (x - 64) * .44 + random() * 20 - 10
    const ink = 152 + random() * 101
    for (let j = 0; j < length; j++) {
      const t = j / length
      dab(x + lean * t * t, 130 + j, 2.9 - 2.5 * t, ink)
    }
  }
  const map = new THREE.DataTexture(pixels, size, size)
  map.generateMipmaps = true
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.needsUpdate = true
  return map
}

const V = THREE.Vector3
const up = new V(0, 1, 0)
const polar = (a: number, r: number, h: number) => new V(Math.cos(a) * r, h, Math.sin(a) * r)

/** Authored in the same cylinder as the placement/clearance probes. Instance
 * yaw exposes different sides of each deliberately asymmetric crown. */
export function canopyGeometry(sp: Species, far = false): THREE.BufferGeometry {
  const { height: H, crownR: R } = SPECIES[sp]
  const rnd = rng(717 + SPECIES_ALL.indexOf(sp))
  const p: number[] = [], n: number[] = [], c: number[] = [], uv: number[] = [], crown: number[] = []
  const bark = new THREE.Color(sp === 'birch' ? '#bcb19b' : '#70523e')
  function vertex(v: THREE.Vector3, normal: THREE.Vector3, leaf: boolean, u = .75, t = .75) {
    const k = Math.min(1, R / Math.max(.001, Math.hypot(v.x, v.z)))
    p.push(k * v.x, Math.min(H, v.y), k * v.z)
    n.push(normal.x, normal.y, normal.z)
    if (leaf) c.push(1, 1, 1)
    else c.push(bark.r, bark.g, bark.b)
    uv.push(u, t)
    crown.push(leaf ? 1 : 0)
  }
  function limb(start: THREE.Vector3, end: THREE.Vector3, width: number, tip: number, sides = 3) {
    const q = new THREE.Quaternion().setFromUnitVectors(up, end.clone().sub(start).normalize())
    const ring = (i: number) => polar(i * 2 * Math.PI / sides, 1, 0).applyQuaternion(q)
    for (let i = 0; i < sides; i++) {
      const a = ring(i), b = ring(i + 1)
      const l = start.clone().addScaledVector(a, width), r = start.clone().addScaledVector(b, width)
      const u = end.clone().addScaledVector(a, tip), v = end.clone().addScaledVector(b, tip)
      vertex(l, a, false); vertex(u, a, false); vertex(r, b, false)
      vertex(r, b, false); vertex(u, a, false); vertex(v, b, false)
    }
  }
  // Rounded shading normals follow the cluster, not the planes of the cutouts.
  function spray(a: THREE.Vector3, b: THREE.Vector3, wing: THREE.Vector3, normal: THREE.Vector3, leaves: boolean) {
    const u = leaves ? .505 : .005
    const corner = (side: number, top: number) => {
      const pos = (top ? b : a).clone().addScaledVector(wing, side)
      const norm = normal.clone().addScaledVector(wing, .46 * side / wing.length()).normalize()
      vertex(pos, norm, true, u + (side + 1) * .245, .005 + top * .49)
    }
    corner(-1, 0); corner(1, 0); corner(-1, 1)
    corner(-1, 1); corner(1, 0); corner(1, 1)
  }

  const conifer = CONE_CROWNS.has(sp)
  const pine = PINES.has(sp)
  const foot = new V(0, -.22, 0), fork = new V(.03 * R, H * (conifer ? .52 : pine ? .55 : .32), -.04 * R)
  const trunk = Math.min(.26, .075 * R)
  if (far) {
    // Keep the broken outline even where the near budget is exhausted.
    limb(foot, new V(0, .79 * H, 0), trunk, .04, 3)
    if (conifer) {
      // Overlap the whorls on the trunk. Individual detached boughs can
      // disappear edge-on, leaving little floating flecks on the skyline.
      for (let i = 0; i < 4; i++) {
        for (let side = 0; side < 2; side++) {
          const a = i * .73 + side * Math.PI / 2
          const base = H * (.12 + i * .195)
          spray(new V(0, base, 0), new V(0, Math.min(H, base + H * .38), 0),
            polar(a, R * (1 - .22 * i), .035 * H), polar(a + Math.PI / 2, .62, .78), false)
        }
      }
    } else {
      const base = pine ? .58 : .28
      for (let i = 0; i < 8; i++) {
        const a = i * 2.4
        const mid = polar(a, R * .49, 0)
        spray(mid.clone().setY(H * (base + (i % 3) * .06)), mid.setY(H * (.84 + (i % 3) * .08)),
          polar(a + Math.PI / 2, .85 * R, 0), polar(a, .83, .55), true)
      }
    }
  } else {
    limb(foot, fork, trunk, trunk * .62, 7)
    limb(fork, new V(0, H * (conifer ? .995 : .88), 0), trunk * .62, .025, 5)
    for (let i = 0; i < 5; i++) limb(new V(0, .5, 0), polar(i * 1.257, trunk * 2.7, .07), trunk * .68, .035)
    if (conifer) {
      const count = sp === 'larch' ? 45 : 55
      for (let i = 0; i < count; i++) {
        const f = i / count, a = i * 2.4 + rnd() * .28
        const reach = R * (.78 + .24 * rnd()) * (1 - .92 * f ** 1.35)
        const h = H * (.24 + .74 * f)
        const fall = (sp === 'fir' ? .26 : .48) + rnd() * .32 - .98 * f
        const origin = new V(fork.x * (1 - f), h, fork.z * (1 - f))
        const end = polar(a, reach, h - reach * fall)
        const normal = polar(a, .74, .72)
        const width = Math.min(.34 * R, reach * .54)
        spray(origin, end, polar(a + Math.PI / 2, width, width * (rnd() - .5)), normal, false)
        spray(origin, end, new V(0, width * .64, 0), normal, false)
        if (i % 3 === 0) limb(origin, origin.clone().lerp(end, .65), .052, .016)
      }
    } else {
      const top = sp === 'stone-pine' ? .84 : pine ? .76 : .66
      const ry = H * (1 - top)
      const shape = new THREE.IcosahedronGeometry(1, 0)
      const points = shape.getAttribute('position')
      for (let i = 0; i < 10; i++) {
        const a = i * 2.4
        const outer = i < 6
        const centre = polar(a, R * (outer ? .54 : .21), H * top + ry * (outer ? rnd() * .48 - .53 : .41 + rnd() * .18))
        const rx = R * (.42 + rnd() * .13), dy = ry * (.46 + rnd() * .15)
        const elbow = polar(a, .31 * R, (fork.y + centre.y) * .5)
        limb(fork, elbow, trunk * .52, trunk * .33)
        limb(elbow, centre, trunk * .33, .025)
        // A low-cost solid core keeps distant crowns full between sprays.
        for (let j = 0; j < points.count; j++) {
          const dir = new V().fromBufferAttribute(points, j)
          vertex(centre.clone().add(dir.clone().multiply(new V(rx * .83, dy * .77, rx * .83))), dir, true)
        }
        for (let j = 0; j < 7; j++) {
          const angle = a + j * 2.4
          const mid = centre.clone().add(polar(angle, rx * (.58 + rnd() * .25), (rnd() - .46) * dy))
          const wing = polar(angle + Math.PI / 2, rx * .88, dy * (rnd() - .5) * .42)
          const axis = polar(angle, (rnd() - .5) * .5 * rx, dy * .69)
          spray(mid.clone().sub(axis), mid.clone().add(axis), wing, polar(angle, .82, .52), true)
        }
      }
      shape.dispose()
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3))
  geo.setAttribute('color', new THREE.Float32BufferAttribute(c, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  geo.setAttribute('aCrown', new THREE.Float32BufferAttribute(crown, 1))
  return geo
}
