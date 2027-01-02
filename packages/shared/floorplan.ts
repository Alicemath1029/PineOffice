import { localToWorld, lounge, openFloor, reachable } from './walking.js'
export { localToWorld, lounge, openFloor }
import type { Room, Corner } from './room.js'
export type Point = { x: number; z: number }
export interface Seat extends Point {
  yaw: number
}
export interface Obstacle extends Seat {
  station?: number
  width: number
  depth: number
}
export interface Plan {
  furniture: Placement[]
  seats: Seat[]
  obstacles: Obstacle[]
  halfWidth: number
  back: number
  front: number
  columns: number
  rows: number
  studio: boolean
  inward: boolean
}

// Each anchor is the chair. Rotate the entire station around it, leaving
// the middle open from the window to the lounge.
const pair: readonly Seat[] = [
  { x: -2.42, z: -0.6, yaw: -1.98 },
  { x: 2.22, z: 0.66, yaw: 1.15 },
]
const quartet: readonly Seat[] = [
  { x: -2.14, z: -1.08, yaw: -1.98 },
  { x: 2.32, z: -0.32, yaw: 0.82 },
  { x: -3.06, z: 2.24, yaw: -1.12 },
  { x: 2.88, z: 3.14, yaw: 1.98 },
]
const narrowPair: readonly Seat[] = [
  { x: -0.89, z: -0.23, yaw: -2.23 },
  { x: 0.89, z: 3.36, yaw: 1.16 },
]
const narrowQuartet: readonly Seat[] = [
  { x: 1.03, z: -0.23, yaw: 2.13 },
  { x: -1.08, z: 3.31, yaw: -0.96 },
  { x: 1.1, z: 6.56, yaw: 1.27 },
  { x: -0.94, z: 9.88, yaw: -2.12 },
]

// Leave a path to the lounge between the two inward-facing desks.
const trio: readonly Seat[] = [
  { x: -2.99, z: 0.74, yaw: -1.05 },
  { x: 0.12, z: -1.15, yaw: 0.22 },
  { x: 2.92, z: 0.03, yaw: 1.135 },
]
const previousTrio: readonly Seat[] = [
  { x: -2.54, z: 1.02, yaw: -0.39 },
  { x: -0.12, z: -0.49, yaw: 0.04 },
  { x: 2.84, z: -0.24, yaw: 0.34 },
]
const narrowTrio: readonly Seat[] = [
  { x: -0.78, z: 0, yaw: -0.46 },
  { x: 0.83, z: 3.35, yaw: 0.46 },
  { x: -0.73, z: 6.7, yaw: -0.45 },
]
const previousNarrowTrio: readonly Seat[] = [
  { x: -0.49, z: 0, yaw: -0.21 },
  { x: 0.53, z: 3.35, yaw: 0.26 },
  { x: -0.27, z: 6.7, yaw: -0.12 },
]

interface Arrangement {
  wide: readonly Seat[]
  narrow: readonly Seat[]
  halfWidth?: number
}
const groups = new Map<number, Arrangement>([
  [2, { wide: pair, narrow: narrowPair, halfWidth: 4.8 }],
  [3, { wide: trio, narrow: narrowTrio, halfWidth: 5.42 }],
  [4, { wide: quartet, narrow: narrowQuartet, halfWidth: 5.45 }],
])

export function layout(n: number, portrait = false, decor?: Room): Plan {
  const group = groups.get(n)
  const plan = buildPlan(n, portrait, decor, group)
  if (!group || !decor?.items.length) return plan

  // A narrow viewport can snap furniture to a neighbouring cell, which
  // can close an aisle even when all items fit. Keep the old plan if it
  // preserves saved cells or restores a lost route. Never edit the room.
  const exact = (p: Plan) =>
    p.furniture.length === decor.items.length && p.furniture.every((item) => !item.snapped)
  if (exact(plan) && reachable(plan)) return plan
  const staggered =
    n === 3 ? buildPlan(n, portrait, decor, { wide: previousTrio, narrow: previousNarrowTrio }) : undefined
  if (staggered && exact(staggered) && reachable(staggered)) return staggered
  const previous = buildPlan(n, portrait, decor)
  if (exact(previous) && reachable(previous)) return previous
  // Snapping is a display-only concession on phones. When every plan needs
  // it, preserve an existing usable placement before trying a new one.
  if (portrait) {
    const usable = (p: Plan) => p.furniture.length === decor.items.length && reachable(p)
    if (staggered && usable(staggered)) return staggered
    if (usable(previous)) return previous
  }
  return plan
}

