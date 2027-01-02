import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Group, Mesh, MeshBasicMaterial, PlaneGeometry, Vector3 } from 'three'
import { CameraMove, followVisitor } from '../../apps/web/src/scene/transition.js'
import { layout, localToWorld } from '../../apps/web/src/scene/layout.js'
import { Lens, deskDistance } from '../../apps/web/src/scene/camera.js'
import { picking } from '../../apps/web/src/scene/controls.js'

for (const fps of [30, 60])
  test(`镜头 ${fps} FPS 下打断、重定向、返回和手动接管`, () => {
    const plan = layout(3)
    const lens = new Lens(plan)
    const flight = new CameraMove()
    lens.resize(1080, 760)
    assert.equal(lens.overview().rotation.y, 0)
    assert.equal(lens.hasOrbit(), false)
    lens.rotate(-0.72, 0.11)
    lens.zoom(1.25)
    lens.nudge(0.06, 0.09)
    const home = flight.frame(lens.overview(), lens.focusDistance, 0, true)
    assert.equal(flight.overviewMix, 1)
    const point = new Vector3(-0.35, 1.12, -0.6)
    const initial = point.clone().project(home)
    for (let i = 0; i < 3; i++) {
      const next = i === 0 ? home : flight.frame(lens.desk(plan.seats[i - 1]), deskDistance, 0)
      const start = point.clone().project(next)
      const mixture: number = flight.overviewMix
      flight.begin(next)
      const target = lens.desk(plan.seats[i])
      const first = flight.frame(target, deskDistance, 0)
      assert.ok(point.clone().project(first).distanceTo(start) < 1e-10)
      assert.equal(flight.overviewMix, mixture)
      for (let j = 0; j < fps / 4; j++) {
        const c = flight.frame(target, deskDistance, 1 / fps)
        assert.ok(flight.active)
        assert.ok(point.clone().project(c).unproject(c).distanceTo(point) < 1e-10)
        for (const [distance, clip] of [
          [c.near, -1],
          [c.far, 1],
        ]) {
          const z = new Vector3(0, 0, -distance).applyMatrix4(c.projectionMatrix).z
          assert.ok(Math.abs(z - clip) < 1e-10)
        }
      }
    }
    const destination = lens.desk(plan.seats[2])
    const settled = flight.frame(destination, deskDistance, 0.4)
    assert.equal(settled, destination)
    assert.equal(flight.active, false)
    assert.equal(flight.overviewMix, 0)
    flight.begin(settled)
    let returned: ReturnType<CameraMove['frame']> = settled
    for (let j = 0; j < fps * 0.64; j++)
      returned = flight.frame(lens.overview(), lens.focusDistance, 1 / fps, true)
    assert.equal(returned, home)
    assert.equal(flight.overviewMix, 1)
    assert.ok(point.clone().project(returned).equals(initial))
    flight.begin(returned)
    flight.frame(destination, deskDistance, 1 / fps)
    flight.cancel()
    lens.rotateDesk(0.62, 0.12)
    assert.equal(flight.frame(destination, deskDistance, 1 / fps), destination)
    assert.equal(flight.overviewMix, 0)
    assert.ok(lens.deskChanged())
  })

test('移轴透视总览转向对侧工位时保持水平，中途返回保留屏幕位置和窗景进度', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  lens.resize(1440, 900)
  lens.rotate(-2.96, 0.19)
  lens.zoom(1.2)
  lens.nudge(0.09, -0.04)
  const flight = new CameraMove()
  const home = flight.frame(lens.overview(), lens.focusDistance, 0, true)
  assert.equal(home.projectionMatrix.elements[15], 0)
  const seat = plan.seats[2]
  const desk = lens.desk(seat)
  const corners = [-0.55, 0.55].map((x) => {
    const p = localToWorld(seat, x, -0.826)
    return new Vector3(p.x, 1.51, p.z)
  })
  flight.begin(home)
  const first = flight.frame(desk, deskDistance, 0)
  for (const p of corners) assert.ok(p.clone().project(first).distanceTo(p.clone().project(home)) < 1e-9)
  const middle = flight.frame(desk, deskDistance, 0.31)
  assert.ok(Math.abs(middle.matrixWorld.elements[1]) < 1e-10)
  assert.ok(middle.rotation.y < home.rotation.y)
  const progress = flight.overviewMix
  assert.ok(progress > 0 && progress < 1)
  const projected = corners.map((p) => p.clone().project(middle))
  flight.begin(middle)
  const redirect = flight.frame(home, lens.focusDistance, 0, true)
  assert.equal(flight.overviewMix, progress)
  corners.forEach((p, i) => assert.ok(p.clone().project(redirect).distanceTo(projected[i]) < 1e-9))
  const before = flight.frame(home, lens.focusDistance, 0.62 - 1e-6, true)
  for (const p of corners) assert.ok(p.clone().project(before).distanceTo(p.clone().project(home)) < 1e-9)
  assert.equal(flight.frame(home, lens.focusDistance, 1e-5, true), home)
  assert.equal(flight.overviewMix, 1)
  flight.frame(lens.firstPerson(), 2, 0, false)
  assert.equal(flight.overviewMix, 0)
})

