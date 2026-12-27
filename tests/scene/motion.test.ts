import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canArrange, defaultRoom, roomSchema } from '../../packages/shared/room.js'
import { layout, openFloor } from '../../packages/shared/floorplan.js'
import { routes } from '../../packages/shared/walking.js'
import { motion } from '../../apps/web/src/scene/motion.js'
import { period } from '../../apps/web/src/scene/weather.js'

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

test('送咖啡有起身、走路、饮用与归位阶段，减少动效和本地时间可独立生效', () => {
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
  const local = { ...defaultRoom(), time: 'local' as const }
  assert.equal(period(local, 0), 'night')
  assert.equal(period(local, 18), 'sunset')
  assert.equal(period(local, 10), 'day')
})
