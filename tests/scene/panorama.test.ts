import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Texture,
  Vector2,
  Vector3,
  type Camera,
} from 'three'
import { deskDistance, Lens } from '../../apps/web/src/scene/camera.js'
import { layout, type Plan } from '../../apps/web/src/scene/layout.js'
import { panorama } from '../../apps/web/src/scene/panorama.js'
import { CameraMove } from '../../apps/web/src/scene/transition.js'

function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`)
}

function windows({ halfWidth, back, front }: Plan) {
  const pane = (w: number, h: number) =>
    new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: new Texture() }))
  const rear = pane(halfWidth * 2, 3.21)
  const east = pane(Math.min(5.6, front - back - 2.54), 2.49)
  rear.position.set(0, 2.414, back - 0.097)
  east.position.set(halfWidth - 0.012, 2.39, (back + front) / 2)
  east.rotation.y = -Math.PI / 2
  const panels = [rear, east]
  const update = panorama(rear, east)
  const snapshot = () => panels.flatMap((panel) => panel.material.map!.matrix.elements)
  const dispose = () => {
    for (const panel of panels) {
      panel.geometry.dispose()
      panel.material.map!.dispose()
      panel.material.dispose()
    }
  }
  function check(camera: Camera, widthPx: number, heightPx: number) {
    update(camera, true)
    const moons = panels.map((panel) => {
      // Invert the actual UV transform. One texel must project to equal
      // lengths on perpendicular axes, even across the corner.
      const inverse = panel.material.map!.matrix.clone().invert()
      const { width, height } = panel.geometry.parameters
      const point = (u: number, v: number) => {
        const uv = new Vector3(u, v, 1).applyMatrix3(inverse)
        uv.divideScalar(uv.z)
        const projected = panel
          .localToWorld(new Vector3((uv.x - 0.5) * width, (uv.y - 0.5) * height, 0))
          .project(camera)
        return new Vector2((projected.x * widthPx) / 2, (projected.y * heightPx) / 2)
      }
      const u = 1095 / 1920,
        v = 1 - (232 + 288) / 1024
      const origin = point(u, v)
      const across = point(u + 1 / 1920, v).sub(origin),
        up = point(u, v + 1 / 1024).sub(origin)
      close(across.y, 0)
      close(up.x, 0)
      close(across.x, up.y)
      assert.ok(up.y > 0)
      return origin
    })
    close(moons[0].x, moons[1].x)
    close(moons[0].y, moons[1].y)
  }
  return { rear, east, check, update, snapshot, dispose }
}

test('移轴正视完整保留后窗横向构图，侧窗只延伸岸线，不出现第二个月亮', () => {
  const { rear, east, check, dispose } = windows(layout(3))
  const camera = new PerspectiveCamera(26.6, 1440 / 750, 0.1, 85)
  camera.position.set(0, 3.15, 10.2)
  camera.projectionMatrix.elements[9] = -0.855
  camera.updateMatrixWorld()
  check(camera, 1440, 750)
  for (const u of [0, 0.5, 1]) {
    const center = new Vector3(u, 0.5, 1).applyMatrix3(rear.material.map!.matrix)
    close(center.x / center.z, u)
    close(center.y / center.z, 0.5)
    const extension = new Vector3(u, 0.5, 1).applyMatrix3(east.material.map!.matrix)
    assert.ok(extension.x / extension.z > 1)
  }
  dispose()
})

test('横竖屏、斜看、整屋与工位往返保持同一条水平湖岸，回到室内后恢复巡视贴图', () => {
  for (const [count, yaw, widthPx, heightPx] of [
    [3, -3, 1248, 716],
    [3, -5, 390, 844],
    [3, -30, 1248, 716],
    [3, -45, 390, 844],
    [3, -60, 844, 390],
    [3, -150, 1440, 750],
    [6, -86, 1248, 716],
  ]) {
    const plan = layout(count, heightPx > widthPx)
    const lens = new Lens(plan)
    const { rear, east, check, update, snapshot, dispose } = windows(plan)
    lens.resize(widthPx, heightPx)
    lens.resetView()
    lens.rotate((yaw * Math.PI) / 180 - lens.overview().rotation.y, yaw === -60 ? 0.35 : 0)
    if (yaw === -45) lens.toggleWholeRoom()
    if (yaw === -60) lens.zoom(1.8, 0.17, -0.28)
    const camera = lens.overview()
    check(camera, widthPx, heightPx)

    const flight = new CameraMove()
    const before = snapshot()
    const distance = lens.focusDistance
    flight.frame(camera, distance, 0, true)
    flight.begin(camera)
    const next = lens.desk(plan.seats[0])
    update(flight.frame(next, deskDistance, 0, false), false, flight.overviewMix)
    snapshot().forEach((value, index) => close(value, before[index]))
    for (let i = 0; i < 40; i++) {
      update(flight.frame(next, deskDistance, 1 / 60, false), false, flight.overviewMix)
      assert.ok(snapshot().every(Number.isFinite))
      for (const panel of [rear, east]) {
        // W is affine in pane UV. Check its minimum across all four corners
        // so no fragment can divide by zero during a close approach.
        const m = panel.material.map!.matrix.elements
        assert.ok(m[8] + Math.min(0, m[2]) + Math.min(0, m[5]) > 0)
      }
    }
    const indoors = snapshot()
    flight.begin(next)
    update(flight.frame(camera, distance, 0, true), true, flight.overviewMix)
    snapshot().forEach((value, index) => close(value, indoors[index]))
    update(flight.frame(camera, distance, 0.62 - 1e-6, true), true, flight.overviewMix)
    snapshot().forEach((value, index) => close(value, before[index]))
    update(lens.firstPerson(), false)
    assert.deepEqual(snapshot(), indoors)
    for (const panel of [rear, east]) {
      const m = panel.material.map!.matrix
      close(m.elements[1], 0)
      close(m.elements[4], 560 / 1024)
    }
    dispose()
  }
})