test('竖屏最大缩放下，移轴和俯角变化不让同一焦点在画面中上下漂移', () => {
  const plan = layout(3, true)
  const lens = new Lens(plan)
  lens.resize(390, 844)
  lens.zoom(2.6)
  const flight = new CameraMove()
  const home = flight.frame(lens.overview(), lens.focusDistance, 0, true)
  const depth = new Vector3(0, 0, -lens.focusDistance).applyMatrix4(home.projectionMatrix).z
  const anchor = new Vector3(0, 0, depth).unproject(home)
  // Aim the desk camera at exactly the same visible point, with a different
  // angle, scale and no lens shift. It must stay centred at every frame.
  const desk = lens.desk(plan.seats[1])
  desk.position.copy(anchor)
  desk.translateZ(deskDistance)
  desk.updateMatrixWorld()
  flight.begin(home)
  for (let i = 0; i < 38; i++) {
    const frame = flight.frame(desk, deskDistance, 1 / 60)
    const p = anchor.clone().project(frame)
    assert.ok(Math.hypot(p.x, p.y) < 1e-9)
  }
})

test('横竖屏整屋斜视从工位返回时，最后一帧保留正交取景偏移', () => {
  for (const [width, height] of [
    [1366, 566],
    [390, 844],
  ]) {
    const plan = layout(3, width < height)
    const lens = new Lens(plan)
    lens.resize(width, height)
    lens.diagonal()
    lens.toggleWholeRoom()
    const flight = new CameraMove()
    const home = lens.overview()
    assert.equal(home.projectionMatrix.elements[11], 0)
    assert.equal(home.projectionMatrix.elements[15], 1)
    const desk = flight.frame(lens.desk(plan.seats[1]), deskDistance, 0)
    flight.begin(desk)
    const before = flight.frame(home, lens.focusDistance, 0.62 - 1e-6, true)
    const after = flight.frame(home, lens.focusDistance, 1e-5, true)
    assert.notEqual(before, after)
    for (const x of [-plan.halfWidth, plan.halfWidth]) {
      for (const z of [plan.front, plan.back]) {
        for (const y of [0, 4.16]) {
          const p = new Vector3(x, y, z)
          const q = p.clone().project(before)
          assert.ok(q.distanceTo(p.clone().project(after)) < 1e-9)
          assert.ok(q.unproject(before).distanceTo(p) < 1e-9)
        }
      }
    }
  }
})

test('总览、转场和工位的拾取均遵守屏幕边缘和墙体遮挡', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  lens.resize(1366, 566)
  lens.diagonal()
  lens.nudge(0.08, -0.04)
  const flight = new CameraMove()
  const home = flight.frame(lens.overview(), lens.focusDistance, 0, true)
  flight.begin(home)
  const desk = lens.desk(plan.seats[1])
  const middle = flight.frame(desk, deskDistance, 0.31)
  // An isolated screen and wall exercise the production raycaster without
  // rendering the station's canvas textures.
  const panel = new Mesh(new PlaneGeometry(1.1, 0.57), new MeshBasicMaterial())
  const station = {
    group: new Group(),
    seat: plan.seats[1],
    person: { group: new Group(), chair: new Group() },
    frame: new Mesh(),
    display: { panel },
    objects: { bugs: [] },
  }
  const wall = new Group()
  const blocker = new Mesh(new PlaneGeometry(2, 1))
  wall.add(blocker)
  const pick = picking([station], [wall])
  for (const [camera, depth] of [
    [home, 12],
    [home, 22],
    [middle, 8],
    [desk, 3],
  ] as const) {
    panel.position.set(1.2, 0.4, -depth).applyMatrix4(camera.matrixWorld)
    panel.quaternion.copy(camera.quaternion)
    panel.updateMatrixWorld()
    blocker.position.copy(panel.position)
    blocker.quaternion.copy(panel.quaternion)
    blocker.translateZ(0.3)
    wall.updateMatrixWorld()
    for (const side of [-1, 1]) {
      const pixel = (x: number) => {
        const p = panel.localToWorld(new Vector3(side * x, 0, 0)).project(camera)
        return pick(camera, camera === home ? 'overview' : 'desk', p.x, p.y)
      }
      wall.visible = false
      assert.equal(pixel(0.54)?.kind, 'screen')
      assert.equal(pixel(0.56), undefined)
      wall.visible = true
      assert.equal(pixel(0.54), undefined)
    }
  }
})

