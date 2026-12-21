import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { localProjection } from '../shared/projection'
import { BuiltUpCells, FarDem } from './far-data'
import { FarRings } from './far-rings'
import { adoptMaterial } from './v2-look'
import { ShaderWarm } from './shader-warm'
import { GEOMETRY } from '../shared/detail'
import { roadPaintSamples } from './cell-builder'

function fakeRenderer() {
  const r = {
    calls: [] as Array<{ root: THREE.Object3D; target: THREE.WebGLRenderTarget | null; scene: THREE.Scene | null | undefined }>,
    rt: null as THREE.WebGLRenderTarget | null,
    getRenderTarget: () => r.rt,
    setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { r.rt = t },
    compileAsync: (root: THREE.Object3D, _c: THREE.Camera, scene?: THREE.Scene | null) => {
      r.calls.push({ root, target: r.rt, scene })
      return Promise.resolve(root)
    },
  }
  return r
}

describe('ShaderWarm (P1)', () => {
  it('prepares the two distant road variants at opening and releases their programs on exit', () => {
    const scene = new THREE.Scene()
    const warm = new ShaderWarm(fakeRenderer(), scene, new THREE.PerspectiveCamera(), () => null)
    const batch = roadPaintSamples(GEOMETRY.medium, true)
    expect(warm.warm(scene, batch.meshes)).toBe(2)
    expect(warm.warm(scene, batch.meshes)).toBe(0)
    expect(scene.children).toHaveLength(0)
    let freed = 0
    const keys = batch.meshes.map(m => {
      expect(m.receiveShadow).toBe(true)
      expect(m.geometry.getAttribute('position').count).toBe(0)
      expect(m.geometry.hasAttribute('normal')).toBe(true)
      expect(m.geometry.getAttribute('color').itemSize).toBe(3)
      expect(adoptMaterial(m.material, true)).toBe(false)
      m.material.addEventListener('dispose', () => freed++)
      return m.material.customProgramCacheKey()
    })
    expect(keys[0]).toContain('v2-paint')
    expect(keys[0]).not.toContain('|parcel')
    expect(keys[1]).toContain('|parcel')
    batch.dispose()
    expect(freed).toBe(2)
    const plain = roadPaintSamples(GEOMETRY.medium, false)
    expect(plain.meshes).toHaveLength(1)
    expect(plain.meshes[0].material.customProgramCacheKey()).toBe(keys[0])
    plain.dispose()
  })

  it('prepares the shaded far relief and instanced towns before their tiles arrive', () => {
    const scene = new THREE.Scene()
    const proj = localProjection(6.4, 45.1)
    const far = new FarRings(scene, proj, {
      geo: { terrainDensity: 1, drawDistance: 1 },
      dem: new FarDem(proj, async () => { throw new Error('unexpected tile request') }),
      built: new BuiltUpCells(''),
    })
    const warm = new ShaderWarm(fakeRenderer(), scene, new THREE.PerspectiveCamera(), () => null)
    expect(warm.warm(scene, far.shaderSamples())).toBe(4)
    expect(scene.children).toHaveLength(0)
    const [ground, horizon, sea, city] = far.shaderSamples()
    for (const mesh of [ground, horizon, sea, city]) {
      expect(mesh.geometry.getAttribute('position').count).toBe(0)
      expect(mesh.geometry.hasAttribute('normal')).toBe(true)
      const mat = mesh.material as THREE.Material
      expect(adoptMaterial(mat, true)).toBe(false)
    }
    const relief = new THREE.BoxGeometry()
    relief.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(24 * 3), 3))
    const blocks = new THREE.InstancedMesh(new THREE.BoxGeometry(), city.material, 3)
    blocks.setColorAt(0, new THREE.Color())
    scene.add(new THREE.Mesh(relief, ground.material), new THREE.Mesh(relief, horizon.material),
      new THREE.Mesh(new THREE.PlaneGeometry(), sea.material), blocks)
    expect(warm.tick(1000)).toBe(0)
    relief.deleteAttribute('normal')
    expect(warm.tick(2000)).toBe(2)
    relief.deleteAttribute('position')
    expect(warm.tick(3000)).toBe(2)
    far.dispose()
  })

  it('hands each material variant over once, under the scene pass target, and restores the target', () => {
    const r = fakeRenderer()
    const scene = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()
    const passRT = new THREE.WebGLRenderTarget(2, 2)
    const w = new ShaderWarm(r, scene, cam, () => passRT, 1000)
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true })
    const g = new THREE.BoxGeometry()
    scene.add(new THREE.Mesh(g, mat))
    expect(w.tick(0)).toBe(1)
    expect(r.calls.length).toBe(1)
    expect(r.calls[0].target).toBe(passRT)
    expect(r.calls[0].scene).toBe(scene)
    let n = 0
    r.calls[0].root.traverse(() => n++)
    expect(n).toBe(1)
    expect(r.rt).toBe(null)
    // Throttled, then nothing new
    scene.add(new THREE.Mesh(g, mat))
    expect(w.tick(500)).toBe(0)
    expect(w.tick(1000)).toBe(0)
    expect(r.calls.length).toBe(1)
    // The same material on an instanced mesh is another program: warmed again; hidden objects count too
    const inst = new THREE.InstancedMesh(g, mat, 4)
    inst.visible = false
    scene.add(inst)
    expect(w.tick(2000)).toBe(1)
    expect(r.calls.length).toBe(2)
  })

  it('prepares hidden props once across tile replacements and honours a changed output target', () => {
    const renderer = fakeRenderer()
    const scene = new THREE.Scene()
    const rt = new THREE.WebGLRenderTarget(2, 2)
    let target: THREE.WebGLRenderTarget | null = rt
    const warm = new ShaderWarm(renderer, scene, new THREE.PerspectiveCamera(), () => target)
    const deer = new THREE.MeshLambertMaterial()
    const tile = () => {
      const group = new THREE.Group()
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), deer, 2)
      mesh.setColorAt(0, new THREE.Color(1, 1, 1))
      mesh.visible = false
      group.add(mesh)
      return group
    }
    expect(warm.warm(tile())).toBe(1)
    expect(warm.warm(tile())).toBe(0)
    target = null
    expect(warm.warm(tile())).toBe(1)
    target = rt
    expect(warm.warm(tile())).toBe(0)
    expect(renderer.calls.map(call => call.target)).toEqual([rt, null])
  })

  it('prepares first-use bindings only for the opening batch, including future tile samples', async () => {
    const r = fakeRenderer()
    const scene = new THREE.Scene()
    const loaded: string[] = []
    const make = (name: string) => ({ getUniforms: () => loaded.push(name) })
    const programs = [make('existing')]
    const compile = r.compileAsync
    r.compileAsync = (...args) => {
      programs.push(make('sail'), make('released'))
      return compile(...args)
    }
    const warm = new ShaderWarm({ ...r, info: { programs } }, scene, new THREE.PerspectiveCamera(), () => null)
    const sail = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial(), 1)
    expect(warm.warm(scene, [sail])).toBe(1)
    expect(sail.parent).toBeNull()
    expect(loaded).toEqual([])
    programs.pop()
    programs.push(make('other pass'))
    await Promise.resolve()
    expect(loaded).toEqual(['sail'])
    expect(warm.warm(sail)).toBe(0)
    warm.warm(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    await Promise.resolve()
    expect(loaded).toEqual(['sail'])
  })

  it('does nothing on a renderer with no compileAsync (the headless harness)', () => {
    const r = { getRenderTarget: () => null, setRenderTarget: () => {} }
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    const w = new ShaderWarm(r, scene, new THREE.PerspectiveCamera(), () => null)
    expect(w.tick(0)).toBe(0)
    expect(w.runs).toBe(0)
  })
})

describe('ShaderWarm failure', () => {
  it('turns itself off when the renderer throws, and restores the target', () => {
    let rt: THREE.WebGLRenderTarget | null = null
    const r = { getRenderTarget: () => rt, setRenderTarget: (t: THREE.WebGLRenderTarget | null) => { rt = t }, compileAsync: (): Promise<unknown> => { throw new Error('lost context') } }
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()))
    const w = new ShaderWarm(r, scene, new THREE.PerspectiveCamera(), () => new THREE.WebGLRenderTarget(2, 2))
    expect(() => w.tick(0)).not.toThrow()
    expect(w.failed).toBe(true)
    expect(w.pending).toBe(0)
    expect(w.warm(scene)).toBe(0)
    expect(rt).toBe(null)
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial()))
    expect(w.tick(5000)).toBe(0)
  })
})
