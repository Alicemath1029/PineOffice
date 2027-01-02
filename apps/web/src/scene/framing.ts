import { MathUtils } from 'three'
import { localToWorld, lounge, portraitLayout, type Plan, type Point, type Seat } from './layout.js'

// Share the actual timber outline with the renderer. The surrounding
// terrace and the removable roof are excluded from the room fit.
export function roomEnvelope(plan: Plan) {
  return {
    halfWidth: plan.halfWidth + 0.155,
    back: plan.back - 0.135,
    front: plan.front + 0.135,
    floor: -0.048,
    beam: 4.16,
  }
}

export const pivotHeight = 1.218

// Measured on the focal plane through the team. A longer lens moderates
// the size difference between the first and last desks in a single aisle.
export const studioView = { distance: 10.2, eye: 3.15, width: 9.26, height: 4.823 }
export const aisleView = { distance: 20, eye: 9.4, width: 4.4, height: 7.2 }

// Anchor order is stable even when people leave and return. An empty
// office keeps its shared desk in view, without inventing an occupant.
export function occupiedSeats(plan: Plan, indices?: readonly number[]) {
  if (!indices) return plan.seats
  const seats = plan.seats.filter((_, i) => indices.includes(i))
  return seats.length ? seats : plan.seats.slice(0, 1)
}

// Look between the chair and keyboard. Move the eye partway across the
// room and shift the image plane the rest of the way, keeping the window
// square. A second desk further down the aisle needs a higher, longer lens.
function studyView(seats: Seat[], portrait: boolean, aspect: number) {
  if (seats.length === 1) {
    const chair = seats[0]
    const aim = localToWorld(chair, 0, portrait ? -0.72 : -0.5)
    return {
      ...aim,
      side: (portrait ? 0 : chair.x * 0.5) - aim.x,
      distance: portrait ? 10.5 : 9.65,
      eye: portrait ? 4.05 : 3.2,
      width: portrait ? 2.85 : MathUtils.lerp(3.05, 6.12, MathUtils.smoothstep(aspect, 0.75, 1.65)),
      height: 3.28,
    }
  }
  const [a, b] = seats
  const depth = Math.abs(a.z - b.z)
  const spread = portrait ? MathUtils.smoothstep(depth, 3.6, 10) : MathUtils.smoothstep(depth, 1.3, 3.3)
  return {
    x: (a.x + b.x) / 2,
    z: (a.z + b.z) / 2,
    side: 0,
    distance: portrait ? MathUtils.lerp(14.8, 26.4, spread) : MathUtils.lerp(11, 13.4, spread),
    eye: portrait ? MathUtils.lerp(7.3, 10.65, spread) : MathUtils.lerp(3.54, 5.88, spread),
    width: portrait ? 4.22 : 7.22,
    height: portrait ? 6.5 : 3.85,
  }
}

// Each additional row needs a longer lens and a higher eye to see over the
// monitors. The optical axis stays normal to the rear wall at every depth.
export function interiorView({ studio, rows, columns, inward }: Plan) {
  if (studio) return studioView
  if (inward && columns === 2)
    return rows === 1
      ? { distance: 10.2, eye: 3.25, width: 8.12, height: 4.97 }
      : { distance: 13.4, eye: 5.88, width: 9.52, height: 6.18 }
  if (inward)
    return rows === 2
      ? { distance: 14.8, eye: 7.3, width: 4.34, height: 6.5 }
      : { distance: 26.4, eye: 10.65, width: 5.1, height: 9.5 }
  const width = columns === 1 ? 3.65 : columns === 2 ? 6.68 : 9.5
  if (rows === 1) return { distance: 9.6, eye: studioView.eye, width, height: 4.4 }
  if (rows === 2)
    return columns === 1
      ? { distance: 13.36, eye: 6.8, width, height: 5.56 }
      : { distance: 10.4, eye: 4.7, width, height: 5.14 }
  if (rows === 3) return columns === 1 ? aisleView : { ...aisleView, width }
  return { distance: 26.4, eye: 9.9, width, height: 8.1 }
}

