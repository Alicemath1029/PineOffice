import assert from 'node:assert/strict'
import { test } from 'node:test'
import { observeFloors } from '../../apps/web/src/lodge/feed.js'
import { defaultRoom } from '../../packages/shared/room.js'
import type { LodgePerson, LodgeRoom } from '../../packages/shared/lodge.js'
import { elevation, openings } from '../../apps/web/src/lodge/geometry.js'
import {
  floorsPerBuilding,
  roomNumber,
  roomAddress,
  type ProjectRoom,
} from '../../apps/web/src/buildings.js'

test('办公楼按可见顺序分栋，项目增加不改变已有房间地址', () => {
  const rooms: ProjectRoom[] = Array.from({ length: 105 }, (_, k) => ({
    id: 'project-' + k,
    name: '同名',
    status: k === 1 ? 'archived' : 'active',
    version: 1,
    createdAt: k,
    open: 0,
    pending: 0,
  }))
  assert.equal(roomAddress(rooms.slice(0, 1), 'project-0'), 'A 栋 · 1F')
  assert.equal(roomAddress(rooms, 'project-0'), 'A 栋 · 1F')
  assert.equal(roomAddress(rooms, 'project-1'), 'A 栋 · 2F')
  assert.equal(roomAddress(rooms, 'project-3'), 'A 栋 · 4F')
  assert.equal(roomAddress(rooms, 'project-4'), 'B 栋 · 1F')
  assert.deepEqual(roomNumber(103), { building: 'Z', floor: 4 })
  assert.equal(roomAddress(rooms, 'project-104'), 'AA 栋 · 1F')
  assert.equal(roomAddress(rooms.slice(4), 'project-4'), 'A 栋 · 1F')
  assert.equal(roomAddress(rooms.slice(4), 'project-3'), '')
})

test('横竖屏立面保留屋顶和地面，楼层点击区与项目标牌始终可见', () => {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [430, 932],
    [663, 520],
    [664, 356],
    [844, 390],
    [1024, 724],
    [1366, 768],
    [1440, 900],
    [1920, 1080],
    [2560, 1080],
  ]) {
    for (let count = 1; count <= floorsPerBuilding; count++) {
      const plan = elevation(w, h, count)
      const left = plan.x - plan.half
      assert.ok(left > 0 && left + plan.callout <= w)
      assert.ok(plan.y - plan.half * 0.218 - 24 > 0)
      assert.ok(plan.y + plan.pitch * count <= h - 48)
      assert.ok(plan.pitch >= 44 && plan.pitch - plan.front > 25)
      assert.ok(plan.callout >= plan.half * 2 + plan.plaque)
      if (plan.mobile) assert.equal(plan.callout, plan.half * 2)
      else assert.ok(plan.plaque >= 160)
    }
    assert.ok(elevation(w, h, 1).pitch > elevation(w, h, 4).pitch)
  }
})

test('推进过程按真实窗格比例裁剪邻层，到达时刚好覆盖整个画面', () => {
  for (const [w, h] of [
    [320, 568],
    [390, 844],
    [844, 390],
    [1440, 900],
    [2560, 1080],
  ]) {
    for (let count = 1; count <= floorsPerBuilding; count++) {
      const frame = elevation(w, h, count)
      const [first] = openings(frame)
      const aspect = first.width / first.height
      for (let selected = 0; selected < count; selected++) {
        let height = 0
        for (let i = 0; i <= 40; i++) {
          const windows = openings(frame, selected, i / 40)
          const focus = windows[selected]
          assert.ok(focus.height + 1e-6 >= height && focus.width > 0)
          height = focus.height
          for (const box of windows) {
            if (!box.height) continue
            assert.ok(
              box.left >= 0 &&
                box.top >= 0 &&
                box.left + box.width <= w + 1e-6 &&
                box.top + box.height <= h + 1e-6,
            )
            if (box.viewport) {
              assert.ok(Math.abs(box.viewport.width / box.viewport.height - aspect) < 1e-6)
              assert.ok(box.viewport.height + 1e-6 >= box.height)
            }
          }
          if (i === 40) {
            assert.deepEqual(
              windows.filter((box) => box.height > 0),
              [focus],
            )
            assert.equal(focus.height, h)
            assert.equal(focus.width, w)
          }
        }
      }
    }
  }
})

test('真实动作只在服务端时钟内触发一次，重连、急停、过期和未来事件都不重放', () => {
  const worker: LodgePerson = {
    id: 'bob',
    name: '小屿',
    role: '开发',
    seatKey: '01',
    bug: false,
    activity: 'coding',
    label: '开发中',
    status: 'running',
    task: '订单',
    runId: 'r',
    action: 'change',
  }
  const room: LodgeRoom = {
    id: 'proj',
    name: '商店',
    status: 'active',
    version: 1,
    createdAt: 1,
    open: 1,
    pending: 0,
    room: defaultRoom(),
    people: [],
    meeting: [],
  }
  const observe = observeFloors()
  const at = (now: number, actionAt: number, override: Partial<LodgePerson> = {}) => ({
    now,
    rooms: [{ ...room, people: [{ ...worker, actionAt, ...override }] }],
  })
  assert.equal(observe(at(1000, 915))[0].people[0].action, undefined)
  const fresh = at(1300, 1220)
  assert.equal(observe(fresh)[0].people[0].action, 'change')
  assert.equal(observe(fresh)[0].people[0].actionAt, undefined)
  assert.equal(observeFloors()(fresh)[0].people[0].action, undefined)
  for (const data of [
    at(1400, 1320, { stopped: true }),
    at(1510, 1490, { status: 'waiting' }),
    at(1650, 1660),
    at(7250, 2120),
    at(7450, 7380, { runId: undefined }),
  ]) {
    assert.equal(observe(data)[0].people[0].actionAt, undefined)
  }
  const done = at(8000, 7900, { status: 'idle', activity: 'done', action: undefined })
  assert.equal(observe(done)[0].people[0].actionAt, 7900)
  assert.equal(observe(done)[0].people[0].actionAt, undefined)
})
