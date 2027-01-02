import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { bakeRoom } from '../../apps/web/src/scene/indirect.js'
import { palmContact } from '../../apps/web/src/scene/surfaces.js'
import { disposeTree, shapes, staticTexture } from '../../apps/web/src/scene/shapes.js'

test('同款铺地只绘制一次，各楼层可分别调整和释放贴图，其他款式不共用', () => {
  let paints = 0
  const draw = () => {
    paints++
    return { width: 64, height: 64 } as HTMLCanvasElement
  }
  const a = staticTexture('floor:sage:2:3', draw)
  const revision = a.source.version
  const b = staticTexture('floor:sage:2:3', draw)
  const c = staticTexture('floor:clay:2:3', draw)
  assert.equal(paints, 2)
  assert.notEqual(a, b)
  assert.equal(a.source, b.source)
  assert.notEqual(a.source, c.source)
  a.offset.set(0.7, 0)
  a.dispose()
  assert.equal(b.offset.x, 0)
  assert.equal(b.source.version, revision)
  assert.ok(b.version > 0)
  b.dispose()
  c.dispose()
})

test('手部阴影随落点切换键盘和鼠标，手抬起、回膝及移出桌面时消失', () => {
  const point = new T.Vector3(0.109, 0.83, -0.377)
  const resting = palmContact(point)!
  assert.ok(resting.opacity > 0.95)
  assert.ok(resting.y > 0.8065 && resting.y < 0.81)
  const lifted = palmContact(point.setY(0.875))!
  assert.ok(lifted.scale > resting.scale && lifted.opacity < resting.opacity)
  assert.ok(!palmContact(point.setY(1.1)))
  const mouse = palmContact(point.set(0.37, 0.84, -0.42))!
  assert.ok(mouse.y < resting.y && mouse.y > 0.774)
  const mat = palmContact(point.set(0.315, 0.828, -0.306))!
  assert.equal(mat.y, mouse.y)
  assert.ok(mat.opacity > 0.7)
  assert.equal(palmContact(point.set(0.1, 0.828, -0.294))!.y, mat.y)
  assert.ok(!palmContact(point.set(0.12, 0.67, -0.06)))
  assert.ok(!palmContact(point.set(0.62, 0.84, -0.42)))
})

test('固定表面的地面反光按高度和法线烘入顶点，不改变网格、碰撞坐标及贴图', () => {
  const wall = new T.Group()
  const mesh = shapes(wall, ({ box }) => box(0xffffff, 0, 0.5, 0, 1, 1, 1))
  const { position, normal, color } = mesh.geometry.attributes
  const before = position.clone()
  const panel = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicMaterial())
  wall.add(panel)
  bakeRoom(wall, 3, -2, 3)
  assert.deepEqual(position.array, before.array)
  assert.equal(panel.geometry.attributes.color, undefined)
  let found = false
  for (let i = 0; i < position.count; i++) {
    assert.ok(Number.isFinite(color.getZ(i)))
    if (normal.getY(i) === 0 && position.getY(i) === 0) {
      assert.ok(color.getX(i) > color.getZ(i) && color.getX(i) < 1)
      found = true
    }
  }
  assert.ok(found)
  disposeTree(wall)
})
