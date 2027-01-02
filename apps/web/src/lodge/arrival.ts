import type { WebGLRenderer } from 'three'
import { clearStandby } from '../scene/standby.js'

// A single in-memory frame bridges the keyed Studio remount. It is retired
// after the destination's first paint, and never stored in navigation history.
let pending:
  | {
      id: string
      image: HTMLCanvasElement
      renderer?: WebGLRenderer
      release: () => void
      deadline: number
    }
  | undefined

export function clearArrival() {
  if (!pending) return
  clearTimeout(pending.deadline)
  pending.image.remove()
  pending.release()
  if (pending.renderer) clearStandby(pending.renderer)
  pending.renderer?.dispose()
  pending.renderer?.forceContextLoss()
  pending = undefined
}

export function holdArrival(id: string, renderer: WebGLRenderer, retain: () => () => void) {
  clearArrival()
  const source = renderer.domElement
  const image = document.createElement('canvas')
  image.width = source.width
  image.height = source.height
  image.setAttribute('aria-hidden', 'true')
  image.className = 'lodge-arrival'
  const context = image.getContext('2d')
  if (!context) return false
  context.drawImage(source, 0, 0)
  document.body.append(image)
  pending = { id, image, renderer, release: retain(), deadline: window.setTimeout(clearArrival, 2200) }
  return true
}

// Transfer the context once, only to the destination. Reusing its compiled
// programs, vertex buffers and textures avoids a second GPU upload on entry.
export function takeArrival(id?: string) {
  if (!pending || pending.id !== id) return
  const renderer = pending.renderer
  if (!renderer || renderer.domElement.isConnected || renderer.getContext().isContextLost()) return
  pending.renderer = undefined
  renderer.renderLists.dispose()
  renderer.setScissorTest(false)
  return renderer
}

export function revealArrival(id: string) {
  if (!pending || pending.id !== id) return
  clearArrival()
}
