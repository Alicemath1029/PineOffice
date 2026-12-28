import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Mesh, MeshBasicMaterial, PlaneGeometry, Texture, Vector2, Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout, localToWorld } from '../../apps/web/src/scene/layout.js'
import { panorama } from '../../apps/web/src/scene/scenery.js'

function close(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-8, `${a} ≠ ${b}`)
}

test('环绕与俯仰保持单位长度、中心点和用户缩放，默认比例下各工位均在画内', () => {
  for (const [w, h] of [
    [878, 716],
    [1248, 716],
    [390, 766],
    [1630, 675],
  ]) {
    for (let count = 1; count <= 6; count++) {
      const plan = layout(count, w / h < 0.735)
      const lens = new Lens(plan)
      lens.resize(w, h)
      const center = new Vector3(0, 1.218, (plan.rows - 1) * 1.675)
      const initial = lens.overview()
      const scale = w / (initial.right - initial.left)
      for (const zoom of [1, 1.7]) {
        lens.zoom(zoom)
        if (zoom > 1) lens.nudge(0.12, -0.06)
        const anchor = center.clone().project(lens.overview())
        for (let i = 0; i < 72; ++i) {
          lens.rotate(Math.PI / 36, i % 24 < 12 ? 0.1 : -0.1)
          const camera = lens.overview()
          const p = center.clone().project(camera)
          close(p.x, anchor.x)
          close(p.y, anchor.y)
          for (const axis of [0, 1]) {
            const q = new Vector3()
              .setFromMatrixColumn(camera.matrixWorld, axis)
              .add(center)
              .project(camera)
            close(Math.hypot(((q.x - p.x) * w) / 2, ((q.y - p.y) * h) / 2), scale * zoom)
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
      close(w / (lens.overview().right - lens.overview().left), scale)
    }
  }
})

test('斜看转角的两扇窗，湖面等高、圆形等宽高，退出总览后恢复巡视贴图', () => {
  const pane = (w: number, h: number) =>
    new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ map: new Texture() }))
  const back = pane(9.44, 3.445),
    east = pane(5.16, 2.49)
  back.position.set(0, 2.414, -3.367)
  east.position.set(4.708, 2.39, 0.6)
  east.rotation.y = -Math.PI / 2
  const update = panorama(back, east)
  const lens = new Lens(layout(3))
  lens.resize(1248, 716)
  for (const yaw of [-5, -30, -45, -60, -86]) {
    lens.resetView()
    lens.rotate((yaw * Math.PI) / 180, yaw === -60 ? 0.35 : 0)
    const camera = lens.overview()
    update(camera, true)
    const shore = [back, east].map((panel) => {
      // Invert the actual UV transform. Adjacent texels must project onto
      // perpendicular screen axes of equal length, even at grazing angles.
      const inverse = panel.material.map!.matrix.clone().invert()
      const { width, height } = panel.geometry.parameters
      const point = (u: number, v: number) => {
        const uv = new Vector2(u, v).applyMatrix3(inverse)
        const projected = panel
          .localToWorld(new Vector3((uv.x - 0.5) * width, (uv.y - 0.5) * height, 0))
          .project(camera)
        return new Vector2(projected.x * 624, projected.y * 358)
      }
      const u = 0.5,
        v = 0.39
      const origin = point(u, v)
      const across = point(u + 1 / 1920, v).sub(origin),
        up = point(u, v + 1 / 1024).sub(origin)
      close(across.y, 0)
      close(up.x, 0)
      close(across.x, up.y)
      assert.ok(up.y > 0)
      return origin.y
    })
    close(shore[0], shore[1])
  }
  update(lens.firstPerson(), false)
  for (const panel of [back, east]) {
    const m = panel.material.map!.matrix
    close(m.elements[1], 0)
    close(m.elements[4], 560 / 1024)
    panel.geometry.dispose()
    panel.material.map!.dispose()
    panel.material.dispose()
  }
})
