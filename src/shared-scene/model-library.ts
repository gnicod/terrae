export { default as models } from './ride-models.json'

// Vite substitutes the binary loader in release builds.
export const prepareModels: () => Promise<() => void> = async () => () => undefined
