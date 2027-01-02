import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OrthographicCamera, PerspectiveCamera, Vector2, Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout, localToWorld, portraitLayout } from '../../apps/web/src/scene/layout.js'

function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`)
}

test('室内默认镜头呈现近大远小，转动一周保持竖线，复位恢复选定的移轴构图', () => {
  for (const [w, h] of [
    [1440, 750],
    [1366, 566],
    [1024, 768],
    [768, 1024],
    [390, 844],
    [320, 640],
  ]) {
    const plan = layout(3, portraitLayout(3, w, h))
    const lens = new Lens(plan)
    lens.resize(w, h)
    const camera = lens.overview()
    assert.ok(camera instanceof PerspectiveCamera)
    close(camera.rotation.x, 0)
    const size = (z: number) =>
      new Vector3(1, 1, z).project(camera).x - new Vector3(0, 1, z).project(camera).x
    assert.ok(size(plan.front) > size(plan.back))
    if (w === 1440) {
      close(camera.position.y, 3.15)
      close(camera.position.z, 10.2)
      const landmark = new Vector3(0, 2.414, -4.047).project(camera)
      assert.ok(Math.abs(((1 - landmark.y) * h) / 2 - 137) < 2)
    }
    const projection = camera.projectionMatrix.clone()
    for (let deg = 0; deg < 360; deg++) {
      lens.rotate(Math.PI / 180)
      const shot = lens.overview()
      for (const seat of plan.seats) {
        const floor = new Vector3(seat.x, 0, seat.z).project(shot)
        const top = new Vector3(seat.x, 1.55, seat.z).project(shot)
        close(floor.x, top.x)
        assert.ok(top.y > floor.y)
      }
    }
    lens.zoom(1.8, 0.18, -0.1)
    lens.resetView()
    assert.ok(lens.overview().projectionMatrix.equals(projection))
  }
})

test('绕整屋旋转时前后墙等长、地台对边平行、四根立柱等高且竖直', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  const width = 1366,
    height = 566
  lens.resize(width, height)
  lens.toggleWholeRoom()
  assert.ok(lens.overview() instanceof OrthographicCamera)
  const pitch = (27 * Math.PI) / 180
  close(-lens.overview().rotation.x, pitch)
  const home = lens.overview().matrixWorld.clone()
  for (const direction of [-1, 1]) {
    for (let degree = 1; degree <= 360; degree++) {
      lens.rotate((direction * Math.PI) / 180)
      const camera = lens.overview()
      const unit = lens.pixelsPerUnit
      const pixel = (x: number, z: number, y = 1.218) => {
        const p = new Vector3(x, y, z).project(camera)
        return new Vector2((p.x * width) / 2, (p.y * height) / 2)
      }
      const along = pixel(1, 0).sub(pixel(0, 0))
      const across = pixel(0, 1).sub(pixel(0, 0))
      close(Math.abs(along.cross(across)) / (unit * unit), Math.sin(pitch))
      close(
        along.dot(across) / (unit * unit),
        -Math.sin(camera.rotation.y) * Math.cos(camera.rotation.y) * Math.cos(pitch) ** 2,
      )
      if (degree === 45) close(along.length(), across.length())
      const a = pixel(-plan.halfWidth, plan.back, 0)
      const b = pixel(plan.halfWidth, plan.back, 0)
      const c = pixel(plan.halfWidth, plan.front, 0)
      const d = pixel(-plan.halfWidth, plan.front, 0)
      close(b.clone().sub(a).distanceTo(c.clone().sub(d)), 0)
      close(d.clone().sub(a).distanceTo(c.clone().sub(b)), 0)
      for (const x of [-plan.halfWidth, plan.halfWidth])
        for (const z of [plan.back, plan.front]) {
          const post = pixel(x, z, 4.16).sub(pixel(x, z, 0))
          close(post.x, 0)
          close(post.y, unit * 4.16 * Math.cos(pitch))
        }
    }
    assert.ok(lens.overview().matrixWorld.equals(home))
  }
})

test('桌面与手机能降低俯角，选择 45° 斜视和水平拖动都不改变已选高度', () => {
  for (const [count, portrait] of [
    [3, false],
    [3, true],
    [6, false],
  ] as const) {
    const lens = new Lens(layout(count, portrait))
    lens.resize(portrait ? 390 : 1440, 900)
    const eye = lens.overview().position.y
    close(lens.overview().rotation.x, 0)
    lens.rotate(0, -1)
    assert.ok(lens.overview().position.y < eye)
    const low = lens.overview().position.y
    lens.diagonal()
    close(lens.overview().position.y, low)
    const start = -lens.overview().rotation.x
    close(start, 0)
    let last = start
    for (let step = 1; step <= 65; step++) {
      lens.rotate(0, 0.01)
      const current = -lens.overview().rotation.x
      assert.ok(current >= last && current - last < 0.016)
      last = current
    }
    assert.ok(last > start + 0.6)
    lens.rotate(0, 0.5)
    close(-lens.overview().rotation.x, 1.29)
  }
})

test('环绕与俯仰保持中心点和用户缩放，各种排布随角度扩展取景，默认比例下各工位均在画内', () => {
  for (const [w, h] of [
    [878, 716],
    [1248, 716],
    [390, 766],
    [1630, 675],
  ]) {
    for (let count = 1; count <= 6; count++) {
      const plan = layout(count, portraitLayout(count, w, h))
      const lens = new Lens(plan)
      lens.resize(w, h)
      const center = new Vector3(0, 1.218, (plan.rows - 1) * 1.675)
      lens.overview()
      const scale = lens.pixelsPerUnit
      const column = plan.columns === 1 && count === 3
      if (column) assert.ok(w / scale < plan.halfWidth * 2)
      for (const zoom of [1, 1.7]) {
        lens.zoom(zoom)
        if (zoom > 1) lens.nudge(0.12, -0.06)
        const anchor = center.clone().project(lens.overview())
        for (let i = 0; i < 72; ++i) {
          lens.rotate(Math.PI / 36, i % 24 < 12 ? 0.1 : -0.1)
          const camera = lens.overview()
          const unit = lens.pixelsPerUnit / zoom
          close(camera.zoom, zoom)
          assert.ok(unit <= scale + 1e-8)
          if (column && Math.abs(Math.sin(camera.rotation.y)) > 0.95) assert.ok(unit < scale * 0.65)
          const p = center.clone().project(camera)
          close(p.x, anchor.x)
          close(p.y, anchor.y)
          for (const axis of [0, 1]) {
            const q = new Vector3()
              .setFromMatrixColumn(camera.matrixWorld, axis)
              .add(center)
              .project(camera)
            close(Math.hypot(((q.x - p.x) * w) / 2, ((q.y - p.y) * h) / 2), unit * zoom)
          }
          if (zoom === 1)
            for (const seat of plan.seats) {
              for (const x of [-0.56, 0.56]) {
                const monitor = localToWorld(seat, x, -0.89)
                for (const y of [0.89, 1.51]) {
                  const v = new Vector3(monitor.x, y, monitor.z).project(camera)
                  assert.ok(
                    Math.abs(v.x) < 1 && Math.abs(v.y) < 1,
                    JSON.stringify({ count, w, h, i, seat, v }),
                  )
                }
              }
            }
        }
      }
      lens.resetView()
      close(lens.pixelsPerUnit, scale)
    }
  }
})

test('二至四人桌位错落，横竖屏的桌椅和碰撞区域共用朝向，其他人数保留原行列', () => {
  for (const portrait of [false, true])
    for (let n = 1; n <= 6; n++) {
      const plan = layout(n, portrait)
      if (n === 2 || n === 4) {
        const byDepth = plan.seats.toSorted((a, b) => a.z - b.z)
        if (portrait) {
          // Alternate sides so the next person is not directly behind the monitor.
          for (let i = 1; i < n; i++) assert.ok(byDepth[i - 1].x * byDepth[i].x < 0)
        } else {
          for (let i = 0; i < n; i += 2) assert.ok(byDepth[i + 1].z - byDepth[i].z > 0.2)
        }
        for (const side of [-1, 1]) {
          const inward = plan.seats.some((s) => side * s.x > 0 && side * Math.sin(s.yaw) > 0.5)
          assert.ok(inward, JSON.stringify({ n, portrait, side, seats: plan.seats }))
        }
      } else if (n === 3) {
        const [left, middle, right] = plan.seats
        if (portrait) assert.ok(left.x < 0 && middle.x > 0 && right.x < 0)
        else {
          assert.ok(left.yaw < 0 && right.yaw > 0)
          assert.ok(left.z > right.z && right.z > middle.z)
          assert.ok(left.z - middle.z > 1)
        }
      } else {
        for (const [i, seat] of plan.seats.entries()) {
          assert.equal(seat.yaw, 0)
          assert.equal(seat.z, Math.floor(i / plan.columns) * 3.35)
        }
      }
      for (const [i, seat] of plan.seats.entries()) {
        const desk = plan.obstacles[i * 2]
        const chair = plan.obstacles[i * 2 + 1]
        const center = localToWorld(seat, 0, -0.72)
        close(desk.x, center.x)
        close(desk.z, center.z)
        close(desk.yaw, seat.yaw)
        close(chair.x, seat.x)
        close(chair.z, seat.z)
        close(chair.yaw, seat.yaw)
      }
    }
})

test('二人和四人房的默认镜头里至少半数员工朝向观众，其余员工侧坐', () => {
  for (const count of [2, 4]) {
    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      const plan = layout(count, portraitLayout(count, width, height))
      const lens = new Lens(plan)
      lens.resize(width, height)
      const eye = lens.overview().position
      const facing = plan.seats.map((seat) => {
        const front = localToWorld(seat, 0, -1)
        const toCamera = new Vector2(eye.x - seat.x, eye.z - seat.z).normalize()
        return toCamera.dot(new Vector2(front.x - seat.x, front.z - seat.z))
      })
      const details = JSON.stringify({ count, width, height, facing })
      assert.ok(facing.filter((dot) => dot > 0).length >= count / 2, details)
      assert.ok(
        facing.every((dot) => dot > -Math.SQRT1_2),
        details,
      )
    }
  }
})

test('三人室内取景在 81° 附近拖动不吸附，松手后两侧墙脚分别对称，保留俯角及缩放', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  const width = 1366
  lens.resize(width, 566)
  for (const yaw of [-99, -81, 81, 99]) {
    lens.resetView()
    lens.zoom(1.2)
    lens.rotate((yaw * Math.PI) / 180, -1)
    const pitch = lens.overview().rotation.x
    const drift = (x: number) => {
      const left = new Vector3(x, 0, -3.5).project(lens.overview())
      const right = new Vector3(x, 0, 3.5).project(lens.overview())
      return (Math.abs(left.x + right.x) * width) / 2
    }
    assert.ok(drift(Math.sign(yaw) * plan.halfWidth) > 100)
    lens.align()
    for (let i = 0; i < 12; i++) lens.advanceAlignment(1 / 60, false)
    close(drift(plan.halfWidth), 0)
    close(drift(-plan.halfWidth), 0)
    close(lens.overview().rotation.x, pitch)
    close(lens.overview().zoom, 1.2)
  }
})

test('接近四个正方向时按房间对齐，保持俯仰与缩放', () => {
  const lens = new Lens(layout(3))
  lens.resize(782, 706)
  for (const axis of [-180, -90, 0, 90, 180]) {
    for (const offset of [-5, 5, 16]) {
      lens.resetView()
      lens.zoom(1.2)
      lens.rotate(((axis + offset) * Math.PI) / 180 - lens.overview().rotation.y, 1)
      const initial = lens.overview().matrixWorld.clone()
      lens.align()
      for (let i = 0; i < 12; i++) lens.advanceAlignment(1 / 60, false)
      if (offset === 16) {
        assert.ok(lens.overview().matrixWorld.equals(initial))
        lens.align(true)
        lens.advanceAlignment(0, true)
      }
      const camera = lens.overview()
      close(camera.rotation.x, -1.29)
      close(camera.zoom, 1.2)
      close(Math.cos(camera.rotation.y), Math.cos((axis * Math.PI) / 180))
      close(Math.sin(camera.rotation.y), Math.sin((axis * Math.PI) / 180))
    }
  }
})
