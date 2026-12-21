import type { RoutePoint } from './src/engine'
import type { RoutePlugin } from './contracts'
import type { ControllerFactory } from './src/v2-scene/controller'
import type { WorldV2Build, WorldV2Options } from './renderer'

export * from './src/engine'
export type { WorldLoading, WorldV2Build, WorldV2DevProbe, WorldV2Options } from './renderer'
export type { RoutePlugin } from './contracts'
export type { ControllerContext, ControllerFactory, SceneController } from './src/v2-scene/controller'

export interface RouteConfig {
  mode: 'route'
  points: readonly RoutePoint[]
  options: WorldV2Options
  plugin: RoutePlugin
}

export interface CustomConfig {
  mode: 'custom'
  points: readonly RoutePoint[]
  options: WorldV2Options & { controller: ControllerFactory }
}

/** Mount one scene and release its model buffers with its handle. */
export async function createEngine(stage: HTMLElement, config: RouteConfig | CustomConfig): Promise<WorldV2Build> {
  const [renderer, { prepareModels }] = await Promise.all([import('./renderer'), import('./content')])
  const release = await prepareModels()
  try {
    const result = renderer.buildWorldV2(stage, config.points, config.options, config.mode === 'route' ? config.plugin : undefined)
    const dispose = result.handle.dispose.bind(result.handle)
    result.handle.dispose = () => {
      try { dispose() } finally { release() }
    }
    return result
  } catch (error) {
    release()
    throw error
  }
}
