import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  areaDecor,
  areaPeople,
  areas,
  currentArea,
  occupied,
  slotName,
  stationsFor,
} from '../../apps/web/src/space.js'
import { worldKey } from '../../apps/web/src/scene/world.js'
import type { ScenePerson } from '../../apps/web/src/scene/types.js'
import { defaultRoom } from '../../packages/shared/room.js'
import type { ProjectSpace } from '../../packages/shared/space.js'
import { layout, openFloor } from '../../packages/shared/floorplan.js'
import { motion } from '../../apps/web/src/scene/motion.js'

const room = defaultRoom()
const people: ScenePerson[] = Array.from({ length: 7 }, (_, i) => ({
  id: 'e' + i,
  name: '成员' + i,
  role: '编辑',
  seatKey: String(i + 1),
  task: '任务' + i,
  status: 'running',
  bug: false,
}))
function state(present: number[], held: number[] = []): ProjectSpace {
  return {
    dynamic: true,
    version: 4,
    slots: people.map((p, i) => ({
      employeeId: p.id,
      area: Math.floor(i / 4),
      index: i % 4,
      present: present.includes(i),
      heldUntil: held.includes(i) ? Date.now() + 1000 : null,
    })),
  }
}

test('实体按在场席位更新，未到场成员不会创建协作区，离场桌不携带上一位成员的信息', () => {
  const empty = stationsFor(people, state([]))
  assert.deepEqual(
    empty.map((p) => p.vacancy),
    ['desk', 'hidden', 'hidden', 'hidden'],
  )
  const holding = state([], [2, 5])
  assert.deepEqual(areas(holding), [0, 1])
  const side = stationsFor(people, holding, 1)
  assert.deepEqual(occupied(side), [1])
  assert.ok(side.every((p) => !p.task && !p.image && !p.runId && !p.bug && !p.appearance))
  const returned = state([2])
  const seats = stationsFor(people.toReversed(), returned)
  assert.deepEqual(areas(returned), [0])
  assert.equal(currentArea('w', returned, 1), 0)
  assert.deepEqual(occupied(seats), [2])
  assert.equal(seats[2], people[2])
  assert.equal(slotName(returned.slots[2]), 'A03')
  assert.equal(slotName(returned.slots[1]), '未在场')
  assert.deepEqual(areaPeople(people, returned), [people[2]])
  assert.deepEqual(stationsFor(people, undefined), people)
})

test('人数和人员顺序不改变建筑缓存键，项目、分区、转屏和装修相互隔离', () => {
  const key = (here: number[], area = 0, portrait = false, id = 'w') =>
    worldKey(id, stationsFor(people, state(here), area), room, portrait, area)
  const full = key([0, 1, 2, 3, 4, 5, 6])
  for (const group of [[], [0], [0, 2], [0, 1, 2], [1, 3], [0, 1, 2, 3]]) assert.equal(key(group), full)
  assert.notEqual(key([4], 1), full)
  assert.notEqual(key([4], 0, true), full)
  assert.notEqual(key([], 0, false, 'other'), full)
  const saved = { ...room, items: [{ kind: 'plant' as const, x: 7, z: 4 }] }
  assert.notEqual(key([]), worldKey('w', stationsFor(people, state([])), saved, false, 0))
  assert.deepEqual(areaDecor(saved, state([4]), 1).items, saved.items)
  assert.deepEqual(areaDecor(saved, { ...state([4]), dynamic: false }, 1).items, [])
})

test('入座路径绕开已保存家具和固定工位，座位换人不继承上一位成员的行走姿态', () => {
  for (const portrait of [false, true]) {
    const plan = layout(4, portrait, room)
    const agents = motion(plan)
    agents.forEach((agent, i) => {
      agent.arrive()
      assert.equal(agent.pose.rise, 1)
      for (let frame = 0; frame < 100; frame++) agent.advance(frame / 60, 1 / 60, false, false)
      assert.equal(agent.pose.rise, 0)
      agent.advance(2, 1, true, true)
      agent.reset()
      assert.deepEqual(agent.position, plan.seats[i])
      assert.equal(agent.pose.meeting, false)
      const free = { ...plan, obstacles: plan.obstacles.filter((o) => o.station !== i) }
      const { x, z } = plan.seats[i]
      assert.equal(openFloor(plan, x, z), false)
      assert.equal(openFloor(free, x, z), true)
    })
  }
})
