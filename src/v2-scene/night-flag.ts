// S5: the one switch for the night's shader and scene terms (?w3dnight=off with the dev hooks on = today's v2, byte for byte)
import { engineDebug } from '../engine/debug'
export function nightOff(): boolean {
  return engineDebug().nightOff
}
