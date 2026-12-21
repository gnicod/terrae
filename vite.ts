import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Plugin } from 'vite'
import type { Mesh, ModelPack } from './src/content/model-packs'

export function encodePack(models: Record<string, Mesh>) {
  const entries: ModelPack['entries'] = []
  const bytes: number[] = []
  function delta(value: number) {
    if ((value | 0) !== value) throw new Error('Model delta out of range')
    let n = ((value << 1) ^ (value >> 31)) >>> 0
    while (n >= 128) {
      bytes.push((n & 127) | 128)
      n >>>= 7
    }
    bytes.push(n)
  }
  for (const [name, { p, f, ...metadata }] of Object.entries(models)) {
    entries.push([name, p.length, f.length, metadata])
    const xyz = [0, 0, 0]
    for (let i = 0; i < p.length; i++) {
      const mm = Math.round(p[i] * 1000)
      if (mm / 1000 !== p[i]) throw new Error('Submillimetre vertex in ' + name)
      delta(mm - xyz[i % 3])
      xyz[i % 3] = mm
    }
    let vertex = 0
    for (let i = 0; i < f.length; i++) {
      if (i % 4 === 3) delta(f[i])
      else {
        delta(f[i] - vertex)
        vertex = f[i]
      }
    }
  }
  return { entries, source: Uint8Array.from(bytes) }
}

export function terraeModels(): Plugin {
  return modelPlugin('terrae', 'model-library', (read, emit) => {
    emit('common', read('ride-models'))
  })
}

type ReadModels = (file: string) => Record<string, Mesh>
type EmitModels = (name: string, models: Record<string, Mesh>, options?: Partial<ModelPack>) => void

export function modelPlugin(pkg: string, library: string, build: (read: ReadModels, emit: EmitModels) => void): Plugin {
  return {
    name: pkg + '-models',
    apply: 'build',
    enforce: 'pre',
    load(id) {
      if (!id.endsWith('/src/shared-scene/' + library + '.ts')) return
      const packs: string[] = []
      const read = (file: string): Record<string, Mesh> => {
        const path = join(dirname(id), file + '.json')
        this.addWatchFile(path)
        return JSON.parse(readFileSync(path, 'utf8'))
      }
      const emit = (name: string, models: Record<string, Mesh>, options: Partial<ModelPack> = {}) => {
        const { entries, source } = encodePack(models)
        const ref = this.emitFile({ type: 'asset', name: 'terrae-' + name + '.bin', source })
        packs.push('{url:import.meta.ROLLUP_FILE_URL_' + ref + ',...' + JSON.stringify({ entries, ...options }) + '}')
      }
      build(read, emit)
      const loader = pkg === 'terrae' ? '../content/model-packs' : '@terrae/engine/model-packs'
      return "import { createModelPacks } from '" + loader + "'\n" +
        'export const { models, landmarkSources, prepareModels } = createModelPacks([' + packs.join(',') + '])'
    },
  }
}
