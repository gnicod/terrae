/** ?w3dgroves=off with the dev hooks (w3ddev, or a dev build): today's lone open-ground trees and no forest skirts (F3) */
export function grovesOffIn(search: string, dev: boolean): boolean {
  const q = new URLSearchParams(search)
  return q.get('w3dgroves') === 'off' && (dev || q.has('w3ddev'))
}
