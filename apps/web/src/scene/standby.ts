import type { WebGLRenderer } from 'three'
import { floorsPerBuilding } from '../buildings.js'
import type { World } from './world.js'

export type WorldEntry = { world: World; subscribers: Set<() => void> }

// A brief return trip can reuse the last wing's GPU buffers. These entries
// have no active owners and are *not* in the shared world registry. Only
// the same renderer and a fresh floor response can claim them again.
type Wing = { rooms: Map<string, WorldEntry>; discard: () => void }
const resting = new WeakMap<WebGLRenderer, Wing>()

export function clearStandby(renderer: WebGLRenderer) {
  resting.get(renderer)?.discard()
}

export function parkWorld(renderer: WebGLRenderer, key: string, entry: WorldEntry) {
  if (document.hidden || renderer.getContext().isContextLost()) return false
  let wing = resting.get(renderer)
  if (!wing) {
    const rooms = new Map<string, WorldEntry>()
    const discard = () => {
      resting.delete(renderer)
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', discard)
      renderer.domElement.removeEventListener('webglcontextlost', discard)
      for (const item of rooms.values()) item.world.dispose()
      rooms.clear()
    }
    const timer = window.setTimeout(discard, 20000)
    document.addEventListener('visibilitychange', discard)
    renderer.domElement.addEventListener('webglcontextlost', discard)
    wing = { rooms, discard }
    resting.set(renderer, wing)
  }
  if (wing.rooms.size >= floorsPerBuilding - 1 || wing.rooms.has(key)) return false
  entry.world.stopActions()
  wing.rooms.set(key, entry)
  return true
}

export function resumeWorld(renderer: WebGLRenderer, key: string) {
  const wing = resting.get(renderer)
  const entry = wing?.rooms.get(key)
  if (wing && entry) {
    wing.rooms.delete(key)
    if (!wing.rooms.size) wing.discard()
  }
  return entry
}
