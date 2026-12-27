import type { Room, Corner } from './room.js'
export type Point = { x: number; z: number }
export interface Seat extends Point {
  yaw: number
}
export interface Obstacle extends Seat {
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
}

export function localToWorld(frame: Seat, x: number, z: number): Point {
  const c = Math.cos(frame.yaw),
    s = Math.sin(frame.yaw)
  return { x: frame.x + x * c + z * s, z: frame.z - x * s + z * c }
}

const playerRadius = 0.23

export function layout(n: number, portrait = false, decor?: Room): Plan {
  const columns = portrait ? (n <= 4 ? 1 : 2) : Math.min(Math.max(1, n), n === 4 ? 2 : 3)
  const rows = Math.max(1, Math.ceil(n / columns))
  const seats: Seat[] = []
  const obstacles: Obstacle[] = []
  const halfWidth = columns === 3 ? 4.72 : columns === 1 ? 2.87 : 3.65
  const back = -3.25
  const front = 4.45 + 3.35 * (rows - 1)
  const box = (x: number, z: number, width: number, depth: number, yaw = 0) =>
    obstacles.push({ x, z, width, depth, yaw })
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / columns)
    const count = Math.min(columns, n - row * columns)
    const column = (i % columns) - (count - 1) / 2
    const side = columns === 1 ? (row % 2 === 0 ? -1 : 1) : Math.sign(column)
    const seat = {
      x: columns === 1 ? side * 0.35 : column * (columns === 2 ? 3 : 2.72),
      z: row * 3.35 + (rows === 1 ? (column === 0 ? -0.56 : 0.56) : 0),
      yaw: side * (columns === 2 ? 0.5 : 0.41),
    }
    seats.push(seat)
    const middle = localToWorld(seat, 0, -0.72)
    box(middle.x, middle.z, 2.2, 0.96, seat.yaw)
    box(seat.x, seat.z, 0.6, 0.65, seat.yaw)
  }
  // Bookcase, window sideboard, tall foliage and the front lounge.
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
  const plan: Plan = { seats, obstacles, halfWidth, back, front, columns, rows, furniture: [] }
  if (decor) arrange(plan, decor)
  return plan
}

// Test the player circle against oriented furniture in the furniture's own coordinate system.
export function openFloor(plan: Plan, x: number, z: number, radius = playerRadius) {
  if (Math.abs(x) > plan.halfWidth - radius || z < plan.back + radius || z > plan.front - radius)
    return false
  return !plan.obstacles.some((rect) => {
    const c = Math.cos(rect.yaw),
      s = Math.sin(rect.yaw)
    const dx = x - rect.x,
      dz = z - rect.z
    const gapX = Math.max(0, Math.abs(dx * c - dz * s) - rect.width / 2)
    const gapZ = Math.max(0, Math.abs(dx * s + dz * c) - rect.depth / 2)
    return gapX * gapX + gapZ * gapZ < radius * radius
  })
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

export function lounge(plan: Plan, index: number): Point {
  const sign = index % 2 ? 1 : -1
  if (index >= 4) return { x: sign * 1.35, z: plan.front - 1.635 }
  return { x: sign * (index >= 2 ? 1.065 : 0.365), z: plan.front - 2.615 }
}

// Use the same conservative circle for corner clearance in the planner, server and 3D walk mode.
// Keep the chair approaches, camera spawn and meeting positions open in every room shape.
function arrange(plan: Plan, decor: Room) {
  const keep = [{ x: 0, z: plan.front - 2.41 }, ...Array.from({ length: 6 }, (_, i) => lounge(plan, i))]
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
