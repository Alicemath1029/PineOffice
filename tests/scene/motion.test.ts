import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canArrange, defaultRoom, roomSchema } from '../../packages/shared/room.js'
import { layout, openFloor } from '../../packages/shared/floorplan.js'
import { routes } from '../../packages/shared/walking.js'
import { motion } from '../../apps/web/src/scene/motion.js'
import { studioLighting } from '../../apps/web/src/scene/lighting.js'

test('家具不能覆盖工位、走道或另一件家具，室内碰撞与摆放使用相同坐标', () => {
  const room = defaultRoom()
  const lamp = { kind: 'lamp' as const, x: 6, z: 1 }
  assert.equal(canArrange({ ...room, items: [lamp] }, 3), true)
  assert.equal(canArrange({ ...room, items: [lamp, lamp] }, 3), false)
  assert.equal(canArrange({ ...room, items: [{ ...lamp, x: 9, z: 5 }] }, 3), false)
  assert.equal(roomSchema.safeParse({ ...room, items: [{ ...lamp, z: 21 }] }).success, false)
  for (const tall of [false, true]) {
    const plan = layout(3, tall, { ...room, items: [lamp] })
    const { x, z } = plan.furniture[0]
    assert.equal(openFloor(plan, x, z), false)
  }
})

test('旧装修原位与通路优先，按需回退上一版错落桌位或直排工位', () => {
  for (const [x, z, expected] of [
    [6, 1, 'studio'],
    [8, 2, 'studio'],
    [12, 9, 'staggered'],
    [9, 2, 'straight'],
  ] as const) {
    const room = { ...defaultRoom(), version: 3, items: [{ kind: 'lamp' as const, x, z }] }
    const copy = structuredClone(room)
    assert.ok(canArrange(room, 3))
    const plan = layout(3, false, room)
    assert.equal(plan.studio, expected === 'studio')
    assert.equal(
      plan.seats.every((s) => s.yaw === 0),
      expected === 'straight',
    )
    assert.equal(plan.furniture[0].snapped, false)
    const route = routes(plan)
    assert.ok(plan.seats.every((_, i) => route(i).length > 0))
    assert.deepEqual(room, copy)
  }
})

test('会议在横竖两种布局中可达，角色错身进入休息区，再返回各自工位', () => {
  for (const tall of [false, true])
    for (let n = 1; n <= 6; n++) {
      const plan = layout(n, tall)
      const route = routes(plan)
      for (let index = 0; index < n; index++) {
        const points = route(index)
        assert.ok(points.length >= 3)
        for (const p of points.slice(1)) assert.ok(openFloor(plan, p.x, p.z, 0.228))
      }
      const crew = motion(plan)
      let gap = Infinity
      for (let i = 0; i < 900; i++) {
        for (const actor of crew) actor.advance(i / 30, 1 / 30, i < 450, false)
        for (let j = 1; j < n; j++)
          for (let k = 0; k < j; k++) {
            const a = crew[j].position,
              b = crew[k].position
            gap = Math.min(gap, Math.hypot(a.x - b.x, a.z - b.z))
          }
        if (i === 440) assert.ok(crew.every((a) => a.pose.meeting && a.pose.rise === 1))
      }
      assert.ok(gap > 0.53, JSON.stringify({ tall, n, gap }))
      for (const [i, agent] of crew.entries()) {
        assert.equal(agent.pose.rise, 0)
        assert.equal(agent.position.x, plan.seats[i].x)
        assert.equal(agent.position.z, plan.seats[i].z)
      }
    }
})

test('送咖啡有起身、走路、饮用与归位阶段，减少动效可独立生效', () => {
  const [p] = motion(layout(3))
  p.breakTime()
  let drinking = false,
    walking = false
  for (let i = 0; i < 500; i++) {
    p.advance(i / 30, 1 / 30, false, false)
    drinking ||= p.pose.drink > 0.98
    walking ||= p.pose.stride > 0.94
  }
  assert.ok(walking && drinking)
  assert.equal(p.pose.rise, 0)
  assert.equal(p.advance(17, 1 / 30, true, true), false)
  assert.equal(p.pose.meeting, true)
  assert.equal(p.advance(18, 1 / 30, false, true), false)
  assert.equal(p.pose.rise, 0)
})

test('预览光照按本地时段切换，三次后恢复项目时间模式', () => {
  assert.equal(studioLighting('local', 'local', 0).time, 'night')
  assert.equal(studioLighting('local', 'local', 18).time, 'sunset')
  assert.equal(studioLighting('local', 'local', 10).time, 'day')
  for (const saved of ['local', 'night', 'sunset', 'day'] as const) {
    for (const hour of [0, 6, 8, 17, 20]) {
      const first = studioLighting(saved, saved, hour)
      const second = studioLighting(saved, first.next, hour)
      const third = studioLighting(saved, second.next, hour)
      assert.equal(new Set([first.time, second.time, third.time]).size, 3)
      assert.equal(third.next, saved)
    }
  }
})

test('旧装修在竖屏吸附后仍有通路，八件家具不会把员工困在工位', () => {
  const arrangements = [
    [
      ['plant', 5, 11],
      ['plant', 15, 17],
      ['plant', 8, 3],
      ['coffee', 7, 9],
      ['plant', 4, 19],
      ['lamp', 12, 9],
      ['coffee', 10, 2],
      ['plant', 18, 9],
    ],
    [
      ['lamp', 4, 14],
      ['lamp', 14, 18],
      ['shelf', 6, 3],
      ['shelf', 13, 10],
      ['shelf', 18, 9],
      ['lamp', 16, 15],
      ['shelf', 11, 10],
      ['plant', 6, 10],
    ],
  ] as const
  for (const saved of arrangements) {
    const room = { ...defaultRoom(), version: 7, items: saved.map(([kind, x, z]) => ({ kind, x, z })) }
    const original = structuredClone(room)
    assert.ok(canArrange(room, 3))
    const tall = layout(3, true, room)
    assert.ok(tall.seats.every((s) => s.yaw === 0))
    assert.equal(tall.furniture.length, 8)
    const route = routes(tall)
    assert.ok(tall.seats.every((_, i) => route(i).length > 0))
    assert.deepEqual(room, original)
  }
})
