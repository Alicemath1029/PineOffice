import { localToWorld, lounge, openFloor, type Plan, type Point, type Seat } from './floorplan.js'

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
const targets = [[0], [0, 1], [4, 0, 5], [2, 3, 4, 5], [2, 0, 3, 4, 5], [2, 0, 3, 4, 1, 5]]
const stride = 0.09

// One compact navigation grid per room. Plan routes only when a break/meeting starts.
// A chair exit is the only segment intentionally starting inside a piece of furniture.
export function routes(plan: Plan) {
  const width = Math.ceil((plan.halfWidth * 2) / stride) + 1,
    height = Math.ceil((plan.front - plan.back) / stride) + 1
  const cells = width * height
  const point = (n: number) => ({
    x: ((n % width) - Math.floor(width / 2)) * stride,
    z: Math.floor(n / width) * stride + plan.back,
  })
  const free = new Uint8Array(cells)
  const queue = new Int32Array(cells),
    parent = new Int32Array(cells)
  for (let i = 0; i < cells; i++) {
    const p = point(i)
    if (openFloor(plan, p.x, p.z, 0.231)) free[i] = 1
  }
  function nearest(p: Point) {
    const cx = Math.round(p.x / stride + Math.floor(width / 2)),
      cz = Math.round((p.z - plan.back) / stride)
    let best = -1,
      range = 0.188
    for (let x = cx - 1; x <= cx + 1; x++)
      for (let z = cz - 1; z <= cz + 1; z++) {
        const i = z * width + x
        if (!free[i]) continue
        const d = distance(point(i), p)
        if (d < range) {
          best = i
          range = d
        }
      }
    return best
  }
  const goals = (targets[plan.seats.length - 1] ?? []).map((i) => lounge(plan, i))
  let reserved: Point[] = []
  const available = (p: Point) => reserved.every((o) => distance(o, p) > 0.557)
  function clear(a: Point, b: Point) {
    const pieces = Math.ceil(distance(a, b) / 0.048)
    for (let i = 1; i <= pieces; i++) {
      const f = i / pieces
      const p = { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f }
      if (!openFloor(plan, p.x, p.z, 0.229) || !available(p)) return false
    }
    return true
  }
  function path(seat: Seat, goal: Point) {
    const dest = nearest(goal)
    if (dest === -1) return []
    const exits = [-1, 1]
      .map((d) => localToWorld(seat, d * 0.61, 0.158))
      .filter((p) => openFloor(plan, p.x, p.z))
    const starts = exits.map((p) => nearest(p)).filter((i) => i >= 0)
    if (!starts.length) return []
    parent.fill(-1)
    let head = 0,
      count = 1
    queue[0] = dest
    parent[dest] = dest
    while (head < count) {
      const i = queue[head++]
      if (starts.includes(i)) {
        const nodes = [exits.find((p) => nearest(p) === i)!]
        for (let j = i; j !== dest; j = parent[j]) nodes.push(point(j))
        nodes.push(point(dest), goal)
        const route: Point[] = [{ x: seat.x, z: seat.z }, nodes[0]]
        // Smooth the staircase corners with collision-checked sight lines.
        for (let from = 0; from < nodes.length - 1;) {
          let end = nodes.length - 1
          while (end > from && !clear(nodes[from], nodes[end])) end--
          if (end === from) return []
          route.push(nodes[end])
          from = end
        }
        return route
      }
      for (const j of [i - 1, i + 1, i - width, i + width]) {
        if (!free[j] || parent[j] !== -1 || !available(point(j))) continue
        parent[j] = i
        queue[count++] = j
      }
    }
    return []
  }
  return (index: number) => {
    reserved = goals.filter((_, i) => i !== index)
    return path(plan.seats[index], goals[index])
  }
}