test('滚轮缩放在整个过渡中锁定指针位置，反向滚动回到原点', () => {
  const lens = new Lens(layout(3))
  lens.resize(1180, 720)
  const x = -0.293,
    y = 0.215
  const pixel = new Vector3(2 * x, -2 * y, 0)
  const anchor = pixel.clone().unproject(lens.overview())
  const wheel = (factor: number) => lens.adjust(false, 0.135, () => lens.zoom(factor, x, y))
  const check = () => {
    const p = anchor.clone().project(lens.overview())
    assert.ok(Math.hypot(p.x - pixel.x, p.y - pixel.y) < 1e-10)
  }
  wheel(1.42)
  lens.advanceAdjustment(0.032)
  assert.ok(lens.overviewZoom > 1 && lens.overviewZoom < 1.42)
  check()
  wheel(1.5)
  for (let i = 0; i < 9; i++) {
    lens.advanceAdjustment(1 / 60)
    check()
  }
  assert.ok(Math.abs(lens.overviewZoom - 2.13) < 1e-10)
  wheel(0.2)
  for (let i = 0; i < 9; i++) {
    lens.advanceAdjustment(1 / 60)
    check()
  }
  assert.equal(lens.hasOrbit(), false)
})

test('连续转动不丢步，手动拖动从当前角度接管，减少动态时立即完成', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  lens.resize(1080, 840)
  const yaw = () => lens.desk(plan.seats[1]).rotation.y
  const start = yaw()
  for (let i = 0; i < 3; i++) {
    lens.adjust(true, 0.24, () => lens.rotateDesk(Math.PI / 6))
    lens.advanceAdjustment(1 / 60)
  }
  lens.advanceAdjustment(0.24)
  assert.ok(Math.abs(yaw() - start - Math.PI / 2) < 1e-9)
  lens.adjust(true, 0.34, () => lens.resetDesk())
  lens.advanceAdjustment(0.04)
  const current = yaw()
  lens.stopAdjustment()
  lens.rotateDesk(0.14)
  assert.equal(lens.advanceAdjustment(1), false)
  assert.ok(Math.abs(yaw() - current - 0.14) < 1e-9)
  lens.adjust(true, 0, () => lens.resetDesk())
  assert.equal(lens.advanceAdjustment(0), false)
  assert.equal(yaw(), start)
})

test('切换工位途中抬高镜头，跟随起身与落座时保留用户的角度和缩放', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  const visit = new CameraMove()
  lens.resize(1080, 840)
  const start = visit.frame(lens.desk(plan.seats[0]), deskDistance, 0)
  const startY = start.position.y
  visit.begin(start, true)
  const seat = plan.seats[2]
  const next = lens.desk(seat)
  const middle = visit.frame(next, deskDistance, 0.28)
  assert.ok(middle.position.y > startY + 0.5)
  assert.ok(middle.projectionMatrix.elements[5] < next.projectionMatrix.elements[5])
  assert.equal(visit.frame(next, deskDistance, 0.38), next)
  lens.rotateDesk(0.23, -0.12)
  lens.deskZoom = 1.16
  const before = lens.desk(seat).clone()
  for (const point of [
    { x: 0.7, z: 1.5 },
    { x: 0.36, z: 1.81 },
  ]) {
    const shot = lens.desk(seat)
    const distance = followVisitor(shot, seat, point, 1)
    assert.ok(distance > deskDistance)
    assert.ok(shot.quaternion.equals(before.quaternion))
    const p = new Vector3(point.x, 0.987, point.z).project(shot)
    assert.ok(Math.hypot(p.x, p.y) < 1e-8)
  }
  assert.equal(followVisitor(lens.desk(seat), seat, seat, 0), deskDistance)
  assert.ok(next.matrixWorld.equals(before.matrixWorld))
  assert.equal(next.zoom, before.zoom)
})
