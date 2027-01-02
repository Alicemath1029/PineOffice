import { PCFShadowMap, WebGLRenderer } from 'three'
import type { LodgeRoom } from '../../../../packages/shared/lodge.js'
import type { RoomSurface } from '../scene/types.js'
import { shore } from './assets.js'
import { holdArrival } from './arrival.js'
import { areaDecor, currentArea, stationsFor } from '../space.js'
import { complete, worldKey } from '../scene/world.js'
import { clearStandby } from '../scene/standby.js'
import { portraitLayout } from '../scene/layout.js'
import { type createFloor, prepareFloor, type RoomCamera } from './floor.js'
import { openings, type Elevation } from './geometry.js'
import { drawLodge } from './render.js'

export type Flight = { id: string; direction: 'in' | 'out'; restore?: boolean }
const duration = 720
type View = {
  frame: Elevation
  wing: number
  rooms: LodgeRoom[]
  reduced: boolean
  paused: boolean
  flight?: Flight
}
type Floor = ReturnType<typeof createFloor>
type WindowScene = {
  model: Floor
  shape: string
  state: string
  next: number
  active: boolean
  badges: HTMLElement[]
}

// Arrange captions against the projected heads. Short labels share a row on
// very narrow floors. No DOM size reads occur in the animation loop.
function captions(scene: WindowScene, width: number, height: number, inset: number) {
  const points = scene.model.anchors()
  const tags = scene.badges
    .flatMap((node) => {
      const spot = points.find((a) => a.id === node.dataset.person)
      return spot ? [{ node, x: spot.x * width, y: spot.y * height }] : []
    })
    .sort((a, b) => a.x - b.x)
  if (!tags.length) return
  const ys = tags.map((tag) => tag.y)
  const low = Math.min(...ys),
    high = Math.max(...ys)
  const split = high - low > height * 0.21 ? (high + low) / 2 : Infinity
  for (const row of [tags.filter((tag) => tag.y <= split), tags.filter((tag) => tag.y > split)]) {
    if (!row.length) continue
    const pad = 4
    const start = row[0].y < height * 0.56 ? inset : 0
    const space = Math.min(94, (width - start - 2 * pad) / row.length)
    let edge = start + pad
    row.forEach(({ node, x, y }, i) => {
      const limit = (node.lastElementChild?.textContent?.length ?? 4) > 3 ? 78 : 67
      const compact = space < limit || (i === 0 && start > 0 && x - start < limit * 0.33)
      const actual = compact ? Math.min(53, space) : space
      const left = Math.min(
        width - pad - (row.length - i - 1) * space - actual / 2,
        Math.max(edge + actual / 2, x),
      )
      edge = left + actual / 2
      node.style.left = left + 'px'
      node.style.top = Math.min(height - 1, Math.max(height < 85 ? 19 : 25, y - 3)) + 'px'
      node.style.maxWidth = actual - 2 + 'px'
      node.toggleAttribute('data-short', compact)
      node.toggleAttribute('data-tight', actual < 88)
      node.toggleAttribute('data-small', actual < 44)
      node.dataset.located = ''
    })
  }
}

