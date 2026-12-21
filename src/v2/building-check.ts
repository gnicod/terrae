/** Run only with review hooks. Inspect each complete building before its
 * triangles join a cell, in the same frame as the drawn terrain sampler. */
export function buildingCheck(vertices: ArrayLike<number>, first: number, ground: number[]) {
  let bottom = Infinity, roof = -Infinity
  for (let i = first + 1; i < vertices.length; i += 3) {
    bottom = Math.min(bottom, vertices[i])
    roof = Math.max(roof, vertices[i])
  }
  if (!Number.isFinite(roof) || !ground.length || !ground.every(Number.isFinite)) return 'missing'
  if (bottom > Math.max(...ground) + .18) return 'floating'
  if (roof < ground[4] - .18 || roof < Math.min(...ground) - .18) return 'buried'
  return null
}
