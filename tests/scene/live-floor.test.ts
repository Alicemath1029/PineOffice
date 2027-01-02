import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as T from 'three'
import { lodgeLens } from '../../apps/web/src/lodge/lens.js'
import { elevation, openings } from '../../apps/web/src/lodge/geometry.js'
import {
  layout,
  portraitLayout,
  lounge,
  localToWorld,
  type Point,
} from '../../apps/web/src/scene/layout.js'
import { Lens, deskDistance } from '../../apps/web/src/scene/camera.js'
import { themedRoom } from '../../packages/shared/room.js'

function fixture(w: number, h: number, count: number) {
  const room = themedRoom('city')
  room.items.push({ kind: 'plant', x: 7, z: 6 })
  const plan = layout(count, portraitLayout(count, w, h), room)
  const lens = new Lens(plan)
  lens.resize(w, h)
  const building = elevation(w, h, 4)
  return { plan, lens, building }
}

function eye(camera: T.Camera, mark: Point, y = 1.66) {
  return new T.Vector3(mark.x, y, mark.z).project(camera)
}

const sizes = [
  [1440, 900],
  [1920, 1080],
  [844, 390],
  [768, 1024],
  [390, 844],
  [320, 568],
]

test('从室内开始拉远时，窗框进入屏幕前后人物都持续缩小', () => {
  for (const [w, h] of sizes) {
    const { plan, lens } = fixture(w, h, 3)
    const path = lodgeLens(plan)
    const target = lens.overview()
    for (const count of [1, 2, 3, 4]) {
      const building = elevation(w, h, count)
      const previous = plan.seats.map(() => Infinity)
      for (let i = 0; i <= 30; i++) {
        const t = 1 - i / 300
        const box = openings(building, count - 1, t)[count - 1]
        const camera = path.frame(box.width, box.height, t, target, lens.focusDistance, building)
        for (const [j, seat] of plan.seats.entries()) {
          const head = eye(camera, seat)
          const hip = eye(camera, seat, 0.65)
          const pixels = ((head.y - hip.y) * box.height) / 2
          assert.ok(
            pixels < previous[j],
            `${w} × ${h}, ${count} floors, step ${i}, seat ${j}: ${previous[j]} → ${pixels}`,
          )
          previous[j] = pixels
        }
      }
    }
  }
})

test('桌面房间从楼层到室内始终正对后窗，会议和双排座位也不偏转', () => {
  for (const [w, h] of [
    [1440, 900],
    [1366, 566],
    [844, 390],
  ]) {
    for (const count of [2, 3, 4, 6]) {
      const { plan, lens, building } = fixture(w, h, count)
      const target = lens.overview()
      for (const meeting of [false, true]) {
        const path = lodgeLens(plan, meeting)
        for (let i = 0; i <= 20; i++) {
          const t = i / 20
          const box = openings(building, 1, t)[1]
          const camera = path.frame(box.width, box.height, t, target, lens.focusDistance, building)
          const left = eye(camera, { x: -plan.halfWidth, z: plan.back })
          const right = eye(camera, { x: plan.halfWidth, z: plan.back })
          assert.ok(Math.abs(left.x + right.x) < 1e-8 && Math.abs(left.y - right.y) < 1e-8)
        }
      }
    }
  }
})

test('楼层使用完整房间的布局，一至六人的轨迹往返相同，工位和家具不随窗口重排', () => {
  for (const [w, h] of sizes)
    for (let n = 1; n <= 6; n++) {
      const { plan, lens, building } = fixture(w, h, n)
      const saved = structuredClone(plan)
      const path = lodgeLens(plan)
      const target = lens.overview()
      const frame = (i: number) => {
        const t = i / 40
        const { width, height } = openings(building, 2, t)[2]
        const camera = path.frame(width, height, t, target, lens.focusDistance, building)
        const heads = plan.seats.map((seat) => eye(camera, seat))
        for (const [j, p] of heads.entries()) {
          assert.ok(
            Math.abs(p.x) < 0.94 && Math.abs(p.y) < 0.94 && Math.abs(p.z) < 1,
            `${w} × ${h}, ${n} users, step ${i}, seat ${j}`,
          )
          if (i === 0) {
            const feet = eye(camera, plan.seats[j], 0)
            assert.ok(((p.y - feet.y) * height) / 2 >= Math.min(28, height * 0.25))
            for (const q of heads.slice(0, j))
              assert.ok(
                Math.hypot((q.x - p.x) * width, (q.y - p.y) * height) / 2 >= Math.min(20, height * 0.19),
              )
          }
        }
        return [camera.matrixWorld.toArray(), camera.projectionMatrix.toArray()]
      }
      const entering = Array.from({ length: 41 }, (_, i) => frame(i))
      for (let i = 40; i >= 0; i--) assert.deepEqual(frame(i), entering[i])
      assert.deepEqual(plan, saved)
    }
})

