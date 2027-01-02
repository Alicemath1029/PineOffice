import * as T from 'three'
import { localToWorld, step, walkEntry, type Plan, type Seat } from './layout.js'
import { setProjection } from './projection.js'
import {
  blendFrame,
  fitRoom,
  interiorFrame,
  occupiedSeats,
  pivotHeight,
  roomEnvelope,
  workstationWidth,
} from './framing.js'

const clamp = T.MathUtils.clamp
export type Pose = { x: number; z: number; yaw: number; pitch: number }
export function homePose(plan: Plan): Pose {
  return { ...walkEntry(plan), yaw: 0, pitch: -0.205 }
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

export const overviewDistance = 17
export const deskDistance = 2.72
const deskStart = { yaw: 0.782, pitch: 0.291 }
// The orbit control stores the whole-room pitch. In a working view its
// resting value corresponds to a level lens shifted down onto the desks.
const minimumPitch = 0.36
const maximumPitch = 1.29
const studioPitch = T.MathUtils.degToRad(27)
const portraitPitch = T.MathUtils.degToRad(25)

type Framing = {
  yaw: number
  pitch: number
  zoom: number
  x: number
  y: number
  room: number
  crop: ReturnType<typeof interiorFrame>
}
type WorkView = Pick<Framing, 'zoom' | 'x' | 'y'>
export type RoomView = { yaw: number; pitch?: number; work: WorkView }
export class Lens {
  private readonly interior = new T.PerspectiveCamera(27, 1, 0.05, 40)
  private resting: Framing['crop']
  private home: Framing['crop']
  private seats: Seat[]
  private meeting = false
  private distance = overviewDistance
  private frameWidth = 1
  private readonly closeup = new T.PerspectiveCamera(37, 1, 0.1, 70)
  private readonly station = { ...deskStart }
  private readonly ortho = new T.OrthographicCamera(-1, 1, 1, -1, 0.05, 40)
  private zoomFactor = 1
  readonly eye = new T.PerspectiveCamera(55, 1, 0.038, 70)
  readonly pose: Pose
  private readonly centerZ: number
  private readonly envelope: ReturnType<typeof roomEnvelope>
  private width = 1440
  private height = 900
  private room = 0
  private work?: WorkView
  private readonly defaultPitch: number
  private pitch: number
  private yaw = 0
  private alignment: { target: number; delta: number; remaining: number } | undefined
  private adjustment?: { desk: boolean; from: Framing; to: Framing; time: number; duration: number }
  private pan = { x: 0, y: 0 }
  private aspect = this.width / this.height
  private narrow = false
  constructor(private readonly plan: Plan) {
    this.envelope = roomEnvelope(plan)
    this.centerZ = 1.675 * (plan.rows - 1)
    this.defaultPitch = plan.columns === 1 && plan.rows > 1 ? portraitPitch : studioPitch
    this.pitch = this.defaultPitch
    this.seats = plan.seats
    this.resting = this.home = this.compose()
    this.pose = homePose(plan)
  }
  private compose() {
    return interiorFrame(this.width, this.height, this.plan, this.centerZ, this.seats, this.meeting)
  }
  setOccupied(indices: readonly number[], meeting = false, duration = 0) {
    const visible = occupiedSeats(this.plan, indices)
    // Keep the usual room-wide shot for a team or a discussion.
    const seats = meeting || visible.length >= 3 ? this.plan.seats : visible
    if (
      meeting === this.meeting &&
      seats.length === this.seats.length &&
      seats.every((s, i) => s === this.seats[i])
    )
      return
    this.seats = seats
    this.meeting = meeting
    this.home = this.compose()
    // A manual orbit owns the camera until the user resets the view.
    if (this.manualView() || this.alignment) return
    const move = this.adjustment
    if (move?.desk) {
      // Update the return destination without cancelling a close-up gesture.
      this.resting = this.home
      return
    }
    if (move && move.from.crop === move.to.crop) return
    this.adjust(false, duration, () => {
      this.resting = this.home
    })
  }
  resize(w: number, h: number) {
    this.stopAdjustment()
    this.width = w
    this.height = h
    this.aspect = w / h
    this.narrow = w <= 625
    this.closeup.aspect = this.eye.aspect = this.aspect
    this.resting = this.home = this.compose()
    this.eye.updateProjectionMatrix()
    this.frame()
  }
  private frame() {
    const t = Math.max(0, this.pitch - this.defaultPitch) / (maximumPitch - this.defaultPitch)
    const tilt = maximumPitch * t
    const perspective = 1 - this.room
    const pitch = T.MathUtils.lerp(this.pitch, tilt, perspective)
    const { distance, height, width, corners, side, halfDepth, halfWidth } = this.resting
    // Let the long side of a bank of desks enter the frame as it turns.
    const across = Math.abs(Math.sin(this.yaw))
    const depth = this.plan.studio
      ? 3.4 * across + 0.7
      : halfDepth * Math.abs(Math.cos(this.yaw)) + halfWidth * across + 1.2
    const work = Math.max(
      width,
      this.yaw ? workstationWidth(corners, this.yaw, distance, side) : 0,
      this.aspect * (height + 2 * depth * Math.sin(tilt)),
    )
    const fit = this.room
      ? fitRoom(this.envelope, this.centerZ, this.yaw, this.pitch, this.width, this.height)
      : null
    this.frameWidth = fit ? T.MathUtils.lerp(work, fit.width, this.room) : work
    const frameHeight = this.frameWidth / this.aspect
    const shift = side * perspective
    const x = (fit?.x ?? 0) * this.room + (2 * shift) / this.frameWidth - 2 * this.pan.x
    const y = T.MathUtils.lerp(this.resting.lift, fit?.y ?? 0, this.room) - 2 * this.pan.y
    const d = (this.distance = T.MathUtils.lerp(overviewDistance, distance, perspective))
    const rise =
      this.resting.rise *
      Math.min(1, this.pitch / this.defaultPitch) *
      (1 - T.MathUtils.smoothstep(t, 0, 0.55)) *
      perspective
    const camera = perspective ? this.interior : this.ortho
    const zoom = (camera.zoom = this.zoomFactor)
    camera.rotation.set(-pitch, this.yaw, 0, 'YXZ')
    camera.position.set(
      this.resting.x * perspective,
      pivotHeight,
      T.MathUtils.lerp(this.centerZ, this.resting.z, perspective),
    )
    camera.translateX(shift)
    camera.translateY(rise)
    camera.translateZ(d)
    camera.updateMatrixWorld()
    if (camera instanceof T.PerspectiveCamera) {
      // Raise the eye, then shift the image plane back onto the team.
      // This keeps window mullions vertical without stretching the room.
      camera.aspect = this.aspect
      camera.fov = T.MathUtils.radToDeg(2 * Math.atan(frameHeight / (2 * d)))
      const offsetY = y + (2 * rise) / frameHeight
      if (perspective === 1) {
        camera.setViewOffset(
          this.width,
          this.height,
          (-x * zoom * this.width) / 2,
          (offsetY * zoom * this.height) / 2,
          this.width,
          this.height,
        )
      } else {
        setProjection(
          camera,
          this.aspect,
          frameHeight / (2 * zoom),
          d,
          perspective,
          x * zoom,
          offsetY * zoom,
        )
      }
    } else {
      const ortho = this.ortho
      ortho.left = ((-1 - x) * this.frameWidth) / 2
      ortho.right = ((1 - x) * this.frameWidth) / 2
      ortho.top = ((1 - y) * frameHeight) / 2
      ortho.bottom = ((-1 - y) * frameHeight) / 2
      ortho.updateProjectionMatrix()
    }
    return camera
  }
  get wholeRoom() {
    return !!this.work
  }
  // A change of floor plan invalidates the old room bounds. Carry the
  // direction over, then fit the new walls at their native scale.
  roomView(): RoomView | undefined {
    if (!this.work) return
    const target = this.adjustment?.desk === false ? this.adjustment.to : undefined
    const yaw = target?.yaw ?? this.alignment?.target ?? this.yaw
    const pitch = target?.pitch ?? this.pitch
    const home = yaw === 0 && pitch === this.defaultPitch
    return { yaw, pitch: home ? undefined : pitch, work: this.work }
  }
  restoreRoom(view: RoomView) {
    this.work = view.work
    this.room = 1
    this.yaw = view.yaw
    this.pitch = clamp(view.pitch ?? this.defaultPitch, minimumPitch, maximumPitch)
  }
  get pixelsPerUnit() {
    return (this.width * this.zoomFactor) / this.frameWidth
  }
  get overviewZoom() {
    return this.zoomFactor
  }
  get focusDistance() {
    return this.distance
  }
  toggleWholeRoom() {
    if (!this.work) {
      this.work = { zoom: this.zoomFactor, ...this.pan }
      this.room = 1
      this.zoomFactor = 1
      this.pan.x = this.pan.y = 0
    } else {
      this.room = 0
      this.zoomFactor = this.work.zoom
      this.pan.x = this.work.x
      this.pan.y = this.work.y
      this.work = undefined
      if (!this.manualView()) this.resting = this.home
    }
  }
  diagonal() {
    this.cancelAlignment()
    this.yaw = Math.PI / 4
  }
  rotate(radians: number, pitchDelta = 0) {
    if (!Number.isFinite(radians) || !Number.isFinite(pitchDelta)) return
    this.cancelAlignment()
    const angle = this.yaw + radians
    this.yaw = Math.atan2(Math.sin(angle), Math.cos(angle))
    if (Math.abs(this.yaw) < 1e-8) this.yaw = 0
    this.pitch = clamp(this.pitch + pitchDelta, minimumPitch, maximumPitch)
  }
  // Snap on release only. Keeping yaw continuous during a drag lets the
  // user sweep through a quarter turn without a repeated sticking point.
  align(force = false) {
    const step = force ? Math.PI / 2 : Math.PI / 4
    const index = Math.round(this.yaw / step)
    const target = index * step
    const delta = target - this.yaw
    // A small deviation is conspicuous along the studio's long exposed sides.
    const tolerance = index % 2 ? 6 : 13
    if (!force && Math.abs(delta) > T.MathUtils.degToRad(tolerance)) return
    this.alignment = { target, delta, remaining: 1 }
  }
  cancelAlignment() {
    this.alignment = undefined
  }
  private read(desk: boolean): Framing {
    return desk
      ? { ...this.station, zoom: this.deskZoom, x: 0, y: 0, room: 0, crop: this.resting }
      : {
          yaw: this.yaw,
          pitch: this.pitch,
          zoom: this.zoomFactor,
          ...this.pan,
          room: this.room,
          crop: this.resting,
        }
  }
  private apply(desk: boolean, view: Framing) {
    if (desk) {
      this.station.yaw = view.yaw
      this.station.pitch = view.pitch
      this.deskZoom = view.zoom
    } else {
      this.yaw = view.yaw
      this.pitch = view.pitch
      this.pan.x = view.x
      this.pan.y = view.y
      this.zoomFactor = view.zoom
      this.room = view.room
      this.resting = view.crop
    }
  }
  // Accumulate a sequence of wheel ticks / key presses at the intended
  // destination. Rebase its animation on the last *displayed* frame.
  adjust(desk: boolean, duration: number, change: () => void) {
    this.cancelAlignment()
    const from = this.read(desk)
    if (this.adjustment?.desk === desk) this.apply(desk, this.adjustment.to)
    this.adjustment = undefined
    change()
    if (!duration) return
    this.adjustment = { desk, from, to: this.read(desk), time: 0, duration }
    this.apply(desk, from)
  }
  stopAdjustment(finish = false) {
    const move = this.adjustment
    if (move && (finish || move.from.room !== move.to.room)) this.apply(move.desk, move.to)
    this.adjustment = undefined
  }
  advanceAdjustment(dt: number) {
    const move = this.adjustment
    if (!move) return false
    move.time += dt
    if (move.time >= move.duration) {
      this.stopAdjustment(true)
      return true
    }
    const { from, to } = move
    const t =
      from.crop === to.crop
        ? 1 - (1 - move.time / move.duration) ** 3
        : T.MathUtils.smoothstep(move.time, 0, move.duration)
    const delta = to.yaw - from.yaw
    // The focal plane scales with inverse zoom. Interpolate that same
    // quantity as pan to hold a pointer anchor fixed throughout the move.
    this.apply(move.desk, {
      yaw: from.yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * t,
      pitch: T.MathUtils.lerp(from.pitch, to.pitch, t),
      room: T.MathUtils.lerp(from.room, to.room, t),
      x: T.MathUtils.lerp(from.x, to.x, t),
      y: T.MathUtils.lerp(from.y, to.y, t),
      zoom: 1 / T.MathUtils.lerp(1 / from.zoom, 1 / to.zoom, t),
      crop: blendFrame(from.crop, to.crop, t),
    })
    return true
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
    return this.manualView() || (!this.adjustment && this.resting !== this.home)
  }
  private manualView() {
    return (
      this.wholeRoom ||
      Math.abs(this.yaw) > 1e-6 ||
      Math.abs(this.pitch - this.defaultPitch) > 1e-6 ||
      this.zoomFactor > 1.000001 ||
      Math.max(Math.abs(this.pan.x), Math.abs(this.pan.y)) > 1e-6
    )
  }
  resetView() {
    this.cancelAlignment()
    this.work = undefined
    this.room = 0
    this.pitch = this.defaultPitch
    this.yaw = 0
    this.pan.x = this.pan.y = 0
    this.zoomFactor = 1
    this.resting = this.home
    this.frame()
  }
  nudge(x: number, y: number) {
    const margin = 0.5 - 0.38 / this.zoomFactor
    this.pan.x = clamp(this.pan.x - x / this.zoomFactor, -margin, margin)
    this.pan.y = clamp(this.pan.y + y / this.zoomFactor, -margin, margin)
  }
  zoom(factor: number, x = 0, y = 0) {
    const old = this.zoomFactor
    this.zoomFactor = clamp(old * factor, 1, 2.6)
    const delta = 1 / old - 1 / this.zoomFactor
    this.pan.x += x * delta
    this.pan.y -= y * delta
    this.nudge(0, 0)
  }
  pinch(x: number, y: number, span: number) {
    // Pointer updates arrive one at a time. Derive every frame from the
    // initial pair so clamping at 1x or 2.6x cannot turn a pan into zoom.
    const zoom = this.zoomFactor
    const anchorX = this.pan.x + x / zoom
    const anchorY = this.pan.y - y / zoom
    return (cx: number, cy: number, distance: number) => {
      this.zoomFactor = clamp((zoom * distance) / span, 1, 2.6)
      this.pan.x = anchorX - cx / this.zoomFactor
      this.pan.y = anchorY + cy / this.zoomFactor
      this.nudge(0, 0)
    }
  }
  overview() {
    return this.frame()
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
  get targetDeskZoom() {
    return this.adjustment?.desk ? this.adjustment.to.zoom : this.deskZoom
  }
  set deskZoom(value: number) {
    if (Number.isFinite(value)) this.closeup.zoom = clamp(value, 0.75, 1.7)
  }
  desk(seat: Seat) {
    // Orbit the space between employee and monitor. The near plane cuts away
    // foreground furniture without pushing the camera in or changing its FOV.
    const c = this.closeup
    const center = localToWorld(seat, 0, -0.414)
    const distance = deskDistance
    // The right-hand desk faces inwards. Approach from the open aisle,
    // keeping the screen opposite the face instead of looking into the wall.
    const reverse = (this.plan.studio && seat.x > 1) || (this.plan.inward && seat.x > 0)
    const azimuth = this.station.yaw - (reverse ? deskStart.yaw + 0.763 : 0)
    c.rotation.set(-this.station.pitch, seat.yaw + azimuth, 0, 'YXZ')
    c.position.set(center.x, 1.127, center.z)
    // Leave the hands and keyboard clear of the narrow two-row action sheet.
    if (this.narrow) c.translateY(-0.11)
    c.translateZ(distance)
    c.near = distance - 1.43
    const width = this.aspect < 0.84 ? 1.68 : 2.32
    const height = Math.max(1.65, width / this.aspect)
    c.fov = Math.min(91, T.MathUtils.radToDeg(2 * Math.atan(height / (2 * distance))))
    c.updateProjectionMatrix()
    c.updateMatrixWorld()
    return c
  }
}