// Reserve space for the far nameplate and nearest chair in the same
// projection used by the renderer. Keep the lift fixed during drags.
export function interiorFrame(
  width: number,
  height: number,
  plan: Plan,
  centerZ: number,
  seats = plan.seats,
  meeting = false,
) {
  const aisle = plan.columns === 1 && plan.rows > 1
  const study =
    !meeting && seats.length && seats.length <= 2
      ? studyView(seats, aisle || portraitLayout(seats.length, width, height), width / height)
      : null
  const view = study ?? interiorView(plan)
  // Existing one- and two-person offices already centre their whole layout.
  const focus = study && seats.length < plan.seats.length ? study : { x: 0, z: centerZ, side: 0 }
  // The last two meeting positions are in front of the nearest desk.
  // A slightly lower eye compresses the long aisle without tilting it.
  const gathering = meeting && plan.seats.length === 4
  const { distance } = view
  const eye = gathering ? (aisle ? 7.95 : Math.min(view.eye, 5.2)) : view.eye
  const project = (y: number, z: number) => eye - pivotHeight + ((y - eye) * distance) / (distance - z)
  const upper =
    plan.inward || study
      ? Math.max(...seats.map((s) => project(plan.inward ? 1.92 : 2.075, s.z - focus.z)))
      : plan.studio
        ? project(1.97, -1.15)
        : project(2.075, -centerZ - 0.421)
  const chair =
    plan.inward || study
      ? Math.max(...seats.map((s) => -project(0, s.z - focus.z + 0.4)))
      : -project(0, plan.studio ? 1.17 : centerZ + 0.34)
  const lower = gathering ? Math.max(chair, -project(0, lounge(plan, 4).z + 0.22 - focus.z)) : chair
  const above =
    gathering && height > 700 ? Math.min(182, 112 + (height - 700) / 2) : Math.min(112, height * 0.25)
  const below = gathering
    ? height <= 540
      ? 85
      : width > 1050
        ? 112
        : height <= 700
          ? 182
          : 205
    : aisle
      ? height <= 700
        ? 171
        : 198
      : width > 1050 || height <= 540
        ? 85
        : 191
  const room = Math.max(height * 0.4, height - above - below)
  const unit = Math.min(width / view.width, height / view.height, room / (upper + lower))
  const target = study ? (2 * (pivotHeight - 1.02) * unit) / height : aisle ? 0 : 0.054
  const min = (2 * (lower * unit + below)) / height - 1
  const max = 1 - (2 * (upper * unit + above)) / height
  const lift = Math.min(max, Math.max(target, min))
  // At the opening, perspective magnifies the wall by d / (d - front).
  // Move the eye closer on wide screens so both sides reach the frame.
  const half = height / (2 * unit)
  const halfSpan = width / (2 * unit)
  const eyeX = focus.x + focus.side
  const rise = eye - pivotHeight
  const coverage = Math.max(
    1,
    (halfSpan - focus.side) / (plan.halfWidth - eyeX),
    (halfSpan + focus.side) / (plan.halfWidth + eyeX),
    (half * (1 + lift) + rise - (gathering ? below / unit : 0)) / eye,
    eye < 4.1 ? (half * (1 - lift) - rise) / (4.1 - eye) : 0,
  )
  const front = plan.front - focus.z
  const d = coverage > 1 ? Math.min(distance, (front * coverage) / (coverage - 1)) : distance
  const corners = plan.studio && !study ? [] : workstationCorners(plan, seats, focus)
  return {
    x: focus.x,
    z: focus.z,
    side: focus.side,
    corners,
    width: Math.max(width / unit, workstationWidth(corners, 0, d, focus.side)),
    halfDepth: study ? Math.abs(seats[0].z - seats.at(-1)!.z) / 2 : centerZ,
    halfWidth: study ? Math.abs(seats[0].x - seats.at(-1)!.x) / 2 + 1.25 : plan.halfWidth,
    lift,
    distance: d,
    rise,
    height: view.height,
  }
}

