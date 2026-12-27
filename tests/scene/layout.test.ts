import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, openFloor, step, localToWorld } from '../../apps/web/src/scene/layout.js'
import { Lens, walk } from '../../apps/web/src/scene/camera.js'
import { employee } from '../../apps/web/src/scene/people.js'
import { disposeTree, v } from '../../apps/web/src/scene/shapes.js'
import type { ScenePerson } from '../../apps/web/src/scene/types.js'

test('1 到 6 张工位均可巡视，桌椅和墙体阻挡相机，长帧不能越过障碍物', () => {
  for (let n = 1; n <= 6; n++) {
    const office = layout(n),
      lens = new Lens(office)
    assert.equal(office.seats.length, n)
    assert.ok(openFloor(office, lens.pose.x, lens.pose.z))
    for (const s of office.seats) {
      const middle = localToWorld(s, 0, -0.718)
      assert.ok(!openFloor(office, middle.x, middle.z))
      assert.ok(!openFloor(office, s.x, s.z))
      const approach = localToWorld(s, 0, 1)
      assert.ok(openFloor(office, approach.x, approach.z))
    }
    step(office, lens.pose, 0, -14)
    assert.ok(openFloor(office, lens.pose.x, lens.pose.z))
    if (n === 3) assert.ok(lens.pose.z > -0.1)
    step(office, lens.pose, 17, 0)
    assert.ok(lens.pose.x < office.halfWidth - 0.22)
  }
})

test('巡视进入特写再退出，原位与旋转角度始终保留', () => {
  const office = layout(3),
    lens = new Lens(office)
  lens.resize(1026, 820)
  assert.ok(walk(office, lens.pose, new Set(['ArrowLeft', 'KeyW']), { x: 0, y: 0 }, 0.075))
  const saved = { ...lens.pose }
  const eye = lens.firstPerson().matrixWorld.clone()
  lens.desk(office.seats[2])
  lens.overview()
  lens.zoom(1000)
  assert.ok(lens.ortho.zoom < 3)
  lens.zoom(0.01)
  assert.equal(lens.ortho.zoom, 1)
  assert.deepEqual(lens.pose, saved)
  assert.ok(eye.equals(lens.firstPerson().matrixWorld))
})

test('360 像素到桌面总览可同时看见全部员工和各自标签锚点', () => {
  for (let n = 3; n <= 6; n++) {
    const office = layout(n),
      lens = new Lens(office)
    for (const [w, h] of [
      [360, 360],
      [1026, 820],
      [1440, 900],
      [1544, 728],
    ]) {
      lens.resize(w, h)
      const camera = lens.overview()
      for (const seat of office.seats) {
        const label = localToWorld(seat, 0, -0.421)
        for (const p of [v(seat.x, 1.22, seat.z), v(label.x, 2.075, label.z)]) {
          p.project(camera)
          assert.ok(
            Math.abs(p.x) < 0.92 && Math.abs(p.y) < 0.94 && Math.abs(p.z) < 1,
            JSON.stringify({ w, h, n, seat, p }),
          )
        }
      }
    }
  }
})

test('六名员工的举手、递交、停机与转身姿态均保持有效变换', () => {
  const phases: ScenePerson['status'][] = ['idle', 'running', 'waiting', 'review', 'error', 'queued']
  for (let i = 0; i < 6; i++) {
    const rig = employee(i)
    for (let frame = 0; frame < 180; frame++) {
      rig.update(frame / 30, phases[Math.floor(frame / 30)], Math.sin(frame * 0.2), frame % 32 === 0)
      rig.group.updateMatrixWorld()
      rig.group.traverse((object) => assert.ok(object.matrixWorld.elements.every(Number.isFinite)))
    }
    disposeTree(rig.group)
    assert.equal(rig.group.children.length, 0)
  }
})

test('横向与竖向布局中的每位员工都能从入口步行到达', () => {
  for (const tall of [true, false])
    for (const count of [3, 4, 5, 6]) {
      const office = layout(count, tall),
        lens = new Lens(office)
      const { x: ox, z: oz } = lens.pose
      const seen = new Set<number>()
      const pending = [[0, 0]]
      const step = 0.09
      const goals = office.seats.map((s) => localToWorld(s, 0, 1))
      while (pending.length && goals.length) {
        const [i, j] = pending.pop()!
        const key = i * 1000 + j
        if (seen.has(key)) continue
        seen.add(key)
        const x = ox + i * step,
          z = oz + j * step
        if (!openFloor(office, x, z)) continue
        for (let k = goals.length - 1; k >= 0; k--) {
          if (Math.hypot(goals[k].x - x, goals[k].z - z) < 0.13) goals.splice(k, 1)
        }
        pending.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1])
      }
      assert.equal(goals.length, 0, JSON.stringify({ tall, count, goals }))
    }
})
