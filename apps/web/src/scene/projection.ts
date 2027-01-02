import type { PerspectiveCamera } from 'three'

// At the focal plane W is one. Lens shift is expressed in screen units so
// a hand-off between perspective and orthographic views preserves the pivot.
export function setProjection(
  camera: PerspectiveCamera,
  aspect: number,
  halfHeight: number,
  distance: number,
  perspective: number,
  offsetX: number,
  offsetY: number,
) {
  const { near, far } = camera
  const base = 1 - perspective
  const q = perspective / distance
  const depth = (2 * (base + q * far)) / (near - far)
  // Map the visible near and far planes to -1 and +1 at every blend.
  // prettier-ignore
  camera.projectionMatrix.set(
    1 / (aspect * halfHeight), 0,              -offsetX * q, offsetX * base,
    0,                         1 / halfHeight, -offsetY * q, offsetY * base,
    0,                         0,              depth + q,    depth * near - base,
    0,                         0,              -q,           base,
  )
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
}