type Frame = ReturnType<typeof interiorFrame>
export function blendFrame(from: Frame, to: Frame, t: number): Frame {
  if (from === to || t === 0) return from
  const { lerp } = MathUtils
  // Resetting a rotated phone can change the subject from one desk to
  // the full aisle. Grow the projected bounds with the new view to avoid
  // fitting the broadside of the entire aisle on the very first frame.
  const corners = Array.from({ length: Math.max(from.corners.length, to.corners.length) }, (_, i) => ({
    x: lerp(from.corners[i]?.x ?? 0, to.corners[i]?.x ?? 0, t),
    z: lerp(from.corners[i]?.z ?? 0, to.corners[i]?.z ?? 0, t),
  }))
  return {
    x: lerp(from.x, to.x, t),
    z: lerp(from.z, to.z, t),
    side: lerp(from.side, to.side, t),
    halfDepth: lerp(from.halfDepth, to.halfDepth, t),
    halfWidth: lerp(from.halfWidth, to.halfWidth, t),
    width: lerp(from.width, to.width, t),
    lift: lerp(from.lift, to.lift, t),
    distance: lerp(from.distance, to.distance, t),
    rise: lerp(from.rise, to.rise, t),
    height: lerp(from.height, to.height, t),
    corners,
  }
}

// A single column turns broadside on phones. Include the actual rotated
// desk and chair corners, which extend farther to one side than the other.
function workstationCorners(plan: Plan, seats: Seat[], center: Point) {
  const points: Point[] = []
  const origin = { x: 0, z: 0 }
  for (const [index, box] of plan.obstacles.slice(0, 2 * plan.seats.length).entries()) {
    if (!seats.includes(plan.seats[Math.floor(index / 2)])) {
      points.push(origin, origin, origin, origin)
      continue
    }
    for (const i of [-0.5, 0.5])
      for (const j of [-0.5, 0.5]) {
        const corner = localToWorld(box, i * box.width, j * box.depth)
        points.push({ x: corner.x - center.x, z: corner.z - center.z })
      }
  }
  return points
}

export function workstationWidth(points: Point[], yaw: number, distance: number, side: number) {
  const s = Math.sin(yaw),
    c = Math.cos(yaw)
  let radius = 0
  for (const { x, z } of points) {
    const scale = distance / (distance - x * s - z * c)
    radius = Math.max(radius, Math.abs((x * c - z * s - side) * scale + side))
  }
  return 2 * radius + 0.62
}

// Work out the bounds in the same orthographic space used for rendering.
// This is only for the explicit whole-room view. The working view keeps its
// scale independent of the outer walls as they turn past the camera.
export function fitRoom(
  room: ReturnType<typeof roomEnvelope>,
  centerZ: number,
  yaw: number,
  pitch: number,
  width: number,
  height: number,
) {
  const c = Math.cos(yaw),
    s = Math.sin(yaw)
  const up = Math.cos(pitch),
    down = Math.sin(pitch)
  // Project the centre and the three half-axes. The sum of the absolute
  // projected components gives the bounds of all eight box corners.
  const dz = (room.front + room.back) / 2 - centerZ
  const dy = (room.beam + room.floor) / 2 - pivotHeight
  const halfDepth = (room.front - room.back) / 2
  const halfHeight = (room.beam - room.floor) / 2
  const radiusX = room.halfWidth * Math.abs(c) + halfDepth * Math.abs(s)
  const radiusY = halfHeight * up + (room.halfWidth * Math.abs(s) + halfDepth * Math.abs(c)) * down
  // In a wide desktop view the controls flank the central foreground. On
  // phones reserve space for both bars, including the home indicator.
  const pad = Math.max(10, Math.min(width, height) * 0.027)
  const above = Math.min(height * 0.16, height <= 540 ? 62 : 76)
  // In landscape the near corner of a diagonal view sits in the empty
  // space between the two button groups.
  const centerGap =
    width >= 1050 || (width >= 710 && width / height >= 1.7)
      ? MathUtils.smoothstep(Math.abs(Math.sin(2 * yaw)), 0.7, 0.97)
      : 0
  const below = Math.min(height * 0.16, MathUtils.lerp(78, pad, centerGap))
  const unit = Math.min((width - 2 * pad) / (2 * radiusX), (height - above - below) / (2 * radiusY))
  return {
    width: width / unit,
    x: (2 * s * dz * unit) / width,
    y: (below - above - 2 * (dy * up - dz * c * down) * unit) / height,
  }
}
