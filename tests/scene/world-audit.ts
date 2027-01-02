import * as T from 'three'
import { themedRoom } from '../../packages/shared/room.js'
import type { LodgeRoom } from '../../packages/shared/lodge.js'
import { createFloor } from '../../apps/web/src/lodge/floor.js'
import { openings, elevation } from '../../apps/web/src/lodge/geometry.js'
import { stationsFor } from '../../apps/web/src/space.js'
import type { ScenePerson } from '../../apps/web/src/scene/types.js'
import { acquireWorld } from '../../apps/web/src/scene/world.js'
import { clearStandby } from '../../apps/web/src/scene/standby.js'
import { engine } from '../../apps/web/src/scene/engine.js'
import { Lens } from '../../apps/web/src/scene/camera.js'
import { portraitLayout } from '../../apps/web/src/scene/layout.js'

// Executed in Chromium with the real render path, including the sky, shadow
// maps and seated or walking skeletons. No inspector in the production UI.
export function auditRooms() {
  const renderer = new T.WebGLRenderer()
  renderer.setSize(480, 320)
  renderer.shadowMap.enabled = true
  renderer.shadowMap.autoUpdate = false
  let frames = 0,
    objects = 0
  for (const [width, height, count] of [
    [1440, 900, 4],
    [390, 844, 3],
    [390, 844, 6],
  ]) {
    const data: LodgeRoom = {
      id: 'project',
      name: '测试',
      createdAt: 1,
      version: 1,
      status: 'active',
      open: 0,
      pending: 0,
      room: themedRoom(count === 4 ? 'city' : 'lake'),
      meeting: ['p1', 'p2'],
      people: Array.from({ length: count }, (_, i) => ({
        id: 'p' + i,
        seatKey: String(i + 1),
        name: '员工' + i,
        role: '开发',
        bug: false,
        task: '',
        label: '',
        activity: 'idle',
        status: 'idle',
      })),
    }
    data.room.items.push({ kind: 'plant', x: 7, z: 6 })
    const open = () =>
      acquireWorld(data.id, data.people, data.room, portraitLayout(count, width, height), () => {})
    const indoor = open()
    const { world } = indoor
    // A phone rotation can mount the new indoor plan behind the building.
    // Its camera must already match the destination before any indoor frames.
    const canvas = document.createElement('canvas')
    canvas.style.cssText = `width:${width}px;height:${height}px`
    const stick = document.createElement('div')
    document.body.append(canvas, stick)
    const view = engine(
      canvas,
      stick,
      {
        workspaceId: data.id,
        people: data.people,
        room: data.room,
        view: 'overview',
        selectedId: null,
        paused: true,
        occluded: true,
        reducedMotion: false,
        onPick() {},
        onExit() {},
        onFallback() {
          throw Error('室内渲染不可用')
        },
      },
      portraitLayout(count, width, height),
    )
    const lens = new Lens(world.plan)
    lens.resize(width, height)
    const target = lens.overview()
    const snapshot = view.getCamera()
    if (
      canvas.dataset.world !== world.scene.uuid ||
      !snapshot.camera.matrixWorld.equals(target.matrixWorld) ||
      !snapshot.camera.projectionMatrix.equals(target.projectionMatrix) ||
      snapshot.distance !== lens.focusDistance
    )
      throw Error('总览中调整屏幕后，室内相机未对齐')
    view.dispose()
    canvas.remove()
    stick.remove()
    const floor = createFloor(data, width, height, () => {})
    if (floor.id !== world.scene.uuid) throw Error('总览重新创建了室内场景')
    for (let k = 0; k < 18; k++) world.animate(data.people, data.meeting, k * 0.08, 0.08, false, k * 80)
    const start = world.time
    const facade = elevation(width, height, 4)
    world.scene.updateMatrixWorld(true)
    const original = new Map<T.Object3D, T.Matrix4>()
    world.scene.traverse((object) => original.set(object, object.matrixWorld.clone()))
    objects += original.size
    for (let f = 0; f <= 32; f++) {
      const travel = Math.abs(f - 16) / 16
      const box = openings(facade, 2, travel)[2]
      floor.draw(renderer, 2000 + f * 25, box.width, box.height, travel, true, false, facade)
      world.scene.updateMatrixWorld(true)
      let seen = 0
      world.scene.traverse((object) => {
        if (!original.get(object)?.equals(object.matrixWorld))
          throw Error('推镜时物体发生变化 ' + object.type + ' ' + object.name + ' frame ' + f)
        seen++
      })
      if (world.time !== start || seen !== original.size) throw Error('转场推进了动作或更换了模型')
      frames++
    }
    // Cross-project selection can unmount the old Studio before the server
    // has delivered the next project. Only the requested room survives.
    const unpin = floor.retain()
    indoor.release()
    floor.dispose()
    const resumed = open()
    if (resumed.world !== world) throw Error('切换项目丢失了原房间')
    unpin()
    resumed.release()
    if (world.scene.children.length) throw Error('卸载后仍残留场景资源')
    const fresh = open()
    if (fresh.world === world) throw Error('复用了已经释放的房间')
    fresh.release()
  }
  const workers: ScenePerson[] = Array.from({ length: 4 }, (_, i) => ({
    name: '成员' + i,
    seatKey: String(i + 1),
    role: '编辑',
    id: 'member' + i,
    bug: false,
    task: '文稿' + i,
    status: 'running',
  }))
  const scenePeople = (n: number) =>
    stationsFor(workers, {
      dynamic: true,
      version: n,
      slots: workers.map((p, i) => ({
        employeeId: p.id,
        area: 0,
        index: i,
        present: i < n,
        heldUntil: null,
      })),
    })
  const dynamic = acquireWorld('dynamic', scenePeople(0), themedRoom('lake'), false, () => {}, 0)
  const { world } = dynamic
  if (world.stations.filter(Boolean).length !== 1 || world.stations[0]?.person.group.visible)
    throw Error('空项目必须只保留共享桌')
  world.refresh(scenePeople(1))
  const original = world.stations[0]
  const walls = world.walls.slice()
  const eye = new Lens(world.plan)
  eye.resize(480, 320)
  let using = ''
  for (let loop = 0; loop < 4; loop++) {
    for (const n of [2, 3, 4, 1]) {
      const group = scenePeople(n)
      world.refresh(group)
      world.animate(group, undefined, loop, 0, true, 0)
      if (
        world.stations[0] !== original ||
        world.stations.filter(Boolean).length !== n ||
        walls.some((wall, i) => wall !== world.walls[i])
      )
        throw Error('人员变化重建了房间或其他工位')
      world.prepare(renderer, 512)
      renderer.render(world.scene, eye.overview())
    }
    const next = JSON.stringify(renderer.info.memory)
    if (using && using !== next) throw Error('反复增减工位没有释放资源 ' + using + ' → ' + next)
    using = next
  }
  dynamic.release(true, renderer)
  const data = { id: 'dynamic', people: scenePeople(3), room: themedRoom('lake'), area: 0, meeting: [] }
  const returning = createFloor(data, 1440, 900, () => {}, renderer)
  if (
    !returning.resumed ||
    returning.id !== world.scene.uuid ||
    world.stations.filter(Boolean).length !== 3
  )
    throw Error('返回总览时没有复用原房间或没有按最新名单恢复工位')
  returning.dispose(true, renderer)
  clearStandby(renderer)
  if (world.scene.children.length) throw Error('没有释放待机楼层')
  renderer.dispose()
  return { frames, objects }
}
