import type { Room } from '../../../../packages/shared/room.js'
import type { Appearance } from '../../../../packages/shared/staff.js'
export interface ScenePerson {
  id: string
  name: string
  role: string
  seatKey: string
  appearance?: Appearance
  status: 'idle' | 'running' | 'waiting' | 'review' | 'error' | 'queued'
  task: string
  operation?: string
  lines?: string[]
  bug: boolean
  defects?: readonly string[]
  /** Same-origin, authenticated preview URL. */
  image?: string
}

export type PickKind = 'person' | 'screen' | 'bug'
export interface OfficeSceneProps {
  people: ScenePerson[]
  room?: Room
  meeting?: readonly string[]
  view: 'overview' | 'walk' | 'desk'
  selectedId: string | null
  onPick: (id: string, kind: PickKind, defectId?: string) => void
  onExit: () => void
  onFallback: () => void
  onReadyChange?: (ready: boolean) => void
  reaction?: { id: string; kind: 'coffee' | 'hammer' | 'net'; nonce: number }
  reducedMotion: boolean
  paused: boolean
  muted?: boolean
  zoomControl?: { current: ((action: 'in' | 'out' | 'fit') => void) | null }
  orbitControl?: { current: { rotate(radians: number): void; resetView(): void; align(): void } | null }
  onOrbitChange?: (changed: boolean) => void
  onZoom?: (percent: number) => void
}
