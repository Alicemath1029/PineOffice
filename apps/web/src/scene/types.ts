import type { OrthographicCamera, PerspectiveCamera, WebGLRenderer } from 'three'
import type { Room } from '../../../../packages/shared/room.js'
import type { Appearance } from '../../../../packages/shared/staff.js'
export interface ScenePerson {
  vacancy?: 'desk' | 'hidden'
  id: string
  name: string
  role: string
  seatKey: string
  appearance?: Appearance
  status: 'idle' | 'running' | 'waiting' | 'review' | 'error' | 'queued'
  task: string
  taskId?: string
  runId?: string
  label?: string
  historical?: boolean
  action?: 'change' | 'check' | 'read'
  actionAt?: number
  stopped?: boolean
  operation?: string
  lines?: string[]
  bug: boolean
  defects?: readonly string[]
  /** Same-origin, authenticated preview URL. */
  image?: string
}

export type PickKind = 'person' | 'screen' | 'bug'
interface ScreenPoint {
  x: number
  y: number
}
export interface ScreenProjection {
  /** Viewport CSS pixels, clockwise from the physical screen's top left. */
  points: [ScreenPoint, ScreenPoint, ScreenPoint, ScreenPoint]
  /** Only present when viewing this employee at their desk. */
  head?: ScreenPoint
}
export interface RoomSurface {
  renderer: WebGLRenderer
  restore(): boolean
}

export interface OfficeSceneProps {
  workspaceId?: string
  area?: number
  people: ScenePerson[]
  room?: Room
  lighting?: Room['time']
  meeting?: readonly string[]
  view: 'overview' | 'walk' | 'desk'
  selectedId: string | null
  onPick: (id: string, kind: PickKind, defectId?: string) => void
  onExit: (target?: 'overview') => void
  onFallback: () => void
  onFirstPaint?: () => void
  onReadyChange?: (ready: boolean) => void
  reaction?: { id: string; kind: 'coffee' | 'hammer' | 'net'; nonce: number }
  reducedMotion: boolean
  paused: boolean
  occluded?: boolean
  muted?: boolean
  screenProjection?: { current: ((employeeId: string) => ScreenProjection | null) | null }
  zoomControl?: { current: ((action: 'in' | 'out' | 'fit') => void) | null }
  orbitControl?: {
    current: {
      lendSurface?(): RoomSurface | undefined
      getCamera(): { camera: PerspectiveCamera | OrthographicCamera; distance: number }
      rotate(radians: number): void
      resetView(): void
      align(): void
      diagonal(): void
      toggleWholeRoom(): void
    } | null
  }
  onOrbitChange?: (changed: boolean) => void
  onWholeRoomChange?: (active: boolean) => void
  onZoom?: (percent: number) => void
}