function buildPlan(n: number, portrait: boolean, decor?: Room, group?: Arrangement): Plan {
  const columns = portrait ? (n <= 4 ? 1 : 2) : Math.min(Math.max(1, n), n === 4 ? 2 : 3)
  const rows = Math.max(1, Math.ceil(n / columns))
  const seats: Seat[] = []
  const obstacles: Obstacle[] = []
  const anchors = portrait ? group?.narrow : group?.wide
  const studio = anchors === trio
  const inward = !!group && (n === 2 || n === 4)
  const expanded = portrait ? undefined : group?.halfWidth
  const halfWidth = expanded ?? (columns === 3 ? 4.72 : columns === 1 ? 2.87 : 3.65)
  const back = expanded ? -3.95 : -3.25
  const front = (expanded ? 4.95 : 4.45) + 3.35 * (rows - 1)
  const box = (x: number, z: number, width: number, depth: number, yaw = 0) =>
    obstacles.push({ x, z, width, depth, yaw })
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / columns)
    const count = Math.min(columns, n - row * columns)
    const column = (i % columns) - (count - 1) / 2
    const seat = anchors
      ? { ...anchors[i] }
      : {
          x: column * (columns === 2 ? 3 : 2.72),
          z: row * 3.35,
          yaw: 0,
        }
    seats.push(seat)
    const middle = localToWorld(seat, 0, -0.72)
    obstacles.push({ ...middle, width: 2.2, depth: 0.96, yaw: seat.yaw, station: i })
    obstacles.push({ ...seat, width: 0.6, depth: 0.65, station: i })
  }
  // Bookcase, window sideboard, tall foliage and the front lounge.
  if (studio) {
    box(-4.96, -1.86, 0.734, 1.75)
    box(4.976, -1.4, 0.68, 1.56)
  }
  if (decor?.furniture.leftWindow !== 'empty') box(-halfWidth + 0.42, back + 0.55, 0.85, 1.15)
  box(0, back + 0.23, halfWidth * 2, 0.44)
  if (decor?.furniture.rightWindow !== 'empty') box(halfWidth - 0.68, back + 0.67, 0.85, 0.85)
  box(-halfWidth + 0.42, 0.48, 0.82, 2.7)
  box(halfWidth - 0.52, 1.6, 0.8, 0.83)
  box(0, front - 0.48, 3.66, 1.0)
  if (columns > 1) box(halfWidth - 1.545, front - 0.625, 0.662, 0.662)
  box(0, front - 1.68, 1.94, 0.88)
  if (decor?.furniture.leftSofa !== 'empty') box(-halfWidth + 0.59, front - 0.68, 1.12, 1.16)
  if (decor?.furniture.rightSofa !== 'empty') box(halfWidth - 0.6, front - 0.66, 1.15, 1.19)
  const plan: Plan = {
    seats,
    obstacles,
    halfWidth,
    back,
    front,
    columns,
    rows,
    studio,
    inward,
    furniture: [],
  }
  if (decor) arrange(plan, decor)
  return plan
}

export function step(plan: Plan, position: Point, dx: number, dz: number) {
  // A long frame cannot teleport the camera across a desk. Allow motion along free axes.
  const substeps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.075))
  for (let i = 0; i < substeps; i++) {
    const x = position.x + dx / substeps
    if (openFloor(plan, x, position.z)) position.x = x
    const z = position.z + dz / substeps
    if (openFloor(plan, position.x, z)) position.z = z
  }
}

type Item = Room['items'][number]
export type Placement = Point & {
  index: number
  kind: Item['kind']
  snapped: boolean
  width: number
  depth: number
}

export function cornerPoint(plan: Plan, spot: Corner): Point {
  const left = spot === 'leftWindow' || spot === 'leftSofa'
  const sofa = spot === 'leftSofa' || spot === 'rightSofa'
  return {
    x: (left ? -1 : 1) * (plan.halfWidth - (sofa ? 0.59 : left ? 0.45 : 0.68)),
    z: sofa ? plan.front - 0.676 : plan.back + 0.67,
  }
}

export function gridPoint(plan: Plan, cell: Point): Point {
  return {
    x: (cell.x / 9 - 1) * (plan.halfWidth - 0.49),
    z: plan.back + 0.52 + (cell.z * (plan.front - plan.back - 1.04)) / 20,
  }
}

// In the deeper studio the window seat is further away from the sofa.
// Start visitors within interaction range and reserve this same cell below.
export function walkEntry(plan: Plan): Point {
  return { x: 0, z: plan.studio ? plan.seats[1].z + 2.41 : plan.front - 2.41 }
}

// Use the same conservative circle for corner clearance in the planner, server and 3D walk mode.
// Keep the chair approaches, camera spawn and meeting positions open in every room shape.
function arrange(plan: Plan, decor: Room) {
  const keep = [walkEntry(plan), ...Array.from({ length: 6 }, (_, i) => lounge(plan, i))]
  for (const seat of plan.seats) keep.push(localToWorld(seat, 0, 0.64), localToWorld(seat, 0, 1))
  const valid = (point: Point, r: number) =>
    openFloor(plan, point.x, point.z, r) &&
    keep.every((p) => Math.hypot(p.x - point.x, p.z - point.z) > r + 0.35)
  for (const [index, item] of decor.items.entries()) {
    const width = item.kind === 'lamp' ? 0.52 : item.kind === 'plant' ? 0.63 : 0.76
    const depth = item.kind === 'shelf' ? 0.414 : item.kind === 'coffee' ? 0.54 : width
    const r = Math.hypot(width, depth) / 2 + 0.03
    const target = gridPoint(plan, item)
    let pos: Point | undefined = target
    const snapped = !valid(target, r)
    if (snapped) {
      pos = undefined
      // Narrow views and changed teams keep items near their saved position without ever intersecting a desk.
      let best = Infinity
      for (let z = 0; z <= 20; z++)
        for (let x = 0; x <= 18; x++) {
          const p = gridPoint(plan, { x, z }),
            d = (p.x - target.x) ** 2 + (p.z - target.z) ** 2
          if (d < best && valid(p, r)) {
            pos = p
            best = d
          }
        }
    }
    if (!pos) continue
    plan.obstacles.push({ ...pos, width, depth, yaw: 0 })
    plan.furniture.push({ ...pos, width, depth, index, kind: item.kind, snapped })
  }
}
