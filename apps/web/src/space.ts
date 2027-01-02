import {
  areaSize,
  primarySeats,
  type ProjectSpace,
  type SpaceSlot,
} from '../../../packages/shared/space.js'
import type { Room } from '../../../packages/shared/room.js'
import type { ScenePerson } from './scene/types.js'

// Only remember an area number for the lifetime of this tab. A fresh
// snapshot always determines whether that area is still available.
const lastArea = new Map<string, number>()
export function rememberArea(id: string, area: number) {
  lastArea.set(id, area)
}
export const areaLetter = (area: number) => String.fromCharCode(65 + area)
export const areaName = (area: number) =>
  area === 0 ? '主区' : area === 1 ? '协作区' : '协作区 ' + areaLetter(area)
export const slotName = (slot?: SpaceSlot) =>
  slot?.present ? areaLetter(slot.area) + String(slot.index + 1).padStart(2, '0') : '未在场'

export function areas(space?: ProjectSpace) {
  const open = new Set([0])
  for (const slot of space?.slots ?? []) if (slot.present || slot.heldUntil !== null) open.add(slot.area)
  return Array.from(open).sort((a, b) => a - b)
}

export function currentArea(id: string, space?: ProjectSpace, preferred = lastArea.get(id)) {
  if (preferred !== undefined && areas(space).includes(preferred)) return preferred
  return space?.slots.find((s) => s.present)?.area ?? 0
}

export function areaDecor(room: Room, space?: ProjectSpace, area = 0): Room {
  if (!area) return room
  // Historic six-seat furniture was validated for a different floor plan.
  return { ...room, items: space?.dynamic ? room.items : [], rug: room.rug === 'clay' ? 'sage' : 'clay' }
}

export function areaPeople<T extends ScenePerson>(people: T[], space?: ProjectSpace, area = 0) {
  if (!space) return people
  const ids = new Set(space.slots.filter((s) => s.area === area && s.present).map((s) => s.employeeId))
  return people.filter((p) => ids.has(p.id))
}

// A vacancy is a renderer-only placeholder, never an employee, label or
// monitor history. Keep anchor indices stable even when just A03 returns.
export function stationsFor(people: ScenePerson[], space?: ProjectSpace, area = 0): ScenePerson[] {
  if (!space) return people
  const capacity = area ? areaSize : primarySeats(space, people.length)
  const slots = space.slots.filter((s) => s.area === area)
  return Array.from({ length: capacity }, (_, index) => {
    const seat = slots.find((s) => s.index === index && s.present)
    const person = seat && people.find((p) => p.id === seat.employeeId)
    if (person) return person
    const held = slots.some((s) => s.index === index && s.heldUntil !== null)
    return {
      vacancy: (index === 0 && !area) || held ? 'desk' : 'hidden',
      id: 'vacant-' + index,
      seatKey: String(index + 1),
      name: '共享桌',
      role: '',
      status: 'idle',
      task: '',
      bug: false,
      stopped: true,
    }
  })
}

export function occupied(people: readonly ScenePerson[]) {
  const active = people.flatMap((p, i) => (p.vacancy ? [] : [i]))
  if (active.length) return active
  const desk = people.findIndex((p) => p.vacancy === 'desk')
  return desk >= 0 ? [desk] : []
}
