import * as T from 'three'
import { localToWorld, step, type Plan, type Seat } from './layout.js'

const clamp = T.MathUtils.clamp
export type Pose = { x: number; z: number; yaw: number; pitch: number }
export function homePose(plan: Plan): Pose {
  return { x: 0, z: plan.front - 2.41, yaw: 0, pitch: -0.205 }
}

export function walk(
  plan: Plan,
  pose: Pose,
  keys: ReadonlySet<string>,
  stick: { x: number; y: number },
  dt: number,
) {
  const key = (name: string) => Number(keys.has(name))
  const d = Math.min(dt, 0.091)
  const forward = key('KeyW') + key('ArrowUp') - key('KeyS') - key('ArrowDown') - stick.y
  const right = key('KeyD') - key('KeyA') + stick.x
  const turn = key('ArrowLeft') - key('ArrowRight')
  if (!forward && !right && !turn) return false
  pose.yaw += turn * 1.913 * d
  const distance = (d * 2.7) / Math.max(1, Math.hypot(forward, right))
  const c = Math.cos(pose.yaw),
    s = Math.sin(pose.yaw)
  step(plan, pose, (right * c - forward * s) * distance, -(right * s + forward * c) * distance)
  return true
}

export class Lens {
  readonly ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 96)
  readonly eye = new T.PerspectiveCamera(55, 1, 0.038, 70)
  readonly target = new T.Vector3()
  readonly pose: Pose
  private plan: Plan
  private frameHeight = 8
  private frameWidth = 9
  private pitch = 0.62
  private pan = { x: 0, y: 0 }
  private aspect = 1
  constructor(plan: Plan) {
    this.plan = plan
    this.pose = homePose(plan)
  }
  resize(w: number, h: number) {
    const a = (this.aspect = w / h)
    this.eye.aspect = a
    this.pitch = clamp(0.62 + 0.18 * (1.26 - a), 0.425, 0.72)
    const minHeight = 3.98 + (this.plan.rows - 1) * 3.35 * Math.sin(this.pitch)
    const minWidth = this.plan.columns === 3 ? 8.74 : this.plan.columns === 1 ? 4.83 : 6.83
    this.frameWidth = Math.max(minWidth, a * minHeight)
    this.frameHeight = this.frameWidth / a
    Object.assign(this.ortho, {
      left: -this.frameWidth / 2,
      right: this.frameWidth / 2,
      top: this.frameHeight / 2,
      bottom: -this.frameHeight / 2,
    })
    this.eye.updateProjectionMatrix()
    this.ortho.updateProjectionMatrix()
    this.nudge(0, 0)
  }
  nudge(x: number, y: number) {
    const margin = (1 - 1 / this.ortho.zoom) / 2
    this.pan.x = clamp(this.pan.x - x / this.ortho.zoom, -margin, margin)
    this.pan.y = clamp(this.pan.y + y / this.ortho.zoom, -margin, margin)
  }
  zoom(factor: number) {
    this.ortho.zoom = clamp(this.ortho.zoom * factor, 1, 2.6)
    this.ortho.updateProjectionMatrix()
    this.nudge(0, 0)
  }
  overview() {
    const { ortho: c, plan } = this
    c.rotation.set(-this.pitch, 0, 0)
    c.position.set(
      this.pan.x * this.frameWidth,
      1.218 + (this.pan.y * this.frameHeight) / Math.cos(this.pitch),
      1.675 * (plan.rows - 1),
    )
    c.translateZ(17)
    c.updateMatrixWorld()
    return c
  }
  firstPerson() {
    const c = this.eye
    c.fov = clamp(60 + Math.max(0, 1.3 - this.aspect) * 29, 60, 84)
    c.position.set(this.pose.x, 1.637, this.pose.z)
    c.rotation.set(this.pose.pitch, this.pose.yaw, 0, 'YXZ')
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    return c
  }
  desk(seat: Seat, pull = 0) {
    const c = this.eye
    const eye = localToWorld(seat, 0.827, 1.317)
    const center = localToWorld(seat, 0.071, -0.409)
    c.position.set(eye.x, 1.663, eye.z)
    c.lookAt(this.target.set(center.x, 1.04, center.z))
    c.fov = clamp(T.MathUtils.radToDeg(2 * Math.atan(0.568 / this.aspect)), 38, 90) + pull * 10
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    return c
  }
}
