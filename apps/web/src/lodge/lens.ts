import * as T from 'three'
import { occupiedSeats } from '../scene/framing.js'
import { localToWorld, lounge, type Plan } from '../scene/layout.js'
import { setProjection } from '../scene/projection.js'
import { openings, type Elevation } from './geometry.js'

type Destination = T.PerspectiveCamera | T.OrthographicCamera
const { lerp, smoothstep } = T.MathUtils

// The building's window is a crop of the *device's* room. Look along
// the side of a portrait aisle so the same desks fit the wide opening.
export function lodgeLens(plan: Plan, meeting = false, occupied?: readonly number[]) {
  const seats = occupiedSeats(plan, occupied)
  const study = !meeting && seats.length < plan.seats.length && seats.length <= 2
  const aisle = plan.rows > plan.columns && !(study && seats.length === 1)
  const grid = plan.rows > 1 && plan.columns > 1 && (!study || Math.abs(seats[0].z - seats.at(-1)!.z) > 2)
  // For a long room look across the aisle. Face the window squarely on
  // desktop, raising the eye to separate successive rows of monitors.
  const yaw = aisle ? (meeting ? -1.43 : grid ? -1.06 : -1.44) : 0
  const centerZ = plan.inward ? 1.675 * (plan.rows - 1) : (plan.seats.at(-1)?.z ?? 0) / 2
  const center = new T.Vector3(0, grid && !aisle ? 0.98 : 1.02, centerZ + (meeting && aisle ? 1.68 : 0))
  if (study) {
    const first = localToWorld(seats[0], 0, -0.45)
    const last = localToWorld(seats.at(-1)!, 0, -0.45)
    center.x = (first.x + last.x) / 2
    center.z = (first.z + last.z) / 2
  }
  const rowDistance = plan.inward ? 10.6 : 7.24
  const startDistance = aisle
    ? meeting
      ? 8.7
      : 10
    : grid
      ? rowDistance
      : plan.studio || plan.inward
        ? 9.65
        : 7.6
  const rise = meeting ? (aisle || grid ? 2.4 : 1.57) : grid ? (plan.inward ? 3.2 : 2.65) : 1.95
  const perspective = aisle && grid && !meeting ? 0.38 : 1
  const camera = new T.PerspectiveCamera()
  const focus = new T.Vector3(),
    turn = new T.Euler(),
    point = new T.Vector3()
  // A meeting retains the desks and includes the outer standing positions
  // by the sofa. Lower legs may be hidden there by the coffee table.
  const marks = seats.map((s) => ({ top: new T.Vector3(s.x, 1.66, s.z), visible: 1.55 }))
  // While turning down a long aisle, the nearest display can cross the
  // window jamb even when its chair is several pixels inside the opening.
  const displays = aisle
    ? seats.flatMap((seat) =>
        [-0.57, 0.57].map((edge) => {
          const p = localToWorld(seat, edge, -0.89)
          return new T.Vector3(p.x, 1.51, p.z)
        }),
      )
    : []
  if (meeting)
    for (const i of [4, 5]) {
      const s = lounge(plan, i)
      marks.push({ top: new T.Vector3(s.x, 2.08, s.z), visible: 1.19 })
    }

  function project(
    width: number,
    height: number,
    travel: number,
    target: Destination,
    distance: number,
    outsideScale = height / 1.3,
    indoorHeight = height,
  ) {
    const t = T.MathUtils.clamp(travel, 0, 1)
    const aspect = width / height
    const m = target.projectionMatrix.elements
    const w = m[15] - distance * m[11]
    const x = (m[12] - distance * m[8]) / m[0],
      y = (m[13] - distance * m[9]) / m[5]
    focus.set(-x, -y, -distance).applyQuaternion(target.quaternion).add(target.position)
    turn.setFromQuaternion(target.quaternion, 'YXZ')
    // Stay level during the turn, including the wall-facing end of an orbit.
    const delta = turn.y - yaw
    const turnProgress = aisle ? smoothstep(t, 0, 0.87) : t
    camera.rotation.set(
      turn.x * t,
      yaw + Math.atan2(Math.sin(delta), Math.cos(delta)) * turnProgress,
      turn.z * t,
      'YXZ',
    )
    const d = lerp(startDistance, distance, t)
    const shiftX = x * t,
      shiftY = lerp(rise, y, t)
    const k = lerp(perspective, (-distance * m[11]) / w, t)
    camera.position.lerpVectors(center, focus, t)
    camera.translateX(shiftX)
    camera.translateY(shiftY)
    camera.translateZ(d)
    camera.near = lerp(0.05, target.near, t)
    camera.far = lerp(40, target.far, t)
    camera.aspect = aspect
    if (t === 1) {
      camera.position.copy(target.position)
      camera.quaternion.copy(target.quaternion)
      camera.projectionMatrix.copy(target.projectionMatrix)
      camera.projectionMatrixInverse.copy(target.projectionMatrixInverse)
      camera.updateMatrixWorld()
      return camera
    }
    camera.updateMatrixWorld()
    // Reserve a margin over the heads for the nameplates. Fit in camera
    // space, since the jambs clip the viewport as the camera passes through.
    let fit = 1.26
    for (const { top, visible } of marks) {
      point.copy(top).applyMatrix4(camera.matrixWorldInverse)
      const divisor = Math.max(0.25, 1 - k - (point.z * k) / d)
      const px = point.x / divisor + shiftX,
        py = point.y / divisor + shiftY
      fit = Math.max(
        fit,
        (Math.abs(px) + (aisle ? 1.27 : 0.96)) / aspect,
        py + 0.68,
        -py + Math.min(top.y / divisor, visible),
      )
    }
    for (const edge of displays) {
      point.copy(edge).applyMatrix4(camera.matrixWorldInverse)
      const divisor = Math.max(0.25, 1 - k - (point.z * k) / d)
      fit = Math.max(fit, (Math.abs(point.x / divisor + shiftX) + 0.08) / aspect)
    }
    // A visit to a desk or a walk can put other stations behind the eye.
    // Release their framing constraint before the near plane crosses them.
    const release = distance < 4 ? smoothstep(t, 0, 0.36) : smoothstep(t, 0.68, 1)
    // Interpolate the projected scale in pixels. The selected window stays
    // clipped to the device until the lintel crosses the screen edge. Blending
    // only the field of view would briefly zoom in as the camera pulls away.
    const crop =
      t === 0
        ? 1.3
        : height / Math.exp(lerp(Math.log(outsideScale), Math.log((indoorHeight * m[5]) / w), t))
    const halfHeight = Math.max(crop, fit * (1 - release))
    setProjection(camera, aspect, halfHeight, d, k, shiftX / (aspect * halfHeight), shiftY / halfHeight)
    return camera
  }
  let elevation: Elevation | undefined
  let windowScale = 0
  function frame(
    width: number,
    height: number,
    travel: number,
    target: Destination,
    distance: number,
    portal?: Elevation,
  ) {
    if (!portal || travel === 0 || travel === 1) return project(width, height, travel, target, distance)
    // Wider rooms and taller storeys can be limited by the horizontal fit.
    // Measure that endpoint once per layout before moving the shared camera.
    if (portal !== elevation) {
      const opening = openings(portal)[0]
      const outside = project(opening.width, opening.height, 0, target, distance)
      windowScale = opening.height * outside.projectionMatrix.elements[5]
      elevation = portal
    }
    return project(width, height, travel, target, distance, windowScale, portal.h)
  }
  return { frame }
}
