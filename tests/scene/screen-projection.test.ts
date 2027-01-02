import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Group, Mesh, OrthographicCamera, PerspectiveCamera, PlaneGeometry, Vector3 } from 'three'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { layout } from '../../apps/web/src/scene/layout.js'
import { employee } from '../../apps/web/src/scene/people.js'
import { projectPanel } from '../../apps/web/src/scene/screen-projection.js'

const rect = { left: 30, top: 55, width: 800, height: 400 }

test('显示器四角是带画布偏移的视口坐标，按左上、右上、右下、左下排列', () => {
  const camera = new OrthographicCamera(-2, 2, 1, -1, 0.1, 100)
  const panel = new Mesh(new PlaneGeometry(2, 1))
  panel.position.z = -3
  const result = projectPanel(camera, panel, rect)
  assert.deepEqual(result?.points, [
    { x: 230, y: 155 },
    { x: 630, y: 155 },
    { x: 630, y: 355 },
    { x: 230, y: 355 },
  ])
  assert.equal(result?.head, undefined)
  panel.position.x = -0.5
  assert.equal(projectPanel(camera, panel, rect)?.points[0].x, 130)
  assert.equal(result?.points[0].x, 230)
})

test('三人工位使用同一投影规则，靠右的桌子从另一侧入镜，左右翻转后保留正确的人物位置', () => {
  const plan = layout(3)
  const lens = new Lens(plan)
  const viewport = { left: 0, top: 0, width: 1440, height: 900 }
  lens.resize(viewport.width, viewport.height)
  for (const [i, seat] of plan.seats.entries()) {
    const group = new Group()
    group.position.set(seat.x, 0.025, seat.z)
    group.rotation.y = seat.yaw
    const person = employee(i)
    const panel = new Mesh(new PlaneGeometry(1.1, 0.572))
    panel.position.set(0, 1.206, -0.826)
    group.add(panel, person.group)
    assert.ok(projectPanel(lens.overview(), panel, viewport))
    const camera = lens.desk(seat)
    const result = projectPanel(camera, panel, viewport, person.group.getObjectByName('Head'))
    assert.ok(result?.head)
    const xs = result.points.map((p) => p.x)
    assert.ok(i === 2 ? result.head.x > Math.max(...xs) : result.head.x < Math.min(...xs))
    assert.ok(Math.abs(result.points[0].y - result.points[1].y) > 40)
    const origin = panel.localToWorld(new Vector3(-0.55, 0.286, 0)).project(camera)
    assert.ok(Math.abs(result.points[0].x - (origin.x + 1) * 720) < 1e-8)
  }
})

test('背向、过窄、画面裁切、隐藏及无效的投影都不作为动效起点', () => {
  const camera = new PerspectiveCamera(60, 2, 0.1, 100)
  const panel = new Mesh(new PlaneGeometry(1, 0.5))
  const group = new Group()
  group.add(panel)
  group.position.z = -2
  assert.ok(projectPanel(camera, panel, rect))
  group.rotation.y = Math.PI
  assert.equal(projectPanel(camera, panel, rect), null)
  group.rotation.y = Math.PI / 2 - 0.01
  assert.equal(projectPanel(camera, panel, rect), null)
  group.rotation.y = 0
  group.visible = false
  assert.equal(projectPanel(camera, panel, rect), null)
  group.visible = true
  for (const [x, z] of [
    [2, -2],
    [0, -90],
    [0, -110],
    [0, 2],
    [NaN, -2],
  ]) {
    group.position.set(x, 0, z)
    assert.equal(projectPanel(camera, panel, rect), null)
  }
})
