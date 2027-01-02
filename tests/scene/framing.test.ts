import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MathUtils, OrthographicCamera, PerspectiveCamera, Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout, localToWorld, lounge, portraitLayout } from '../../apps/web/src/scene/layout.js'

for (const count of [1, 2, 3, 4, 5, 6]) {
  test(`${count} 人房默认镜头正对后窗，窗台水平、窗框竖直，重置后恢复原取景`, () => {
    for (const [w, h] of [
      [1440, 900],
      [1366, 566],
      [844, 390],
      [768, 1024],
      [390, 844],
      [320, 568],
    ]) {
      const plan = layout(count, portraitLayout(count, w, h))
      const lens = new Lens(plan)
      lens.resize(w, h)
      const camera = lens.overview()
      const label = `${w}×${h}`
      assert.ok(camera instanceof PerspectiveCamera, label)
      assert.ok(Math.abs(camera.projectionMatrix.elements[9]) > 1e-8, label)
      const windowPoint = (side: number, y: number) =>
        new Vector3(side * plan.halfWidth, y, plan.back).project(camera)
      const left = windowPoint(-1, 1)
      const right = windowPoint(1, 1)
      assert.ok(Math.abs(left.y - right.y) < 1e-8, label)
      assert.ok(Math.abs(left.x + right.x) < 1e-8, label)
      assert.ok(Math.abs(left.x - windowPoint(-1, 3.4).x) < 1e-8, label)
      assert.ok(Math.abs(right.x - windowPoint(1, 3.4).x) < 1e-8, label)
      // Both front posts must lie beyond the crop, even in a panorama.
      const edge = new Vector3(plan.halfWidth, 0, plan.front).project(camera)
      assert.ok(edge.x >= 1 - 1e-8, label)
      for (const seat of plan.seats) {
        for (const y of [0, 1.66]) {
          const p = new Vector3(seat.x, y, seat.z).project(camera)
          assert.ok(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) < 1, label)
        }
      }
      const position = camera.matrixWorld.clone()
      const projection = camera.projectionMatrix.clone()
      lens.rotate(0.63, 0.2)
      lens.zoom(1.4, 0.1, -0.2)
      lens.toggleWholeRoom()
      assert.ok(lens.overview() instanceof OrthographicCamera, label)
      lens.resetView()
      const restored = lens.overview()
      assert.ok(restored.matrixWorld.equals(position), label)
      assert.ok(restored.projectionMatrix.equals(projection), label)
    }
  })
}

test('整屋取景在横屏、竖屏和不同人数下旋转，梁柱、墙角、地台始终留有外边距', () => {
  for (const [w, h] of [
    [1440, 900],
    [1366, 566],
    [900, 644],
    [844, 390],
    [390, 844],
    [320, 568],
  ]) {
    for (const count of [1, 3, 6]) {
      const plan = layout(count, portraitLayout(count, w, h))
      const lens = new Lens(plan)
      lens.resize(w, h)
      lens.toggleWholeRoom()
      for (const pitch of [0.36, MathUtils.degToRad(25), MathUtils.degToRad(27), 1.29]) {
        for (let deg = -180; deg < 180; deg += 5) {
          const last = lens.overview().rotation
          lens.rotate(MathUtils.degToRad(deg) - last.y, pitch + last.x)
          const camera = lens.overview()
          for (const x of [-(plan.halfWidth + 0.155), plan.halfWidth + 0.155])
            for (const z of [plan.back - 0.135, plan.front + 0.135])
              for (const y of [-0.048, 4.16]) {
                const p = new Vector3(x, y, z).project(camera)
                assert.ok(
                  ((1 - Math.abs(p.x)) * w) / 2 >= 7 &&
                    ((1 - Math.abs(p.y)) * h) / 2 >= 7 &&
                    Math.abs(p.z) < 1,
                  `${w}×${h}, ${count} seats, ${deg}°`,
                )
              }
        }
      }
    }
  }
})

test('常用取景保留坐姿人物的像素高度，竖屏首个标签和最后一把椅子避开操作栏', () => {
  for (const [w, h, minimum] of [
    [1440, 900, 140],
    [1366, 566, 90],
    [844, 390, 60],
    [390, 844, 110],
    [320, 640, 84],
    [320, 568, 68],
  ]) {
    const plan = layout(3, w < h)
    const lens = new Lens(plan)
    lens.resize(w, h)
    const camera = lens.overview()
    const screenY = ({ x, z }: { x: number; z: number }, y: number) =>
      ((1 - new Vector3(x, y, z).project(camera).y) * h) / 2
    for (const seat of plan.seats) {
      assert.ok(screenY(seat, 0) - screenY(seat, 1.5) >= minimum, `${w}×${h}`)
    }
    if (w < h) {
      assert.ok(screenY(localToWorld(plan.seats[0], 0, -0.421), 2.075) - 44 >= 66)
      assert.ok(screenY(localToWorld(plan.seats[2], 0, 0.35), 0) < h - (h <= 700 ? 165 : 190))
    }
  }
})

