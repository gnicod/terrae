import * as T from 'three'
import { buildTrack, localProjection } from '../routes'
import { seeded, speciesGeometry, vnoise } from '../scene-kit'

const projection = localProjection(0, 0)
const centre = (s: number) => 34 * Math.sin(s / 80) + 10 * Math.sin(s / 33)
const level = (s: number) => 11 * Math.sin(s / 194) + 6 * Math.sin(s / 96) + s / 110
export const track = buildTrack(Array.from({ length: 901 }, (_, i) => {
  const s = i * 2
  const [lng, lat] = projection.toLngLat(centre(s), -s)
  return { lng, lat, elevation: 1240 + level(s), distance: s }
}), projection, { profiled: true })!

type Point = [number, number, number]
const lake = -21
function ground(offset: number, s: number): Point {
  const x = centre(s) + offset
  const d = Math.max(0, Math.abs(offset) - 5)
  const slope = offset > 0 ? -.38 : .32
  const undulation = vnoise(x / 60, s / 80) * .34 + vnoise(x / 16, s / 24) * .07
  return [x, level(s) + d * slope + Math.min(120, d) * undulation, -s]
}

export function landscape(scene: T.Scene) {
  const random = seeded(255)
  const vertices: number[] = []
  const colors: number[] = []
  const ink = new T.Color()
  function triangle(a: Point, b: Point, c: Point, color: number, variation = 0) {
    vertices.push(...a, ...b, ...c)
    ink.setHex(color).multiplyScalar(1 - random() * variation)
    for (let i = 0; i < 3; i++) colors.push(ink.r, ink.g, ink.b)
  }
  function strip(a: Point, b: Point, c: Point, d: Point, color: number, variation = 0) {
    triangle(a, b, c, color, variation)
    triangle(b, d, c, color, variation)
  }

  // Road and verge share vertices at every station, including the painted edges.
  const offsets = [-500,-320,-220,-150,-100,-75,-50,-32,-21,-14,-9,-6,-5,-4,-3.76,-3.61,-.08,.08,3.61,3.76,4,5,6,9,14,21,32,50,75,100,150,220,320]
  for (let s = -60; s < 2300; s += 4) {
    for (let j = 1; j < offsets.length; j++) {
      const a = offsets[j - 1]
      const b = offsets[j]
      const x = Math.abs((a + b) / 2)
      const paint = x === 0 && s % 12 === 0 || x > 3.6 && x < 3.76
      const grass = vnoise(a / 28, s / 33) > .12 ? 0xb5b759 : 0x94aa56
      const color = paint ? 0xfff5dc : x < 4 ? 0x555864 : x < 5 ? 0xd5b98d : grass
      strip(ground(a, s), ground(b, s), ground(a, s + 4), ground(b, s + 4), color, x > 5 ? .18 : 0)
    }
  }

  // Ridge heights fall away on either side of the crest.
  for (let range = 0; range < 3; range++) {
    function summit(i: number, j: number): Point {
      const x = i * 52
      const s = 2530 + range * 900 + j * 72
      const peaks = 205 + range * 255 + vnoise(i / 8, range + 1) * 320 + vnoise(i / 3.2, j / 3) * 143
      return [x, peaks - Math.abs(j) * 100, -s]
    }
    for (let i = -90; i < 90; i++) {
      for (let j = -18; j < 5; j++) {
        const a = summit(i, j)
        const b = summit(i + 1, j)
        const c = summit(i, j + 1)
        const d = summit(i + 1, j + 1)
        const ridge = (p: Point) => p[1] > 490 + 90 * Math.sin(i) ? 0xfffcf4 : p[1] > 330 ? 0x535777 : 0x234f59
        triangle(a, b, c, ridge(a), .26)
        triangle(b, d, c, ridge(d), .24)
      }
    }
  }
  for (let i = 0; i < 1900; i++) {
    const x = random() * 1500
    const z = -random() * 2500
    triangle([x, lake + .1, z], [x + 3 + random() * 27, lake + .1, z], [x, lake + .1, z - random() * 1.6], 0x88e2d9)
  }
  // Timber roadside markers.
  for (let s = 0; s < 2200; s += 22) {
    for (const offset of [-4.6, 4.6]) {
      const [x,y,z] = ground(offset, s)
      for (const h of [0,.62,.86]) {
        const top = h === 0 ? .62 : h === .62 ? .86 : 1
        strip([x-.1,y+h,z], [x+.1,y+h,z], [x-.1,y+top,z], [x+.1,y+top,z], h === .62 ? 0x202426 : 0xfff8de)
      }
    }
  }
  const geo = new T.BufferGeometry()
  geo.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  geo.setAttribute('color', new T.Float32BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  scene.add(new T.Mesh(geo, new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide })))
  const water = new T.Mesh(new T.PlaneGeometry(4800, 3200), new T.MeshLambertMaterial({ color: 0x36a5b1 }))
  water.rotation.x = -Math.PI / 2
  water.position.set(0, lake, -1200)
  scene.add(water)

  const dummy = new T.Object3D()
  for (const species of ['spruce', 'fir'] as const) {
    const trees = new T.InstancedMesh(speciesGeometry(species), new T.MeshLambertMaterial({ vertexColors: true }), 1700)
    trees.count = 0
    for (let i = 0; i < 1700; i++) {
      const s = random() * 2250
      const offset = random() < .84 ? -9 - random() * 167 : 12 + random() * 80
      const [x,y,z] = ground(offset, s)
      if (y < lake + 2 || (offset > 0 && Math.sin(s / 50) > -.2)) continue
      dummy.position.set(x, y - 1.4, z)
      dummy.rotation.y = random() * 6
      dummy.scale.setScalar(.45 + random() * .75)
      dummy.updateMatrix()
      trees.setMatrixAt(trees.count++, dummy.matrix)
      trees.setColorAt(trees.count - 1, ink.setHex(species === 'fir' ? 0x24574a : 0x487346).multiplyScalar(.52 + random() * .55))
    }
    scene.add(trees)
  }
}
