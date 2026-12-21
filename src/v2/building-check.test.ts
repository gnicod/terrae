import { expect, it } from 'vitest'
import { buildingCheck } from './building-check'

it('separates adjacent buildings and checks roof and foundation in terrain coordinates', () => {
  const mesh = [0,-5,1, 0,40,1, 6,4,0, 6,9,0]
  expect(buildingCheck(mesh, 6, [1,2,2,1,1])).toBe('floating')
  expect(buildingCheck(mesh, 6, [9,9,11,11,10])).toBe('buried')
  expect(buildingCheck(mesh, 6, [3,6,6,3,5])).toBeNull()
  expect(buildingCheck(mesh, 6, [4,4,4,4,NaN])).toBe('missing')
  expect(buildingCheck(mesh, mesh.length, [3,3,3,3,3])).toBe('missing')
})