test('轻靠斜向吸附到 45°，自由角度不吸附，手动对齐仍以墙面为准', () => {
  for (const deg of [-49, -41, 36, 41, 49, 137]) {
    const lens = new Lens(layout(3))
    lens.resize(1440, 900)
    lens.rotate(MathUtils.degToRad(deg), 0.11)
    const pitch = lens.overview().rotation.x
    lens.align()
    lens.advanceAlignment(0.2, false)
    const target = deg === 36 ? deg : Math.round(deg / 45) * 45
    assert.ok(Math.abs(MathUtils.radToDeg(lens.overview().rotation.y) - target) < 1e-8)
    assert.equal(lens.overview().rotation.x, pitch)
    lens.align(true)
    lens.advanceAlignment(0, true)
    assert.ok(Math.abs(Math.sin(2 * lens.overview().rotation.y)) < 1e-8)
  }
})

test('整屋独立缩放，切回工位还原平移和比例，动画中转屏跟随最终的取景目标', () => {
  const lens = new Lens(layout(3))
  lens.resize(1440, 900)
  lens.diagonal()
  lens.zoom(1.4, 0.24, 0.12)
  const work = lens.overview().projectionMatrix.clone()
  lens.adjust(false, 0.36, () => lens.toggleWholeRoom())
  lens.advanceAdjustment(0.1)
  const phone = new Lens(layout(3, true))
  phone.resize(390, 844)
  phone.restoreRoom(lens.roomView()!)
  assert.equal(phone.wholeRoom, true)
  assert.equal(phone.overview().rotation.y, Math.PI / 4)
  assert.equal(phone.overview().rotation.x, -MathUtils.degToRad(27))
  assert.notEqual(phone.overview().rotation.x, lens.overview().rotation.x)
  assert.equal(phone.overview().zoom, 1)
  phone.rotate(MathUtils.degToRad(36))
  phone.align()
  phone.advanceAlignment(0.2, false)
  assert.equal(phone.overview().rotation.y, Math.PI / 2)
  phone.toggleWholeRoom()
  assert.equal(phone.overview().zoom, 1.4)
  lens.stopAdjustment()
  assert.equal(lens.overview().rotation.x, -MathUtils.degToRad(27))
  lens.zoom(1.9, -0.2, 0.11)
  lens.toggleWholeRoom()
  assert.ok(lens.overview().projectionMatrix.equals(work))
  lens.adjust(false, 0.36, () => lens.toggleWholeRoom())
  lens.advanceAdjustment(0.1)
  lens.adjust(false, 0.36, () => lens.resetView())
  lens.advanceAdjustment(0.4)
  assert.equal(lens.hasOrbit(), false)
  assert.equal(lens.roomView(), undefined)
})

