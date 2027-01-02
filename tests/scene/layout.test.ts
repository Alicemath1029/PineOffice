import { test } from 'node:test'
import assert from 'node:assert/strict'
import { layout, openFloor, step, localToWorld, portraitLayout } from '../../apps/web/src/scene/layout.js'
import { Lens, walk } from '../../apps/web/src/scene/camera.js'
import { employee } from '../../apps/web/src/scene/people.js'
import { disposeTree, v } from '../../apps/web/src/scene/shapes.js'
import type { ScenePerson } from '../../apps/web/src/scene/types.js'
import { canArrange, defaultRoom } from '../../packages/shared/room.js'
import { routes } from '../../packages/shared/walking.js'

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
    if (n === 3) {
      const gap = lens.pose.z - office.seats[1].z
      assert.ok(gap > 0.5 && gap < 0.7, '前进时应停在窗边座椅的碰撞范围外')
    }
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
  assert.ok(lens.overviewZoom < 3)
  lens.zoom(0.01)
  assert.equal(lens.overviewZoom, 1)
  assert.deepEqual(lens.pose, saved)
  assert.ok(eye.equals(lens.firstPerson().matrixWorld))
})

test('二至四人房每张桌面均可近看，人物与显示器分居两侧，竖屏保留完整显示器', () => {
  for (const count of [2, 3, 4]) {
    for (const [width, height] of [
      [390, 844],
      [820, 1090],
      [1440, 900],
    ]) {
      const office = layout(count, portraitLayout(count, width, height))
      const lens = new Lens(office)
      lens.resize(width, height)
      if (count === 3 && office.studio) {
        assert.equal(openFloor(office, -4.96, -1.86), false)
        assert.equal(openFloor(office, 4.976, -1.4), false)
      }
      for (const seat of office.seats) {
        const camera = lens.desk(seat)
        const face = v(seat.x, 1.35, seat.z).project(camera)
        const monitor = localToWorld(seat, 0, -0.826)
        const screen = v(monitor.x, 1.206, monitor.z).project(camera)
        assert.ok(face.x * screen.x < 0)
        assert.ok(Math.abs(face.x) < 0.65 && Math.abs(face.y) < 0.5)
        for (const dx of [-0.55, 0.55]) {
          const edge = localToWorld(seat, dx, -0.826)
          for (const y of [0.92, 1.49]) {
            const corner = v(edge.x, y, edge.z).project(camera)
            assert.ok(Math.abs(corner.x) < 0.93 && Math.abs(corner.y) < 0.7 && Math.abs(corner.z) < 1)
          }
        }
      }
    }
  }
})

test('360 像素到桌面总览可同时看见全部员工和各自标签锚点', () => {
  for (let n = 2; n <= 6; n++) {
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

test('二人和四人房横屏中央走道在工位之间可供两人并行', () => {
  for (const count of [2, 4]) {
    const plan = layout(count)
    const depths = plan.seats.map((s) => s.z)
    for (let z = Math.min(...depths) - 1; z <= Math.max(...depths) + 1; z += 0.09) {
      assert.ok(openFloor(plan, 0, z, 2 * 0.23), JSON.stringify({ count, z }))
    }
  }
})

test('四人房部分成员开会时，集合位置与留在桌前的同事错开，姓名牌留在画面内', () => {
  for (const [width, height] of [
    [1366, 566],
    [1440, 900],
    [390, 844],
    [320, 640],
  ]) {
    const plan = layout(4, portraitLayout(4, width, height))
    const lens = new Lens(plan)
    lens.resize(width, height)
    const route = routes(plan)
    const camera = lens.overview()
    const gathering = plan.seats.map((_, i) => route(i).at(-1)!)
    for (const [i, point] of gathering.entries()) {
      const label = v(point.x, 2.075, point.z).project(camera)
      assert.ok(((1 - Math.abs(label.x)) * width) / 2 >= Math.min(62, width * 0.113))
      const head = v(point.x, 1.72, point.z).project(camera)
      for (const [j, seat] of plan.seats.entries()) {
        if (i === j) continue
        for (const other of [v(seat.x, 1.35, seat.z), v(gathering[j].x, 1.72, gathering[j].z)]) {
          other.project(camera)
          const gap = Math.hypot((head.x - other.x) * width, (head.y - other.y) * height) / 2
          assert.ok(gap > 0.48 * lens.pixelsPerUnit, JSON.stringify({ width, height, i, j, gap }))
        }
      }
    }
  }
})

test('二人和四人房的旧装修保留原网格位置，转屏后全部座位的会议路线可通行', () => {
  // These cells were valid in the original straight rows. Portrait views
  // may snap furniture, but must never rewrite the saved placements.
  for (const [count, x, z, inward] of [
    [2, 7, 9, true],
    [2, 11, 9, false],
    [4, 12, 1, true],
    [4, 6, 2, false],
  ] as const) {
    const room = defaultRoom()
    room.items = [{ kind: 'lamp', x, z }]
    const saved = structuredClone(room)
    assert.ok(canArrange(room, count))
    for (const portrait of [false, true]) {
      const plan = layout(count, portrait, room)
      assert.equal(plan.furniture.length, 1)
      if (!portrait) {
        assert.equal(plan.inward, inward)
        assert.equal(plan.furniture[0].snapped, false)
      }
      const route = routes(plan)
      for (const i of plan.seats.keys()) {
        const path = route(i)
        assert.ok(path.length >= 3)
        for (const p of path.slice(1)) assert.ok(openFloor(plan, p.x, p.z, 0.228))
      }
    }
    assert.deepEqual(room, saved)
  }
})

test('横向与竖向布局中的每位员工都能从入口步行到达', () => {
  for (const tall of [true, false])
    for (const count of [1, 2, 3, 4, 5, 6]) {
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
