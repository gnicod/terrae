import { engineDebug } from '../engine/debug'

/** ?w3dgroves=off with the dev hooks (w3ddev, or a dev build): today's lone open-ground trees and no forest skirts (F3) */
export function grovesOff(): boolean {
  return engineDebug().grovesOff
}