test('固定四席按实占工位取景，空房面向共享桌，单人和双人靠近，讨论时脚部避开任务栏', () => {
  for (const [w, h] of [
    [1200, 648],
    [1440, 900],
    [1366, 566],
    [844, 390],
    [768, 1024],
    [390, 844],
    [320, 640],
    [320, 568],
  ]) {
    const plan = layout(4, portraitLayout(4, w, h))
    const snapshot = structuredClone(plan)
    const lens = new Lens(plan)
    lens.resize(w, h)
    const shot = () => {
      const camera = lens.overview()
      return [camera.matrixWorld.toArray(), camera.projectionMatrix.toArray()]
    }
    const wide = shot()
    const unit = lens.pixelsPerUnit
    lens.setOccupied([])
    const empty = shot()
    lens.setOccupied([0])
    assert.deepEqual(shot(), empty)
    const solo = lens.pixelsPerUnit
    lens.setOccupied([0, 1])
    shot()
    assert.ok(solo > lens.pixelsPerUnit * 1.1 && lens.pixelsPerUnit > unit * 1.1, `${w} × ${h}`)
    for (let i = 0; i < plan.seats.length; i++) {
      for (let j = i; j < plan.seats.length; j++) {
        const indices = i === j ? [i] : [i, j]
        const label = `${w} × ${h}: ${indices}`
        lens.setOccupied(indices)
        const camera = lens.overview()
        assert.ok(camera instanceof PerspectiveCamera && !lens.hasOrbit(), label)
        const project = ({ x, z }: { x: number; z: number }, y: number) =>
          new Vector3(x, y, z).project(camera)
        const left = { x: -plan.halfWidth, z: plan.back }
        const right = { x: plan.halfWidth, z: plan.back }
        assert.equal(project(left, 1).y, project(right, 1).y, label)
        assert.equal(project(left, 1).x, project(left, 3.2).x, label)
        for (const index of indices) {
          const seat = plan.seats[index]
          const head = project(seat, 1.92)
          const feet = project(seat, 0)
          assert.ok(Math.abs(head.x) < 0.91 && Math.abs(head.z) < 1, label)
          assert.ok(((1 - head.y) * h) / 2 > 85 && ((1 + feet.y) * h) / 2 > 85, label)
          for (const x of [-0.56, 0.56]) {
            const monitor = project(localToWorld(seat, x, -0.89), 1.55)
            assert.ok(Math.max(Math.abs(monitor.x), Math.abs(monitor.y)) < 1, label)
          }
        }
      }
    }
    lens.setOccupied([0, 1], true)
    const meeting = lens.overview()
    const bottom = h <= 540 ? 80 : w > 1050 ? 108 : h <= 700 ? 180 : 200
    for (const i of [2, 3, 4, 5]) {
      const mark = lounge(plan, i)
      const foot = new Vector3(mark.x, 0, mark.z + 0.22).project(meeting)
      assert.ok(Math.abs(foot.x) < 1 && ((1 + foot.y) * h) / 2 >= bottom, `${w} × ${h}, position ${i}`)
    }
    lens.setOccupied([1, 2, 3])
    assert.deepEqual(shot(), wide)
    assert.deepEqual(plan, snapshot)
  }
})

test('人数变化从当前帧平滑重定向，不打断手动视角、工位缩放或整屋', () => {
  for (const [w, h] of [
    [1440, 900],
    [390, 844],
  ]) {
    const plan = layout(4, w < h)
    const lens = new Lens(plan)
    lens.resize(w, h)
    const shot = () => {
      const camera = lens.overview()
      return [camera.matrixWorld.toArray(), camera.projectionMatrix.toArray()]
    }
    const wide = shot()
    lens.setOccupied([2])
    const solo = shot()
    lens.setOccupied([0, 1, 2], false, 0.45)
    assert.deepEqual(shot(), solo)
    lens.advanceAdjustment(0.15)
    const middle = shot()
    assert.notDeepEqual(middle, solo)
    assert.notDeepEqual(middle, wide)
    lens.setOccupied([2, 0], false, 0.45)
    assert.deepEqual(shot(), middle)
    lens.advanceAdjustment(0.3)
    lens.setOccupied([0, 2, 0], false, 0.45)
    lens.advanceAdjustment(0.16)
    assert.equal(lens.advanceAdjustment(0.01), false)
    assert.equal(lens.hasOrbit(), false)

    lens.rotate(0.63, 0.12)
    lens.zoom(1.35, 0.15, -0.1)
    const manual = shot()
    lens.setOccupied([2], false, 0.45)
    assert.equal(lens.advanceAdjustment(0.2), false)
    assert.deepEqual(shot(), manual)
    lens.adjust(false, 0.34, () => lens.resetView())
    lens.advanceAdjustment(1e-8)
    shot().forEach((values, i) => values.forEach((v, j) => assert.ok(Math.abs(v - manual[i][j]) < 1e-8)))
    lens.advanceAdjustment(0.34)
    assert.deepEqual(shot(), solo)
    lens.toggleWholeRoom()
    const building = shot()
    lens.setOccupied([1, 2, 3], false, 0.45)
    assert.deepEqual(shot(), building)
    lens.toggleWholeRoom()
    assert.deepEqual(shot(), wide)
    lens.adjust(true, 0.24, () => {
      lens.deskZoom = 1.3
    })
    lens.setOccupied([2])
    lens.advanceAdjustment(0.25)
    assert.equal(lens.deskZoom, 1.3)
    assert.deepEqual(shot(), solo)
    lens.setOccupied([0, 2, 3], false, 0.45)
    lens.stopAdjustment(true)
    assert.deepEqual(shot(), wide)
  }
})
