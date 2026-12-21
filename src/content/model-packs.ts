export interface Mesh {
  p: number[]
  f: number[]
  c: string[]
  parts?: (number | string)[][]
}

export interface ModelPack {
  url: string
  worlds?: string[]
  scenic?: boolean
  landmarks?: boolean
  entries: [string, number, number, Omit<Mesh, 'p' | 'f'>][]
}

// Coordinates are millimetres, delta-coded independently for x, y and z.
// Faces use vertex deltas followed by an absolute palette index per triangle.
export function decodePack(pack: ModelPack, bytes: Uint8Array) {
  let offset = 0
  function delta() {
    let n = 0
    for (let shift = 0; shift <= 28 && offset < bytes.length; shift += 7) {
      const b = bytes[offset++]
      n |= (b & 127) << shift
      if (b < 128) return (n >>> 1) ^ -(n & 1)
    }
    throw new Error('Invalid model data in ' + pack.url)
  }
  const meshes = new Map<string, Mesh>()
  for (const [name, positions, faces, metadata] of pack.entries) {
    const p = new Array<number>(positions)
    const f = new Array<number>(faces)
    const xyz = [0, 0, 0]
    for (let i = 0; i < positions; i++) p[i] = (xyz[i % 3] += delta()) / 1000
    let vertex = 0
    for (let i = 0; i < faces; i++) f[i] = i % 4 === 3 ? delta() : (vertex += delta())
    meshes.set(name, { ...metadata, p, f })
  }
  if (offset !== bytes.length) throw new Error('Unexpected model data in ' + pack.url)
  return meshes
}

export function createModelPacks(packs: ModelPack[]) {
  const models: Record<string, Mesh> = {}
  const landmarkSources: Record<string, Mesh> = {}
  const loaders = packs.map(pack => {
    let loaded: Map<string, Mesh> | undefined
    let pending: Promise<Map<string, Mesh>> | undefined
    let users = 0
    // Scene registries copy references during module initialisation. Keep each
    // reference stable across rides while freeing the large buffers on disposal.
    for (const [name, , , metadata] of pack.entries) {
      function mesh() {
        const value = loaded?.get(name)
        if (!value) throw new Error('Model not loaded: ' + name)
        return value
      }
      const target = pack.landmarks ? landmarkSources : models
      target[name] = { ...metadata, get p() { return mesh().p }, get f() { return mesh().f } }
    }
    async function load() {
      const response = await fetch(pack.url)
      if (!response.ok) throw new Error('Failed to fetch ' + pack.url)
      const bytes = new Uint8Array(await response.arrayBuffer())
      return decodePack(pack, bytes)
    }
    return {
      pack,
      async acquire() {
        users++
        const request = pending ??= load()
        try {
          const meshes = await request
          if (pending === request) loaded = meshes
        } catch (error) {
          if (pending === request) pending = undefined
          throw error
        }
      },
      release() {
        if (--users === 0) {
          loaded = undefined
          pending = undefined
        }
      },
    }
  })
  async function prepareModels(world?: string, scenic = false) {
    const selected = loaders.filter(({ pack }) => !pack.worlds ||
      (world ? pack.worlds.includes(world) || pack.worlds.includes('*') : scenic && pack.scenic))
    let released = false
    function release() {
      if (released) return
      released = true
      for (const loader of selected) loader.release()
    }
    try {
      await Promise.all(selected.map(loader => loader.acquire()))
      return release
    } catch (error) {
      release()
      throw error
    }
  }
  return { models, landmarkSources, prepareModels }
}
