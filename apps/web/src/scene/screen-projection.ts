import { Vector3, type Camera, type Mesh, type Object3D, type PlaneGeometry } from 'three'
import type { ScreenProjection } from './types.js'

/** Read the rendered geometry on demand. Do not use drawing-buffer pixels or the room layout. */
export function projectPanel(
  camera: Camera,
  panel: Mesh<PlaneGeometry>,
  rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  head?: Object3D,
): ScreenProjection | null {
  if (!(rect.width > 0 && rect.height > 0)) return null
  for (let node: Object3D | null = panel; node; node = node.parent) {
    if (!node.visible) return null
  }
  function project(world: Vector3) {
    const { x, y, z } = world.project(camera)
    if (!(Math.abs(x) <= 1 && Math.abs(y) <= 1 && Math.abs(z) <= 1)) return
    return { x: rect.left + ((x + 1) * rect.width) / 2, y: rect.top + ((1 - y) * rect.height) / 2 }
  }
  const { width, height } = panel.geometry.parameters
  const corner = (x: number, y: number) =>
    project(panel.localToWorld(new Vector3((x * width) / 2, (y * height) / 2, 0)))
  const a = corner(-1, 1)
  const b = corner(1, 1)
  const c = corner(1, -1)
  const d = corner(-1, -1)
  if (!a || !b || !c || !d) return null

  // In CSS coordinates front-facing panels wind clockwise. Reject near-edge-on
  // views too, even if their diagonal bounding box still looks large.
  const points: ScreenProjection['points'] = [a, b, c, d]
  for (const [i, p] of points.entries()) {
    const next = points[(i + 1) % 4]
    const prev = points[(i + 3) % 4]
    const dx = next.x - p.x
    const dy = next.y - p.y
    const area = dx * (prev.y - p.y) - dy * (prev.x - p.x)
    if (!(area > 12 * Math.hypot(dx, dy))) return null
  }
  return { points, head: head?.visible ? project(head.getWorldPosition(new Vector3())) : undefined }
}
