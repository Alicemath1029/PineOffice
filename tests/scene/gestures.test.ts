import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as T from 'three'
import { gestures } from '../../apps/web/src/scene/gestures.js'
import { employee } from '../../apps/web/src/scene/people.js'
import { limb } from '../../apps/web/src/scene/skeleton.js'
import { v } from '../../apps/web/src/scene/shapes.js'

test('悬停只短暂抬眼，走近依次带动眼睛、头、肩、座面，停留仅点头一次', () => {
  const update = gestures(0)
  update(0, 'running', 0, false, { glance: -1 })
  const glance = update(0.2, 'running', 0, false, { glance: -1 })
  assert.equal(glance.glance, -1)
  assert.ok(Object.values(glance.face).every((n) => n === 0))
  assert.ok(update(0.8, 'running', 0, false, { glance: -1 }).glance === 0)
  const visit = (age: number) => update(1 + age, 'running', 1, false, { action: 'change', actionAge: 0.19 })
  visit(0)
  const eyes = visit(0.05).face
  assert.ok(eyes.eyes > 0 && eyes.head === 0)
  const head = visit(0.16)
  assert.ok(head.face.head > 0 && head.face.shoulders === 0 && head.blink > 0)
  assert.equal(head.left, 0)
  const shoulders = visit(0.3).face
  assert.ok(shoulders.shoulders > 0 && shoulders.seat === 0)
  assert.ok(visit(0.55).face.seat > 0)
  assert.equal(visit(1.06).face.seat, 1)
  assert.equal(visit(1.29).nod, 1)
  for (let i = 18; i < 120; i++) assert.equal(visit(i * 0.1).nod, 0)
  update(13, 'running', -1, false)
  assert.equal(update(14.29, 'running', -1, false).nod, 0)
  const back = (age: number) => update(15 + age, 'idle', 0, false)
  back(0)
  const turning = back(0.2).face
  assert.ok(turning.eyes === 0 && Math.abs(turning.head) < 1 && turning.hand === -1)
  const before = { ...back(0.6).face }
  assert.deepEqual(update(15.6, 'idle', -1, false).face, before)
  assert.equal(update(17, 'idle', -1, false).face.seat, -1)
})

test('动作只播放最近真实步骤，复验、读屏、等待、异常与静止不会伪造输入', () => {
  const update = gestures(4)
  const change = { action: 'change', actionAge: 0.19 } as const
  assert.equal(update(0, 'running', 0, false).type, 0)
  const keys = update(0.19, 'running', 0, false, change)
  assert.equal(keys.left, 1)
  assert.equal(keys.right, 0)
  assert.equal(update(0.31, 'running', 0, false, { ...change, actionAge: 0.31 }).right, 1)
  const check = update(1, 'running', 0, false, { action: 'check', actionAge: 0.73 })
  assert.ok(check.read > 0 && check.mouse > 0 && check.type === 0)
  const read = update(1.5, 'running', 0, false, { action: 'read', actionAge: 1.23 })
  assert.ok(read.read > 0 && read.mouse === 0 && read.type === 0)
  for (const age of [undefined, -1, 2, Infinity])
    assert.equal(update(2, 'running', 0, false, { ...change, actionAge: age }).type, 0)
  const stopped = update(2, 'running', 0, false, { ...change, stopped: true })
  assert.ok(!stopped.active && stopped.blink === 0 && stopped.type === 0)
  const history = gestures(0)
  history(0, 'waiting', 0, false)
  assert.equal(history(0.6, 'waiting', 0, false).wave, 0)
  history(1, 'idle', 0, false, { stopped: true })
  history(2, 'waiting', 0, false)
  assert.equal(history(2.5, 'waiting', 0, false).wave, 0)
  update(2.5, 'running', 0, false)
  update(3, 'waiting', 0, false)
  assert.equal(update(3.5, 'waiting', 0, false).wave, 1)
  assert.equal(update(5, 'waiting', 0, false).wave, 0)
  assert.equal(update(7, 'waiting', 0, false).wave, 0)
  update(8, 'review', 0, false)
  assert.equal(update(8.7, 'review', 0, false).report, 1)
  const fail = update(8.8, 'error', 0, false, change)
  assert.ok(fail.report === 0 && fail.type === 0)
  for (const phase of ['idle', 'queued', 'review', 'waiting', 'error'] as const)
    assert.equal(update(9, phase, 0, false, change).type, 0)
  const reduced = update(10, 'running', -1, true, change)
  assert.ok(reduced.face.seat === -1 && !reduced.active && reduced.blink === 0 && reduced.type === 0)
})