export function liveLodge(
  loan: RoomSurface | undefined,
  facade: HTMLCanvasElement,
  finish: (flight: Flight) => void,
  camera: (id: string) => RoomCamera | undefined,
  degrade: () => void,
) {
  // Keep the pixels of sleeping floors intact between scissored renders.
  // The exterior stays on a separate, normally static, transparent canvas.
  const surface = loan?.renderer.domElement ?? document.createElement('canvas')
  const context = surface.getContext('webgl2', {
    alpha: false,
    antialias: true,
    powerPreference: 'low-power',
    preserveDrawingBuffer: true,
  })
  let renderer: WebGLRenderer | undefined
  if (context) {
    try {
      renderer =
        loan?.renderer ??
        new WebGLRenderer({
          canvas: surface,
          context,
          alpha: false,
          antialias: true,
          preserveDrawingBuffer: true,
        })
    } catch {
      renderer = undefined
    }
  }
  if (renderer) {
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = PCFShadowMap
    renderer.shadowMap.autoUpdate = false
    renderer.shadowMap.needsUpdate = true
  }
  const scenes = new Map<string, WindowScene>()
  // Only the departure room fills the first frame. Build the neighbours in
  // order of arrival while the window still covers them.
  const pending = new Map<number, Generator<void>>()
  let current: View | undefined
  let transition: number | undefined,
    progress = 0,
    arriving = ''
  let transferred = false
  let primed = false
  function mount() {
    if (surface.parentElement === facade.parentElement) return
    surface.className = 'lodge-live'
    surface.setAttribute('aria-hidden', 'true')
    facade.before(surface)
    renderer?.setDrawingBufferSize(facade.width, facade.height, 1)
  }
  const layer = facade.closest<HTMLElement>('.lodge')!
  let raf = 0,
    timer = 0,
    disposed = false,
    slow = 0
  const lake = new Image()
  lake.src = shore
  let still: Pick<View, 'frame' | 'wing'> | undefined
  function paint(view: View, selected = 0, travel = 0) {
    if (travel === 0 && still?.frame === view.frame && still.wing === view.wing) return
    drawLodge(facade, view.frame, { shore: lake, wing: view.wing }, selected, travel)
    still = travel === 0 ? { frame: view.frame, wing: view.wing } : undefined
  }
  lake.onload = () => {
    still = undefined
    if (current && !current.flight) paint(current)
  }
  function halt() {
    for (const work of pending.values()) work.return(undefined)
    pending.clear()
    cancelAnimationFrame(raf)
    clearTimeout(timer)
    raf = timer = 0
  }
  function release() {
    const standby = disposed && arriving && (transferred || current?.flight?.restore) ? renderer : undefined
    if (renderer) clearStandby(renderer)
    for (const [id, entry] of scenes)
      entry.model.dispose(!!loan || (transferred && id === arriving), id !== arriving ? standby : undefined)
    scenes.clear()
    if (renderer && !transferred && !loan?.restore()) {
      clearStandby(renderer)
      surface.remove()
      renderer.dispose()
      renderer.forceContextLoss()
    }
    renderer = undefined
  }
  function fallback() {
    halt()
    release()
    if (disposed) return
    layer.dataset.painted = ''
    degrade()
    if (current) {
      paint(current)
      if (current.flight) finish(current.flight)
    }
  }
  if (!renderer) fallback()
  surface.addEventListener('webglcontextlost', fallback)
  function invalidate(id: string) {
    const row = scenes.get(id)
    if (!row || disposed || !current || current.paused || document.hidden) return
    row.next = 0
    if (!raf) {
      clearTimeout(timer)
      raf = requestAnimationFrame(tick)
    }
  }

  function tick(now: number) {
    raf = 0
    const gl = renderer,
      view = current
    if (!view || !gl || disposed || document.hidden || view.paused || arriving) return
    try {
      mount()
      const { rooms, frame, flight, reduced } = view
      const selected = rooms.findIndex((r) => r.id === flight?.id)
      const moving = selected >= 0
      const out = flight?.direction === 'out'
      let travel = 0
      if (moving) {
        if (transition !== undefined) {
          const elapsed = Math.max(0, now - transition)
          // Shader upload, returning from a background tab or a missed vsync
          // should not jump forward by half a flight in a single frame.
          progress = Math.min(1, progress + Math.min(40, elapsed) / duration)
          transition = Math.max(transition, now)
        }
        const t = progress * progress * (3 - 2 * progress)
        travel = out ? 1 - t : t
        paint(view, selected, travel)
      }
      const boxes = openings(frame, Math.max(0, selected), travel)
      const kx = surface.width / frame.w,
        ky = surface.height / frame.h
      if (pending.size && moving && transition !== undefined) {
        const deadline = performance.now() + 6
        for (const [index, work] of pending) {
          // Never leave a hole if the tab missed a frame during a resize.
          if (boxes[index].height) complete(work)
          else {
            if (performance.now() >= deadline) continue
            let step = work.next()
            while (!step.done && performance.now() < deadline) step = work.next()
            if (!step.done) continue
          }
          pending.delete(index)
        }
      }
      let due = Infinity
      gl.setScissorTest(true)
      for (const [i, room] of rooms.entries()) {
        const row = scenes.get(room.id),
          box = boxes[i]
        if (!row || !box || box.height <= 0) continue
        if (moving || now >= row.next) {
          const x = Math.floor(box.left * kx),
            top = Math.floor(box.top * ky)
          const w = Math.ceil((box.left + box.width) * kx) - x,
            h = Math.ceil((box.top + box.height) * ky) - top
          const y = surface.height - top - h
          const viewport = box.viewport ?? box
          if (box.viewport)
            gl.setViewport(
              Math.floor(viewport.left * kx),
              Math.floor(surface.height - (viewport.top + viewport.height) * ky),
              Math.ceil(viewport.width * kx),
              Math.ceil(viewport.height * ky),
            )
          else gl.setViewport(x, y, w, h)
          gl.setScissor(x, y, w, h)
          const active = row.model.draw(
            gl,
            now,
            viewport.width,
            viewport.height,
            i === selected ? travel : 0,
            moving,
            reduced,
            frame,
          )
          if (!moving && (row.next === 0 || row.active || active)) {
            captions(row, box.width, box.height, room.showcase?.display ? box.width * 0.144 : 0)
          }
          row.active = active
          row.next = now + (reduced ? Infinity : active ? (slow > 4 ? 100 : 66) : 410)
        }
        due = Math.min(due, row.next)
      }
      gl.setScissorTest(false)
      if (moving && flight && !out && !flight.restore && !primed && progress > 0.35) {
        primed = true
        scenes.get(flight.id)?.model.warmIndoor(gl)
      }
      // rAF stamps the start of a frame. Mixing that with the end of the
      // first draw can leave the camera stationary for an extra refresh.
      if (moving && transition === undefined) transition = now
      if (!layer.hasAttribute('data-painted')) layer.dataset.painted = ''
      if (moving && flight && progress >= 1) {
        if (!out) {
          arriving = flight.id
          if (!flight.restore) transferred = holdArrival(flight.id, gl, scenes.get(flight.id)!.model.retain)
        }
        finish(flight)
        return
      }
      slow = Math.max(0, Math.min(12, slow + (performance.now() - now > 36 ? 1 : -1)))
      if (moving) raf = requestAnimationFrame(tick)
      else if (Number.isFinite(due))
        timer = window.setTimeout(
          () => {
            timer = 0
            raf = requestAnimationFrame(tick)
          },
          Math.max(0, due - performance.now() - 5),
        )
    } catch (error) {
      console.warn('办公楼已切换到工位列表', error)
      fallback()
    }
  }
  function refresh(view: View) {
    halt()
    const { frame, rooms, flight } = view
    const resize = frame !== current?.frame
    const reset = resize || view.wing !== current?.wing || current.flight !== flight
    const wake = reset || current?.paused !== view.paused || current?.reduced !== view.reduced
    const prior = current?.flight
    if (prior !== flight) {
      primed = false
      // Reverse from the last frame actually displayed, even on a slow GPU.
      const reverse = flight && prior?.id === flight.id && prior.direction !== flight.direction
      progress = reverse ? 1 - progress : 0
      transition = undefined
    }
    current = view
    if (!frame.w || !frame.h || !frame.count) return
    if (resize) {
      const ratio = Math.min(devicePixelRatio || 1, 2, Math.sqrt(3000000 / (frame.w * frame.h)))
      facade.width = Math.round(frame.w * ratio)
      facade.height = Math.round(frame.h * ratio)
      if (surface.parentElement === facade.parentElement)
        renderer?.setDrawingBufferSize(facade.width, facade.height, 1)
    }
    if (reset && !flight) paint(view)
    if (!renderer) {
      if (flight) finish(flight)
      return
    }
    try {
      if (!flight) clearStandby(renderer)
      // Keep the indoor picture on screen until the authorised feed arrives.
      if (!flight && !rooms.length) mount()
      if ((resize || !rooms.length) && surface.parentElement === facade.parentElement) {
        renderer.setScissorTest(false)
        renderer.setClearColor(0x223d3b)
        renderer.clear()
      }
      for (const [id, old] of scenes) {
        if (!rooms.some((r) => r.id === id)) {
          old.model.dispose()
          scenes.delete(id)
        }
      }
      const sections = layer.querySelectorAll<HTMLElement>('.lodge-floor')
      function* prepare(project: LodgeRoom, i: number) {
        const { space } = project
        const area = space && currentArea(project.id, space)
        const people = stationsFor(project.people, space, area)
        const room = {
          id: project.id,
          area,
          people,
          room: areaDecor(project.room, space, area),
          meeting: project.meeting.filter((id) => people.some((p) => p.id === id)),
        }
        const shape = worldKey(
          room.id,
          room.people,
          room.room,
          portraitLayout(room.people.length, frame.w, frame.h),
          area,
        )
        const state = JSON.stringify([room.people, room.meeting, project.showcase?.display?.id])
        let row = scenes.get(room.id)
        if (row && flight && !resize && transition !== undefined) return
        const initial = !row || shape !== row.shape
        if (!row || initial) {
          row?.model.dispose()
          row = {
            model: yield* prepareFloor(
              room,
              frame.w,
              frame.h,
              () => invalidate(room.id),
              flight?.direction === 'out' && flight.id !== room.id ? renderer : undefined,
            ),
            shape,
            state: '',
            next: 0,
            active: false,
            badges: [],
          }
          scenes.set(room.id, row)
        }
        const element = sections[i]
        if (element) element.dataset.world = row.model.id
        if (resize) row.model.resize(frame.w, frame.h)
        if (reset || initial) row.model.aim(flight?.id === room.id ? camera(room.id) : undefined)
        if (
          initial &&
          !row.model.resumed &&
          flight?.direction === 'out' &&
          flight.id !== room.id &&
          renderer
        ) {
          yield
          yield* row.model.warm(renderer)
        }
        // While the eye moves, even a meeting or a late status update must
        // not advance the actor or replace the texture under the camera.
        if (!flight && (row.state !== state || wake)) {
          row.model.update(room)
          row.badges = Array.from(element?.querySelectorAll<HTMLElement>('.lodge-tag') ?? [])
          row.state = state
          row.next = 0
        }
      }
      const selected = rooms.findIndex((r) => r.id === flight?.id)
      const order = rooms.map((_, i) => i).sort((a, b) => Math.abs(a - selected) - Math.abs(b - selected))
      for (const i of order) {
        const project = rooms[i]
        const work = prepare(project, i)
        if (flight?.direction === 'out' && selected >= 0 && i !== selected && !scenes.has(project.id))
          pending.set(i, work)
        else complete(work)
      }
      if (!view.paused && rooms.length && !document.hidden) raf = requestAnimationFrame(tick)
    } catch (error) {
      console.warn('无法绘制实时工位', error)
      fallback()
    }
  }
  const visibility = () => {
    halt()
    if (current && !document.hidden) {
      for (const row of scenes.values()) row.next = 0
      refresh(current)
    }
  }
  document.addEventListener('visibilitychange', visibility)
  return {
    refresh,
    dispose() {
      disposed = true
      halt()
      lake.onload = null
      document.removeEventListener('visibilitychange', visibility)
      surface.removeEventListener('webglcontextlost', fallback)
      release()
    },
  }
}
