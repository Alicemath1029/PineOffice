export type Point = { x: number; z: number }
export interface Seat extends Point {
  yaw: number
}
export interface Obstacle extends Seat {
  width: number
  depth: number
}
export interface Plan {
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

export function layout(n: number, portrait = false): Plan {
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
  box(-halfWidth + 0.42, back + 0.55, 0.85, 1.15)
  box(0, back + 0.23, halfWidth * 2, 0.44)
  box(halfWidth - 0.68, back + 0.67, 0.85, 0.85)
  box(-halfWidth + 0.42, 0.48, 0.82, 2.7)
  box(halfWidth - 0.52, 1.6, 0.8, 0.83)
  box(0, front - 0.48, 3.66, 1.0)
  if (columns > 1) box(halfWidth - 1.545, front - 0.625, 0.662, 0.662)
  box(0, front - 1.68, 1.94, 0.88)
  box(-halfWidth + 0.59, front - 0.68, 1.12, 1.16)
  box(halfWidth - 0.6, front - 0.66, 1.15, 1.19)
  return { seats, obstacles, halfWidth, back, front, columns, rows }
}

// Test the player circle against oriented furniture in the furniture's own coordinate system.
export function openFloor(plan: Plan, x: number, z: number) {
  if (
    Math.abs(x) > plan.halfWidth - playerRadius ||
    z < plan.back + playerRadius ||
    z > plan.front - playerRadius
  )
    return false
  return !plan.obstacles.some((rect) => {
    const c = Math.cos(rect.yaw),
      s = Math.sin(rect.yaw)
    const dx = x - rect.x,
      dz = z - rect.z
    const gapX = Math.max(0, Math.abs(dx * c - dz * s) - rect.width / 2)
    const gapZ = Math.max(0, Math.abs(dx * s + dz * c) - rect.depth / 2)
    return gapX * gapX + gapZ * gapZ < playerRadius * playerRadius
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
