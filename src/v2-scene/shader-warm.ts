// P1: shader warm-up. three.js links a program the first time a material variant is drawn, so the first cell with water, the
// first lamp at dusk or the first instanced tree LOD stalls that frame (tens to hundreds of ms on a phone). This compiles
// what is in the scene before it is drawn: the loading scene's frames take the cost, and later the variants a new cell
// brings in compile while it is still off screen. renderer.compileAsync goes through KHR_parallel_shader_compile when the
// GPU has it, and the world builds it only then (without the extension the links block in place). It changes no pixel: the programs are the ones the render would build (same render target, so the same
// tone mapping and colour space keys), only earlier. Kill switch: ?w3dwarm=off or ?w3dperf=off.
import * as THREE from 'three'

/** Match the streamed mesh even without vertices. Three keys programs on
 * position (attribute zero binding) as well as normals and vertex colour. */
export function sampleGeometry(colours = false) {
  const shape = new THREE.BufferGeometry()
  shape.setAttribute('position', new THREE.Float32BufferAttribute([], 3))
  shape.setAttribute('normal', new THREE.Float32BufferAttribute([], 3))
  if (colours) shape.setAttribute('color', new THREE.Float32BufferAttribute([], 3))
  return shape
}

type Warmable = {
  info?: { programs: Array<{ getUniforms(): unknown }> | null }
  compileAsync?: (scene: THREE.Object3D, camera: THREE.Camera, target?: THREE.Scene | null) => Promise<unknown>
  getRenderTarget(): THREE.WebGLRenderTarget | null
  setRenderTarget(t: THREE.WebGLRenderTarget | null): void
}

/** The program-relevant facts of a draw three.js reads from the object, not the material (instancing, shadows, colour size), as bits */
function variantKey(o: THREE.Object3D): number {
  const mesh = o as THREE.Mesh & { isInstancedMesh?: boolean; instanceColor?: unknown; isBatchedMesh?: boolean }
  const g = mesh.geometry as THREE.BufferGeometry | undefined
  const col = g?.attributes?.color
  const morph = g?.morphAttributes ? Object.keys(g.morphAttributes).length > 0 : false
  return (mesh.isInstancedMesh ? 1 : 0) | (mesh.instanceColor ? 2 : 0) | (mesh.isBatchedMesh ? 4 : 0) | (o.receiveShadow ? 8 : 0) | (morph ? 16 : 0) | ((col ? col.itemSize : 0) << 5) | (g?.attributes?.normal ? 1 << 9 : 0) | (g?.attributes?.position ? 1 << 11 : 0)
}

export class ShaderWarm {
  /** Variants handed to the renderer already, per material (weak: a freed cell's materials take their keys with them) */
  private seen = new WeakMap<THREE.Material, Set<number>>()
  private at = -Infinity
  /** Warm-ups run, and the last one's new variants (the dev probe) */
  runs = 0
  lastNew = 0
  /** A compile threw: off for this world */
  failed = false
  /** GL1: compiles handed to the renderer that have not finished (a game's loading screen waits on 0) */
  pending = 0
  private readonly renderer: Warmable
  private readonly scene: THREE.Scene
  private readonly camera: THREE.Camera
  /** The target the scene pass draws into (the post chain's, or null for the canvas) */
  private readonly target: () => THREE.WebGLRenderTarget | null
  private readonly everyMs: number
  constructor(renderer: Warmable, scene: THREE.Scene, camera: THREE.Camera, target: () => THREE.WebGLRenderTarget | null, everyMs = 1000) {
    this.renderer = renderer
    this.scene = scene
    this.camera = camera
    this.target = target
    this.everyMs = everyMs
  }

  /** Once per `everyMs`: compile the variants in the scene that were never handed over. Returns how many were new */
  tick(t: number): number {
    if (this.failed || !this.renderer.compileAsync || t - this.at < this.everyMs) return 0
    this.at = t
    return this.warm(this.scene)
  }

  /** Compile the variants under `root` not handed over yet; only the objects that bring one go to the renderer. Returns how many */
  warm(root: THREE.Object3D, opening?: readonly THREE.Object3D[]): number {
    const compileAsync = this.renderer.compileAsync
    if (!compileAsync || this.failed) return 0
    const target = this.target()
    const fresh: THREE.Object3D[] = []
    const collect = (o: THREE.Object3D) => {
      const m = o as THREE.Mesh
      if (!(m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite) || !m.material) return
      const mats = Array.isArray(m.material) ? m.material : [m.material]
      // Switching post off changes the output colour space. The same
      // material on the canvas and an intermediate target links twice.
      const k = variantKey(o) | (target ? 1 << 10 : 0)
      let take = false
      for (const mat of mats) {
        let keys = this.seen.get(mat)
        if (!keys) this.seen.set(mat, (keys = new Set()))
        if (keys.has(k)) continue
        keys.add(k)
        take = true
      }
      if (take) fresh.push(o)
    }
    root.traverse(collect)
    opening?.forEach(collect)
    this.lastNew = fresh.length
    if (!fresh.length) return 0
    this.runs++
    // renderer.compile walks its first argument with traverse (and traverseVisible for lights when it is not the scene):
    // a stand-in that lists the new objects alone keeps the cost to them, the lights still come from the scene
    const batch = { traverse: (cb: (o: THREE.Object3D) => void) => { for (const o of fresh) cb(o) }, traverseVisible: () => {} } as unknown as THREE.Object3D
    // The scene pass's target: the programs carry its tone mapping and colour space
    const before = this.renderer.getRenderTarget()
    this.pending++
    try {
      this.renderer.setRenderTarget(target)
      // Three links in compileAsync but defers shader diagnostics and
      // uniform/attribute discovery to the first draw. Resolve those for
      // the opening batch after linking, skipping any programs released
      // while the request was pending. Never scan programs on a ride tick.
      const programs = opening ? this.renderer.info?.programs : null
      const start = programs?.length
      const ready = compileAsync.call(this.renderer, batch, this.camera, this.scene)
      const created = programs?.slice(start)
      void ready.then(() => {
        if (created) for (const program of created) {
          if (this.renderer.info?.programs?.includes(program)) program.getUniforms()
        }
      }).catch(() => {
        this.failed = true
      }).finally(() => {
        this.pending--
      })
    } catch {
      // Never cost a frame: a renderer that cannot compile ahead draws as before, compiling on first use
      this.pending--
      this.failed = true
    } finally {
      this.renderer.setRenderTarget(before)
    }
    return fresh.length
  }
}
