import { gatheringZ, routes } from '../../../../packages/shared/walking.js'
import type { Plan, Point, Seat } from './layout.js'

export interface Posture {
  rise: number
  stride: number
  phase: number
  meeting: boolean
  drink: number
}
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => x * x * (3 - 2 * x)
const delta = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a))

// In a grid, neighbouring seats feed the same narrow aisle. Let the first
// walker clear the crossing before the next one enters, in either direction.
function departure(plan: Plan, index: number) {
  const spacing = plan.rows > 1 && plan.columns > 1 ? 0.75 : 0.16
  return spacing * (plan.seats.length - 1 - index)
}

function agent(seat: Seat, plan: Plan, index: number, find: () => Point[], finish: () => number) {
  const pose: Posture = { rise: 0, stride: 0, phase: 0, meeting: false, drink: 0 }
  const position = { x: seat.x, z: seat.z, yaw: seat.yaw }
  let path: Point[] = [],
    length = 0,
    travel = 0,
    rise = 0,
    drinkUntil = 0
  let coffee = false,
    arrived = false,
    delay = 0,
    lastMeeting = false
  const legs: number[] = []
  const heading = Math.cos(seat.yaw),
    side = Math.sin(seat.yaw)
  const local = { x: 0, z: 0, yaw: 0 }
  function breakTime() {
    coffee = true
    drinkUntil = 0
  }
  function preparePath() {
    if (!path.length) {
      path = find()
      if (path.length < 2) {
        path = []
        coffee = false
        return false
      }
      for (let i = 1; i < path.length; i++) {
        legs.push(Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z))
        length += legs[i - 1]
      }
    }
    return true
  }
  function reset() {
    coffee = arrived = lastMeeting = false
    travel = rise = drinkUntil = delay = 0
    Object.assign(pose, { rise: 0, stride: 0, phase: 0, meeting: false, drink: 0 })
    Object.assign(position, seat)
    local.x = local.z = local.yaw = 0
  }
  function arrive() {
    if (!preparePath()) return
    // Enter from the last clear aisle segment, never across another desk.
    travel = Math.min(1.1, length)
    rise = pose.rise = 1
    advance(0, 0, false, false)
  }
  function advance(t: number, dt: number, meeting: boolean, reduced: boolean) {
    if (meeting) coffee = false
    if (meeting !== lastMeeting) {
      // Exit the narrow aisles in reverse arrival order.
      const stagger = departure(plan, index)
      delay = meeting ? stagger : Math.max(0, finish() - travel / 1.48 - stagger)
      lastMeeting = meeting
    }
    if (drinkUntil && t > drinkUntil) {
      drinkUntil = 0
      coffee = false
    }
    if (!coffee && !meeting && rise === 0) return false
    if (!preparePath()) return false
    if (reduced) {
      coffee = false
      delay = 0
    }
    if (delay > 0) {
      delay -= dt
      return true
    }
    const away = meeting || coffee,
      target = away ? length : 0
    const was = travel
    if (reduced) {
      travel = target
      rise = Number(away)
    } else if (away && rise < 1) rise = clamp(rise + dt * 2.25)
    else if (!away && travel <= 0) rise = clamp(rise - dt * 2.25)
    else travel = away ? Math.min(length, travel + dt * 1.48) : Math.max(0, travel - dt * 1.48)
    pose.rise = smooth(rise)
    pose.phase += (Math.abs(travel - was) * Math.PI) / 0.455
    pose.stride = reduced ? 0 : Math.min(1, Math.min(travel, length - travel) * 5)
    let leg = 0,
      distance = travel
    while (leg < legs.length - 1 && distance > legs[leg]) distance -= legs[leg++]
    const a = path[leg],
      b = path[leg + 1],
      f = distance / (legs[leg] || 1)
    position.x = a.x + (b.x - a.x) * f
    position.z = a.z + (b.z - a.z) * f
    const dx = position.x - seat.x,
      dz = position.z - seat.z
    local.x = dx * heading - dz * side
    local.z = dx * side + dz * heading
    arrived = travel >= length && away
    if (arrived && coffee && !drinkUntil) drinkUntil = t + 3.1
    pose.meeting = arrived && meeting
    pose.drink = arrived && coffee ? Math.sin(Math.PI * clamp((drinkUntil - t) / 3.1)) ** 2 : 0
    const angle = arrived
      ? Math.atan2(position.x, position.z - gatheringZ(plan))
      : travel === 0
        ? seat.yaw
        : Math.atan2(a.x - b.x, a.z - b.z) + (away ? 0 : Math.PI)
    position.yaw += delta(position.yaw, angle) * (reduced ? 1 : 1 - Math.exp(-13 * dt))
    local.yaw = delta(seat.yaw, position.yaw) * pose.rise
    return !reduced && (rise > 0 || away)
  }
  return { local, pose, position, breakTime, advance, arrive, reset }
}
export function motion(plan: Plan) {
  let find: ReturnType<typeof routes> | undefined
  const paths: Point[][] = []
  const get = (i: number) => {
    find ??= routes(plan)
    return (paths[i] ??= find(i))
  }
  let duration = 0
  const finish = () => {
    if (!duration)
      duration = Math.max(
        ...plan.seats.map((_, i) =>
          get(i).reduce(
            (sum, p, j, path) =>
              sum + (j ? Math.hypot(p.x - path[j - 1].x, p.z - path[j - 1].z) / 1.48 : 0),
            departure(plan, i),
          ),
        ),
      )
    return duration
  }
  return plan.seats.map((seat, i) => agent(seat, plan, i, () => get(i), finish))
}
