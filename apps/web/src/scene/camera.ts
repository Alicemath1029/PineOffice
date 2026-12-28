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

const deskStart = { yaw: 0.83, pitch: 0.38 }
export class Lens {
  private readonly closeup = new T.PerspectiveCamera(37, 1, 0.1, 70)
  private readonly station = { ...deskStart }
  readonly ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 96)
  readonly eye = new T.PerspectiveCamera(55, 1, 0.038, 70)
  readonly pose: Pose
  private readonly centerZ: number
  private readonly orbitDiameter: number
  private readonly minimumWidth: number
  private readonly minimumHeight: number
  private frameHeight = 8
  private frameWidth = 9
  private defaultPitch = 0.62
  private pitch = this.defaultPitch
  private yaw = 0
  private alignment: { target: number; delta: number; remaining: number } | undefined
  private pan = { x: 0, y: 0 }
  private aspect = 1
  constructor(plan: Plan) {
    this.centerZ = 1.675 * (plan.rows - 1)
    // A seat sweeps a circle about the pivot. Its projected horizontal
    // excursion never exceeds this radius, regardless of yaw.
    this.orbitDiameter =
      2 * Math.max(0, ...plan.seats.map((seat) => Math.hypot(seat.x, seat.z - this.centerZ)))
    const base = plan.columns === 3 ? 8.74 : plan.columns === 1 ? 4.83 : 6.83
    this.minimumWidth = Math.max(base, this.orbitDiameter + 3.15)
    // In multi-row layouts the far monitors face away from the pivot.
    this.minimumHeight = this.orbitDiameter + (plan.rows > 1 ? 2.32 : 1.4)
    this.pose = homePose(plan)
  }
  resize(w: number, h: number) {
    const a = (this.aspect = w / h)
    this.closeup.aspect = this.eye.aspect = a
    const offset = this.pitch - this.defaultPitch
    this.defaultPitch = clamp(0.62 + 0.18 * (1.26 - a), 0.425, 0.72)
    this.pitch = clamp(this.defaultPitch + offset, 0.36, 1.29)
    this.eye.updateProjectionMatrix()
    this.frame()
  }
  private frame() {
    // Fit once per viewport. Leave room for chairs and labels at the default
    // elevation, and for the full orbit of the seat centres at steep angles.
    const minHeight = Math.max(3.72 + this.orbitDiameter * Math.sin(this.defaultPitch), this.minimumHeight)
    this.frameWidth = Math.max(this.minimumWidth, this.aspect * minHeight)
    this.frameHeight = this.frameWidth / this.aspect
    Object.assign(this.ortho, {
      left: -this.frameWidth / 2,
      right: this.frameWidth / 2,
      top: this.frameHeight / 2,
      bottom: -this.frameHeight / 2,
    })
    this.ortho.updateProjectionMatrix()
  }
  rotate(radians: number, pitchDelta = 0) {
    if (!Number.isFinite(radians) || !Number.isFinite(pitchDelta)) return
    this.cancelAlignment()
    const angle = this.yaw + radians
    this.yaw = Math.atan2(Math.sin(angle), Math.cos(angle))
    if (Math.abs(this.yaw) < 1e-8) this.yaw = 0
    this.pitch = clamp(this.pitch + pitchDelta, 0.36, 1.29)
  }
  // Snap on release only. Keeping yaw continuous during a drag lets the
  // user sweep through a quarter turn without a repeated sticking point.
  align(force = false) {
    const quarter = Math.PI / 2
    const target = Math.round(this.yaw / quarter) * quarter
    const delta = target - this.yaw
    if (!force && Math.abs(delta) > T.MathUtils.degToRad(8)) return
    this.alignment = { target, delta, remaining: 1 }
  }
  cancelAlignment() {
    this.alignment = undefined
  }
  advanceAlignment(dt: number, reducedMotion: boolean) {
    const move = this.alignment
    if (!move) return false
    move.remaining = reducedMotion ? 0 : Math.max(0, move.remaining - dt / 0.16)
    this.yaw = move.target - move.delta * move.remaining ** 3
    if (move.remaining === 0) this.cancelAlignment()
    return true
  }
  hasOrbit() {
    return (
      Math.abs(this.yaw) > 1e-6 ||
      Math.abs(this.pitch - this.defaultPitch) > 1e-6 ||
      this.ortho.zoom > 1.000001 ||
      Math.max(Math.abs(this.pan.x), Math.abs(this.pan.y)) > 1e-6
    )
  }
  resetView() {
    this.cancelAlignment()
    this.pitch = this.defaultPitch
    this.yaw = this.pan.x = this.pan.y = 0
    this.ortho.zoom = 1
    this.frame()
  }
  nudge(x: number, y: number) {
    const margin = 0.5 - 0.38 / this.ortho.zoom
    this.pan.x = clamp(this.pan.x - x / this.ortho.zoom, -margin, margin)
    this.pan.y = clamp(this.pan.y + y / this.ortho.zoom, -margin, margin)
  }
  zoom(factor: number) {
    this.ortho.zoom = clamp(this.ortho.zoom * factor, 1, 2.6)
    this.ortho.updateProjectionMatrix()
    this.nudge(0, 0)
  }
  pinch(x: number, y: number, span: number) {
    // Pointer updates arrive one at a time. Derive every frame from the
    // initial pair so clamping at 1x or 2.6x cannot turn a pan into zoom.
    const zoom = this.ortho.zoom
    const anchorX = this.pan.x + x / zoom
    const anchorY = this.pan.y - y / zoom
    return (cx: number, cy: number, distance: number) => {
      this.ortho.zoom = clamp((zoom * distance) / span, 1, 2.6)
      this.ortho.updateProjectionMatrix()
      this.pan.x = anchorX - cx / this.ortho.zoom
      this.pan.y = anchorY + cy / this.ortho.zoom
      this.nudge(0, 0)
    }
  }
  overview() {
    const c = this.ortho
    c.rotation.set(-this.pitch, this.yaw, 0, 'YXZ')
    c.position.set(0, 1.218, this.centerZ)
    // Use camera axes so dragging remains screen-aligned behind the room too.
    c.translateX(this.pan.x * this.frameWidth)
    c.translateY(this.pan.y * this.frameHeight)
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
  rotateDesk(yaw: number, pitch = 0) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return
    const next = this.station.yaw - deskStart.yaw + yaw
    this.station.yaw = deskStart.yaw + Math.atan2(Math.sin(next), Math.cos(next))
    this.station.pitch = clamp(this.station.pitch + pitch, 0.12, 1.28)
  }
  resetDesk() {
    Object.assign(this.station, deskStart)
    this.closeup.zoom = 1
  }
  deskChanged() {
    return (
      Math.abs(this.station.yaw - deskStart.yaw) > 1e-6 ||
      Math.abs(this.station.pitch - deskStart.pitch) > 1e-6 ||
      Math.abs(this.closeup.zoom - 1) > 1e-6
    )
  }
  get deskZoom() {
    return this.closeup.zoom
  }
  set deskZoom(value: number) {
    if (Number.isFinite(value)) this.closeup.zoom = clamp(value, 0.75, 1.7)
  }
  desk(seat: Seat, pull = 0) {
    // Orbit the space between employee and monitor. The near plane cuts away
    // foreground furniture without pushing the camera in or changing its FOV.
    const c = this.closeup
    const center = localToWorld(seat, 0, -0.414)
    const distance = 2.72 + pull * 0.31
    c.rotation.set(-this.station.pitch, seat.yaw + this.station.yaw, 0, 'YXZ')
    c.position.set(center.x, 1.127, center.z)
    c.translateZ(distance)
    c.near = distance - 1.43
    c.fov = clamp(T.MathUtils.radToDeg(2 * Math.atan(0.405 / this.aspect)), 36.5, 91)
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    return c
  }
}
