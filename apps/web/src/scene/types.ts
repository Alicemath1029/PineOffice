export interface ScenePerson {
  id: string
  name: string
  role: string
  seatKey: string
  status: 'idle' | 'running' | 'waiting' | 'review' | 'error' | 'queued'
  task: string
  bug: boolean
  defects?: readonly string[]
  /** Same-origin, authenticated preview URL. */
  image?: string
}

export type PickKind = 'person' | 'screen' | 'bug'
export interface OfficeSceneProps {
  people: ScenePerson[]
  view: 'overview' | 'walk' | 'desk'
  selectedId: string | null
  onPick: (id: string, kind: PickKind, defectId?: string) => void
  onExit: () => void
  onFallback: () => void
  reaction?: { id: string; kind: 'coffee' | 'hammer' | 'net'; nonce: number }
  reducedMotion: boolean
  paused: boolean
  muted?: boolean
  zoomControl?: { current: ((action: 'in' | 'out' | 'fit') => void) | null }
  onZoom?: (percent: number) => void
}