test('进入或离开任意室内镜头时，最后一帧精确复用原位姿、缩放和投影偏移', () => {
  for (const [w, h] of sizes)
    for (const n of [3, 4]) {
      const { plan, lens, building } = fixture(w, h, n)
      const path = lodgeLens(plan)
      const compare = (target: T.PerspectiveCamera | T.OrthographicCamera, distance: number) => {
        const position = target.matrixWorld.clone(),
          projection = target.projectionMatrix.clone()
        const view = path.frame(w, h, 1 - 1e-8, target, distance, building)
        for (const p of [...plan.seats, ...plan.furniture]) {
          const a = eye(target, p),
            b = eye(view, p)
          // Exclude objects behind the close-up lens, where projection
          // crosses W=0 even under an infinitesimal camera displacement.
          if (Math.abs(a.z) > 1) continue
          assert.ok(a.distanceTo(b) < 1e-4, `${w} × ${h}, ${n} users, jump ${a.distanceTo(b)}`)
        }
        const end = path.frame(w, h, 1, target, distance, building)
        assert.ok(end.matrixWorld.equals(position))
        assert.ok(end.projectionMatrix.equals(projection))
        assert.ok(end.projectionMatrixInverse.equals(target.projectionMatrixInverse))
        assert.ok(target.matrixWorld.equals(position) && target.projectionMatrix.equals(projection))
      }
      compare(lens.overview(), lens.focusDistance)
      lens.rotate(-2.86, 0.17)
      lens.zoom(1.24, 0.3, 0.5)
      compare(lens.overview(), lens.focusDistance)
      lens.toggleWholeRoom()
      compare(lens.overview(), lens.focusDistance)
      compare(lens.desk(plan.seats[0]), deskDistance)
    }
})

test('开会时楼层同时保留窗边工位和会客区，纵向工位从侧墙观察', () => {
  for (const [w, h] of sizes)
    for (let n = 2; n <= 6; n++) {
      const { plan, lens, building } = fixture(w, h, n)
      const path = lodgeLens(plan, true)
      const { width, height } = openings(building)[0]
      const camera = path.frame(width, height, 0, lens.overview(), lens.focusDistance, building)
      for (const seat of plan.seats) {
        const p = eye(camera, seat)
        assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1)
      }
      for (let i = 0; i < 6; i++) {
        const p = eye(camera, lounge(plan, i), 2.08)
        assert.ok(Math.abs(p.x) < 1 && Math.abs(p.y) < 1)
      }
      if (plan.columns === 1) assert.ok(Math.abs(camera.position.x) > plan.halfWidth)
    }
})

test('从手机工位特写退回时，其他工位穿过近裁剪面不会造成镜头反复缩放', () => {
  for (const n of [2, 3, 4, 5, 6]) {
    const { plan, lens, building } = fixture(390, 844, n)
    const path = lodgeLens(plan)
    const seat = plan.seats[0]
    const target = lens.desk(seat)
    let previous = Infinity
    for (let i = 20; i >= 0; i--) {
      const t = i / 20
      const { width, height } = openings(building, 1, t)[1]
      const camera = path.frame(width, height, t, target, deskDistance, building)
      const head = eye(camera, seat)
      const hip = eye(camera, seat, 0.65)
      const torsoHeight = ((head.y - hip.y) * height) / 2
      assert.ok(torsoHeight > 0 && torsoHeight < previous + 1)
      previous = torsoHeight
    }
  }
})

test('楼层按共享桌和实际在场位置取景，空房、单人返工、分散的两人进出均不跳帧', () => {
  for (const [w, h] of sizes) {
    const { plan, lens, building } = fixture(w, h, 4)
    for (const indices of [[], [0], [1], [2], [3], [0, 1], [0, 2], [0, 3], [1, 3], [2, 3]]) {
      lens.setOccupied(indices)
      const target = lens.overview()
      const path = lodgeLens(plan, false, indices)
      const view = (t: number) => {
        const box = openings(building, 1, t)[1]
        return path.frame(box.width, box.height, t, target, lens.focusDistance, building)
      }
      for (let i = 0; i <= 30; i++) {
        const frame = view(i / 30)
        for (const index of indices.length ? indices : [0]) {
          const p = eye(frame, plan.seats[index])
          for (const edge of [-0.56, 0.56]) {
            const screen = localToWorld(plan.seats[index], edge, -0.89)
            assert.ok(Math.abs(eye(frame, screen, 1.51).x) < 1)
          }
          assert.ok(
            Math.abs(p.x) < 0.94 && Math.abs(p.y) < 0.94 && Math.abs(p.z) < 1,
            `${w} × ${h}, seats ${indices}, step ${i}, seat ${index}`,
          )
        }
      }
      const before = view(1 - 1e-8)
      for (const seat of plan.seats) assert.ok(eye(target, seat).distanceTo(eye(before, seat)) < 1e-4)
      const end = view(1)
      assert.ok(end.matrixWorld.equals(target.matrixWorld))
      assert.ok(end.projectionMatrix.equals(target.projectionMatrix))
    }
  }
})
