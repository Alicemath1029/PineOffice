import type { Lobby } from '../../../packages/shared/index.js'

export type ProjectRoom = Lobby['workspaces'][number]
export const floorsPerBuilding = 4

// Floor numbers follow the server's stable project order, never search order.
// Only visible projects participate. A scoped account cannot infer other tenants.
export function roomNumber(index: number) {
  let building = ''
  for (let n = Math.floor(index / floorsPerBuilding) + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    building = String.fromCharCode(65 + ((n - 1) % 26)) + building
  }
  return { building, floor: (index % floorsPerBuilding) + 1 }
}
export function roomAddress(rooms: ProjectRoom[], id: string) {
  return addressAt(rooms.findIndex((r) => r.id === id))
}
export function addressAt(index: number) {
  if (index < 0) return ''
  const { building, floor } = roomNumber(index)
  return building + ' 栋 · ' + floor + 'F'
}