test('空闲和排队错开望窗，读屏扫视以新步骤为准，静止与断线停止动作', () => {
  const a = gestures(0)
  const b = gestures(1)
  assert.equal(a(7.6, 'idle', 0, false).lookOut, 1)
  assert.equal(b(7.6, 'queued', 0, false).lookOut, 0)
  assert.equal(a(7.7, 'idle', 0, false, { stopped: true }).lookOut, 0)
  assert.equal(a(7.8, 'queued', 0, true).lookOut, 0)
  assert.equal(a(8, 'running', 0, false).scan, 0)
  assert.ok(a(8.4, 'running', 0, false, { action: 'read', actionAge: 0.4 }).scan > 0)
  const check = a(9, 'running', 0, false, { action: 'check', actionAge: 1 })
  assert.ok(check.scan < 0 && check.rest === 0 && check.type === 0)
  assert.equal(a(10, 'running', 0, false, { action: 'check', actionAge: 2 }).scan, 0)
  assert.equal(a(11, 'running', 0, false, { action: 'change', actionAge: 0.19 }).scan, 0)
})

test('明确失败仅在新状态到达时抬手一次，首次快照、静止和中断恢复都不补播', () => {
  const update = gestures(1)
  update(0, 'error', 0, false)
  assert.equal(update(0.5, 'error', 0, false).wave, 0)
  update(1, 'running', 0, false)
  update(2, 'error', 0, false)
  assert.equal(update(2.6, 'error', 0, false).wave, 1)
  assert.equal(update(4, 'error', 0, false).wave, 0)
  assert.equal(update(6, 'error', 0, false).wave, 0)
  update(7, 'running', 0, false)
  update(8, 'error', 0, true)
  assert.equal(update(8.6, 'error', 0, false).wave, 0)
  update(9, 'running', 0, false)
  update(10, 'error', 0, false, { stopped: true })
  assert.equal(update(10.6, 'error', 0, false).wave, 0)
})

test('桌垫、键盘与鼠标之间移动时检查手掌和袖口的实际网格，落手时贴近表面', () => {
  const person = employee(0)
  const point = v()
  const nearest = { mat: Infinity, keys: Infinity, mouse: Infinity }
  for (let frame = 0; frame <= 4 * 60; frame++) {
    const time = frame / 60
    const phase = time < 0.5 ? 'idle' : time < 3 ? 'running' : 'queued'
    person.update(time, phase, 0, false, 0, undefined, {
      action: time < 2 ? 'change' : 'check',
      actionAge: time < 2 ? time - 0.5 : time - 2,
    })
    for (const { palm, lower } of person.arms) {
      for (const joint of [palm, lower]) {
        const mesh = joint.children[0]
        assert.ok(mesh instanceof T.Mesh)
        joint.updateMatrix()
        const vertices = mesh.geometry.attributes.position
        for (let j = 0; j < vertices.count; j++) {
          const { x, y, z } = point.fromBufferAttribute(vertices, j).applyMatrix4(joint.matrix)
          if (z > -0.287 || Math.abs(x) > 0.57) continue
          const mouse = ((x - 0.371) / 0.049) ** 2 + ((z + 0.46) / 0.075) ** 2
          const keys = Math.abs(x) < 0.232 && z < -0.343 && z > -0.517
          const surface = keys ? 'keys' : mouse <= 1 ? 'mouse' : 'mat'
          const height = keys ? 0.8065 : mouse <= 1 ? 0.795 + 0.024 * Math.sqrt(1 - mouse) : 0.774
          assert.ok(y >= height)
          if (joint === palm) nearest[surface] = Math.min(nearest[surface], y - height)
        }
      }
    }
  }
  for (const gap of Object.values(nearest)) assert.ok(gap < 0.005)
})

