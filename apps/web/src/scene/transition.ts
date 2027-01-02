import * as T from 'three'
import { localToWorld, type Point, type Seat } from './layout.js'
import { deskDistance, overviewDistance } from './camera.js'
import { setProjection } from './projection.js'

type View = T.OrthographicCamera | T.PerspectiveCamera

// A standing visitor needs a wider shot. Keep the user's orbit fixed to
// the desk, so the turning of a walking character never spins the camera.
export function followVisitor(camera: T.PerspectiveCamera, seat: Seat, person: Point, rise: number) {
  if (rise <= 0) return deskDistance
  const pivot = localToWorld(seat, 0, -0.414)
  camera.position.x += (person.x - pivot.x) * rise
  camera.position.z += (person.z - pivot.z) * rise
  camera.position.y -= 0.14 * rise
  camera.translateZ(0.93 * rise)
  camera.updateMatrixWorld()
  return deskDistance + 0.93 * rise
}

function framing(camera: View, distance: number, overview: number) {
  // Measure the actual focal plane, including any zoom, pan and interrupted move.
  const p = camera.projectionMatrix.elements
  const w = p[15] - distance * p[11]
  // The centre of the screen can lie well below the optical axis. Measure
  // the lens shift in scene units at the pivot, undoing the clip-W factor.
  const shiftX = (p[12] - distance * p[8]) / p[0]
  const shiftY = (p[13] - distance * p[9]) / p[5]
  return {
    center: new T.Vector3(-shiftX, -shiftY, -distance)
      .applyQuaternion(camera.quaternion)
      .add(camera.position),
    rotation: new T.Euler().setFromQuaternion(camera.quaternion, 'YXZ'),
    halfHeight: w / p[5],
    aspect: p[5] / p[0],
    shiftX,
    shiftY,
    perspective: (-distance * p[11]) / w,
    overview,
    distance,
    near: camera.near,
    far: camera.far,
  }
}

// Keep the endpoints untouched. In particular, the overview may have an
// arbitrary orbit and pan that need to survive several consecutive visits.
export class CameraMove {
  private readonly transient = new T.PerspectiveCamera()
  private start?: ReturnType<typeof framing>
  private elapsed = 0
  private distance = overviewDistance
  private wide = 1
  private crossing = false
  get active() {
    return !!this.start
  }
  // The studio overview and the desk both use perspective. Keep the
  // window blend independent of the projection, even across redirections.
  get overviewMix() {
    return this.wide
  }
  begin(camera: View, crossing = false) {
    this.start = framing(camera, this.distance, this.wide)
    this.crossing = crossing
    this.elapsed = 0
  }
  cancel() {
    this.start = undefined
  }
  frame(
    target: View,
    distance: number,
    dt: number,
    overview = target instanceof T.OrthographicCamera,
  ): View {
    this.elapsed += Math.max(0, dt)
    const a = this.start
    const time = this.elapsed / 0.62
    if (!a || time >= 1) {
      this.cancel()
      this.distance = distance
      this.wide = Number(overview)
      return target
    }
    const b = framing(target, distance, Number(overview))
    const move = T.MathUtils.smootherstep(time, 0, 0.91)
    const zoom = T.MathUtils.smootherstep(time, 0.07, 1)
    const mix = (x: number, y: number) => T.MathUtils.lerp(x, y, zoom)
    this.wide = mix(a.overview, b.overview)
    // Ease back and lift the eye on a lateral visit, especially when
    // skipping a seat. Both ends and their first derivatives stay fixed.
    const span = this.crossing ? Math.min(1.8, a.center.distanceTo(b.center) * 0.3) : 0
    const lift = span * Math.sin(Math.PI * move) ** 2
    const d = (this.distance = mix(a.distance, distance) + lift)
    const c = this.transient
    // Interpolating quaternions would bank the horizon when turning to a
    // desk on the opposite side at a different pitch. Take the shorter yaw.
    const yaw = b.rotation.y - a.rotation.y
    const pitch = T.MathUtils.lerp(a.rotation.x, b.rotation.x, move)
    c.rotation.set(
      pitch - Math.min(0.26 * lift, Math.max(0, 1.35 + pitch)),
      a.rotation.y + Math.atan2(Math.sin(yaw), Math.cos(yaw)) * move,
      0,
      'YXZ',
    )
    // Track the visible centre throughout the flight. Interpolating the
    // image offset separately from zoom would make a shifted view bob.
    const x = T.MathUtils.lerp(a.shiftX, b.shiftX, move)
    const y = T.MathUtils.lerp(a.shiftY, b.shiftY, move)
    c.position.lerpVectors(a.center, b.center, move)
    c.translateX(x)
    c.translateY(y)
    c.translateZ(d)
    c.updateMatrixWorld()
    const height = Math.exp(mix(Math.log(a.halfHeight), Math.log(b.halfHeight))) * (1 + lift * 0.42)
    const k = mix(a.perspective, b.perspective)
    c.near = mix(a.near, b.near)
    c.far = mix(a.far, b.far)
    setProjection(c, b.aspect, height, d, k, x / (b.aspect * height), y / height)
    return c
  }
}