test('30 和 60 FPS 下打断、反向和返回都保持臂长，手掌与袖口高于或离开桌沿', () => {
  const person = employee(0)
  const point = v()
  for (const fps of [30, 60]) {
    person.update(0, 'idle', 0, true)
    for (let frame = 0; frame <= 9 * fps; frame++) {
      const time = frame / fps
      const direction =
        time < 2 ? 0 : time < 3.5 ? 1 : time < 4.1 ? -0.7 : time < 5.2 ? 1 : time < 6.3 ? -0.35 : 0
      person.update(time, 'running', direction, false, 0, undefined, {
        action: time < 1 ? 'change' : 'check',
        actionAge: time % 1,
      })
      for (const { upper, lower, palm } of person.arms) {
        assert.ok(Math.abs(upper.scale.y - 0.27) < 1e-7 && Math.abs(lower.scale.y - 0.27) < 1e-7)
        // The desk ends at z=-.245 and its top lies at y=.76. Test the
        // actual palm radius and the tapered forearm, not just joint centres.
        point.set(0, 0, -0.032).applyQuaternion(palm.quaternion).add(palm.position)
        assert.ok(Math.hypot(Math.max(0, point.y - 0.76) / 0.033, Math.max(0, point.z + 0.245) / 0.063) > 1)
        for (let i = 0; i <= 32; i++) {
          point.lerpVectors(lower.position, palm.position, i / 32)
          assert.ok(
            Math.hypot(Math.max(0, point.y - 0.76), Math.max(0, point.z + 0.245)) > 0.069 - (0.02 * i) / 32,
          )
        }
      }
    }
  }
})

test('刚体关节作动，减少动态时姿势不漂移，走路脚底着地，喝咖啡时杯子跟随手掌', () => {
  const person = employee(0)
  const joint = (name: string) => {
    const part = person.group.getObjectByName(name)
    assert.ok(part instanceof T.Bone)
    return part
  }
  person.update(1, 'idle', 1, true)
  assert.equal(joint('Hips').rotation.y, person.chair.getObjectByName('Swivel')!.rotation.y)
  assert.ok(joint('Mouth').scale.y > 1 && joint('Brows').position.y > 0)
  person.group.updateMatrixWorld()
  const pose = joint('Head').matrixWorld.clone()
  person.update(17, 'idle', 1, true)
  person.group.updateMatrixWorld()
  assert.ok(pose.equals(joint('Head').matrixWorld))
  const step = { rise: 1, stride: 1, phase: 0, meeting: false, drink: 0 }
  for (let i = 0; i <= 60; i++) {
    step.phase = (0.5 + i / 60) * Math.PI
    person.update(18 + i / 60, 'idle', 0, false, 0, step)
    const planted = joint('Foot.R').position
    assert.ok(Math.abs(planted.y - 0.067) < 1e-6)
    assert.ok(Math.abs(planted.z - 0.455 * (i / 60 - 0.5)) < 1e-6)
  }
  const mug = person.group.getObjectByName('Mug')!
  person.update(20, 'idle', 0, false, 0, { ...step, stride: 0, drink: 1 })
  assert.ok(mug.visible && mug.position.distanceTo(joint('Hand.R').position) < 0.1)
  person.update(21, 'idle', 0, false, 0, { ...step, stride: 0, meeting: true })
  assert.ok(!mug.visible)
})

test('目标不可达或关节引导向量与目标共线时，双段骨骼不被压扁或拉长', () => {
  const { first, second, end, reach } = limb(new T.Group(), 1, 'Upper', 'Lower', 'Tip')
  for (const target of [v(), v(0, 0, -0.3), v(0, 0, -10)]) {
    reach(v(), target, v(0, 0, -1), 0.27)
    assert.ok(Math.abs(first.scale.y - 0.27) < 1e-6)
    assert.ok(Math.abs(second.scale.y - 0.27) < 1e-6)
    assert.ok(end.position.length() < 0.54)
  }
})
