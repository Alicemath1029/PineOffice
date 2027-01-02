import * as T from 'three'
import type { OfficeSceneProps, PickKind } from './types.js'
import { occupied } from '../space.js'
import { acquireWorld } from './world.js'
import { clearStandby } from './standby.js'
import { localToWorld } from './layout.js'
import { indirect } from './indirect.js'
import { CameraMove, followVisitor } from './transition.js'
import { Lens, walk, type RoomView } from './camera.js'
import { picking, controls } from './controls.js'
import { projectPanel } from './screen-projection.js'
import { Effects } from './props.js'
import { defaultRoom } from '../../../../packages/shared/room.js'

// Only reposition anchored HTML controls when projection, labels or viewport change.
function labels(host: HTMLElement) {
  const anchor = new T.Vector3()
  const entries = new Map<string, HTMLElement>()
  let from: HTMLElement | undefined,
    to: HTMLElement | undefined,
    pin: HTMLButtonElement | null = null
  let paths: NodeListOf<SVGPathElement> | undefined
  const scan = () => {
    from = to = undefined
    pin = host.querySelector('.arc-pin')
    paths = pin ? host.querySelectorAll('.handoff-arc path') : undefined
    entries.clear()
    host.querySelectorAll<HTMLElement>('[data-seat-id]').forEach((el) => {
      entries.set(el.dataset.seatId!, el)
      if (el.dataset.handoff === 'from') from = el
      if (el.dataset.handoff === 'to') to = el
    })
  }
  scan()
  function begin(height: number) {
    // A vacant study has no projected labels. The upper window remains
    // available for the first-delivery screen and floor navigation.
    clearance = entries.size ? Infinity : height * 0.4
  }
  function hide() {
    for (const element of entries.values()) element.style.visibility = 'hidden'
  }
  // Reserve only the clear portion of the rear window. Use the projected
  // labels, not DOM reads, to avoid forcing layout on each animation tick.
  let clearance = Infinity
  function reserve() {
    const value = Number.isFinite(clearance) ? Math.max(0, Math.floor(clearance)) : 0
    host.style.setProperty('--display-clearance', value + 'px')
    host.toggleAttribute('data-rig', value > 0)
  }
  function place(
    id: string,
    camera: T.Camera,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    edge = 0,
    inset = false,
  ) {
    const el = entries.get(id)
    if (!el) return
    anchor.set(x, y, z).project(camera)
    const raw = ((1 + anchor.x) * width) / 2 + edge
    const projected = ((1 - anchor.y) * height) / 2
    // The compact side tag on a phone sits between the shoulder and the edge.
    const margin = edge && inset ? 56 : Math.min(62, width * 0.113) * (edge ? 2 : 1)
    const px = inset && Math.abs(anchor.x) <= 1 ? T.MathUtils.clamp(raw, margin, width - margin) : raw
    const py =
      edge && projected > 0 && projected < height
        ? T.MathUtils.clamp(
            projected,
            Math.min(106, height * 0.26),
            height - Math.min(height * 0.29, width <= 1050 ? 212 : 164),
          )
        : projected
    const align = edge < 0 ? 'left' : edge > 0 ? 'right' : ''
    if (el.dataset.edge !== align) el.dataset.edge = align
    const visible =
      anchor.z >= -1 && anchor.z < 1 && px >= margin && px <= width - margin && py > 43 && py < height - 12
    el.style.visibility = visible ? 'visible' : 'hidden'
    if (visible) {
      clearance = Math.min(clearance, py - (edge ? 40 : height <= 540 ? 48 : 59))
      el.style.left = Math.round(px) + 'px'
      el.style.top = Math.round(py) + 'px'
    }
    return visible
  }
  function restore(id: string) {
    const el = entries.get(id)
    if (document.activeElement !== document.body && document.activeElement !== host.querySelector('canvas'))
      return
    if (el?.style.visibility === 'visible') el.focus({ preventScroll: true })
    else document.querySelector<HTMLElement>('[data-team-heading]')?.focus({ preventScroll: true })
  }
  let pointed: HTMLElement | undefined
  function mark(id?: string, kind?: PickKind | 'label') {
    if (pointed) delete pointed.dataset.pointing
    pointed = id ? entries.get(id) : undefined
    if (pointed && kind) pointed.dataset.pointing = kind
  }
  function connect(width: number) {
    if (!pin || !paths) return
    const visible = from?.style.visibility === 'visible' && to?.style.visibility === 'visible'
    if (!visible || !from || !to) {
      pin.style.visibility = 'hidden'
      paths.forEach((p) => p.removeAttribute('d'))
      return
    }
    // Use the same projected coordinates as the nameplates, even while
    // walking to a meeting. Do not force layout reads on animation frames.
    const ax = parseFloat(from.style.left),
      ay = parseFloat(from.style.top) - 17
    const bx = parseFloat(to.style.left),
      by = parseFloat(to.style.top) - 17
    const tall = Math.abs(bx - ax) < Math.abs(by - ay)
    const bend = Math.min(146, Math.hypot(bx - ax, by - ay) * 0.5)
    const cx = (ax + bx) / 2,
      cy = (ay + by) / 2
    const x = tall ? T.MathUtils.clamp(cx + (cx < width / 2 ? 1 : -1) * bend, 62, width - 62) : cx
    const y = tall ? cy : Math.max(94, cy - bend * 0.68)
    const d = 'M' + ax + ' ' + ay + ' Q' + (2 * x - cx) + ' ' + (2 * y - cy) + ' ' + bx + ' ' + by
    paths.forEach((p) => p.setAttribute('d', d))
    pin.style.left = x + 'px'
    pin.style.top = y + 'px'
    pin.style.visibility = 'visible'
  }
  return { scan, hide, place, restore, mark, connect, begin, reserve }
}

export function engine(
  canvas: HTMLCanvasElement,
  joystick: HTMLDivElement,
  initial: OfficeSceneProps,
  portrait: boolean,
  roomView?: RoomView,
  arrivingRenderer?: T.WebGLRenderer,
) {
  let settings = initial
  let firstPaint = true
  let lent = false
  let returned = false
  let cancelPreparation: (() => void) | undefined
  const host = canvas.parentElement!
  const decor = initial.room ?? defaultRoom()
  const context = canvas.getContext('webgl2', {
    antialias: true,
    preserveDrawingBuffer: true,
    alpha: false,
    powerPreference: 'low-power',
  })
  if (!context) throw Error('无法启动 WebGL 2')
  const renderer =
    arrivingRenderer ??
    new T.WebGLRenderer({
      canvas,
      context,
      antialias: true,
      preserveDrawingBuffer: true,
      alpha: false,
      powerPreference: 'low-power',
    })
  // Cache the sun pass. Furniture and pose changes share the same soft contact shadows.
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFShadowMap
  renderer.shadowMap.autoUpdate = false
  renderer.shadowMap.needsUpdate = true
  let detail = indirect(renderer)
  const { world, release } = acquireWorld(
    initial.workspaceId,
    initial.people,
    decor,
    portrait,
    invalidate,
    initial.area,
  )
  const { plan, scene, agents, walls, stations, cutaway } = world
  canvas.dataset.world = scene.uuid
  const lens = new Lens(plan)
  lens.setOccupied(occupied(initial.people), !!initial.meeting?.length)
  const overlay = labels(host)
  const effects = new Effects()
  let choose = picking(stations, walls)
  let revision = world.stationRevision
  const facing = new T.Vector3()
  const visitor = new T.Vector3()
  const moveCamera = new CameraMove()
  let camera: T.OrthographicCamera | T.PerspectiveCamera = lens.overview()
  let resized = true
  let settled = false
  let restoreId: string | null = null
  let focalDistance = lens.focusDistance
  let wake = 0
  function takeOver() {
    settled = false
    moveCamera.cancel()
    restoreId = null
  }
  let width = 0,
    height = 0,
    light = false
  let dirty = true,
    raf = 0,
    disposed = false,
    failed = false,
    visible = true
  let then = 0,
    slow = 0
  let reaction = initial.reaction?.nonce
  let hovered = -1
  let pointing: PickKind | 'label' | undefined
  function focus(index: number, kind?: PickKind | 'label') {
    if (hovered === index && pointing === kind) return
    hovered = index
    pointing = kind
    const id = settings.people[index]?.id
    overlay.mark(id, kind)
    canvas.toggleAttribute('data-monitor', kind === 'screen' && id === settings.selectedId)
    canvas.style.cursor = hovered >= 0 ? 'pointer' : ''
    invalidate()
  }
  function overLabel(e: PointerEvent) {
    if (e.pointerType !== 'mouse' || settings.view !== 'overview' || settings.paused) return
    const label = e.target instanceof Element && e.target.closest<HTMLElement>('[data-seat-id]')
    if (!label || (e.relatedTarget instanceof Node && label.contains(e.relatedTarget))) return
    if (e.type === 'pointerout') focus(-1)
    else
      focus(
        settings.people.findIndex((p) => p.id === label.dataset.seatId),
        'label',
      )
  }
  host.addEventListener('pointerover', overLabel)
  host.addEventListener('pointerout', overLabel)
  function schedule() {
    if (wake) window.clearTimeout(wake)
    wake = 0
    if (!disposed && !failed && !raf && !settings.occluded && !document.hidden && visible)
      raf = requestAnimationFrame(frame)
  }
  function invalidate() {
    dirty = true
    schedule()
  }
  function fail() {
    if (disposed || failed) return
    failed = true
    overlay.hide()
    settings.onFallback()
  }
  const buffer = new T.Vector2()
  function resize() {
    settled = false
    width = canvas.clientWidth
    height = canvas.clientHeight
    if (width < 1 || height < 1) return
    const density = Math.min(
      devicePixelRatio || 1,
      light ? 1 : 1.65,
      Math.sqrt((light ? 960000 : 2400000) / (width * height)),
    )
    if (!lent) {
      renderer.getSize(buffer)
      if (buffer.x !== width || buffer.y !== height || renderer.getPixelRatio() !== density)
        renderer.setDrawingBufferSize(width, height, density)
      else renderer.setViewport(0, 0, width, height)
    }
    lens.resize(width, height)
    resized = true
    invalidate()
  }
  const zoomControl = initial.zoomControl
  let lastZoom = 0,
    lastOrbit = false
  const allowOrbit = () => !settings.paused && settings.view !== 'walk' && !disposed && !failed
  function adjustView(duration: number, change: (desk: boolean) => void) {
    if (!allowOrbit()) return
    takeOver()
    input.reset()
    const desk = settings.view === 'desk'
    const whole = lens.wholeRoom
    lens.adjust(desk, settings.reducedMotion ? 0 : duration, () => change(desk))
    if (whole !== lens.wholeRoom) settings.onWholeRoomChange?.(lens.wholeRoom)
    invalidate()
  }
  function rotate(radians: number) {
    adjustView(0.24, (desk) => (desk ? lens.rotateDesk(radians) : lens.rotate(radians)))
  }
  function resetView() {
    adjustView(0.34, (desk) => (desk ? lens.resetDesk() : lens.resetView()))
  }
  const adjust = (action: 'in' | 'out' | 'fit') => {
    if (action === 'fit') return resetView()
    const direction = action === 'in' ? 1 : -1
    adjustView(0.19, (desk) => {
      if (desk) lens.deskZoom += direction * 0.15
      else lens.zoom(1 + (direction * 0.2) / lens.overviewZoom)
    })
  }
  if (zoomControl) zoomControl.current = adjust
  const input = controls(canvas, joystick, {
    settings: () => settings,
    lens,
    takeOver,
    invalidate,
    hover: (x, y) => {
      if (failed || !width || !height || moveCamera.active || x === undefined || y === undefined)
        return focus(-1)
      const match = choose(camera, settings.view, x, y)
      if (match?.kind === 'person' && settings.people[match.index].id === settings.selectedId)
        return focus(-1)
      focus(match?.index ?? -1, match?.kind)
    },
    pick: (x, y, keyboard) => {
      if (failed || !width || !height) return
      const match = choose(camera, settings.view, x, y, keyboard)
      if (match) settings.onPick(settings.people[match.index].id, match.kind, match.defectId)
    },
  })
  function projectScreen(employeeId: string) {
    if (!settled || disposed || failed || !visible || document.hidden || !canvas.isConnected) return null
    const index = settings.people.findIndex((p) => p.id === employeeId)
    if (index < 0 || width !== canvas.clientWidth || height !== canvas.clientHeight) return null
    const desk = stations[index]
    if (!desk || settings.people[index].vacancy) return null
    const head =
      settings.view === 'desk' && settings.selectedId === employeeId
        ? desk.person.group.getObjectByName('Head')
        : undefined
    const panel = desk.display.panel
    const result = projectPanel(camera, panel, canvas.getBoundingClientRect(), head)
    if (!result || result.points.some(({ x, y }) => x < 0 || y < 0 || x > innerWidth || y > innerHeight))
      return null
    // Reuse the actual picker so a wall or another workstation cannot serve as the anchor.
    const center = panel.getWorldPosition(new T.Vector3()).project(camera)
    const hit = choose(camera, settings.view, center.x, center.y)
    return hit?.index === index && hit.kind === 'screen' ? result : null
  }
  function refresh(next: OfficeSceneProps) {
    if (
      next.people.length !== stations.length ||
      next.area !== initial.area ||
      next.workspaceId !== initial.workspaceId
    )
      return
    if (next.view !== settings.view || next.paused !== settings.paused) input.reset()
    if (next.view !== settings.view) lastZoom = 0
    const changed = next.view !== settings.view || next.selectedId !== settings.selectedId
    if (changed) {
      settled = false
      focus(-1)
      if (settings.view === 'desk' && next.view === 'overview') restoreId = settings.selectedId
      else restoreId = null
      if (then && next.view !== 'walk' && (next.view === 'desk' || settings.view === 'desk')) {
        moveCamera.begin(camera, settings.view === 'desk' && next.view === 'desk')
      } else moveCamera.cancel()
      lens.stopAdjustment()
      lens.cancelAlignment()
      if (next.view === 'desk') lens.resetDesk()
    }
    const suspended = next.reducedMotion || next.paused || !visible || document.hidden
    if (suspended) {
      moveCamera.cancel()
      lens.stopAdjustment(next.reducedMotion)
    }
    if (settings.occluded !== next.occluded) then = 0
    const arriving = !!then && !settings.paused && !settings.people.some((p) => p.stopped && !p.vacancy)
    lens.setOccupied(
      occupied(next.people),
      !!next.meeting?.length,
      !suspended && then && next.view === 'overview' && !moveCamera.active ? 0.45 : 0,
    )
    settings = next
    if (next.occluded) {
      firstPaint = true
      return
    }
    overlay.scan()
    world.refresh(next.people, next.lighting ?? decor.time, suspended, arriving)
    if (revision !== world.stationRevision) {
      revision = world.stationRevision
      choose = picking(stations, walls)
      focus(-1)
    }
    const r = next.reaction
    if (r && r.nonce !== reaction) {
      reaction = r.nonce
      const index = next.people.findIndex((p) => p.id === r.id)
      if (index >= 0) {
        if (r.kind === 'coffee' && !next.reducedMotion) agents[index].breakTime()
        else stations[index]?.objects.trigger(r.kind, world.time)
        if (!next.muted) effects.play(r.kind)
      }
    }
    invalidate()
    // Reclaiming the drawing buffer resizes (and clears) it. Repaint in this
    // layout pass, before the browser can composite the cleared surface.
    if (returned) {
      returned = false
      cancelAnimationFrame(raf)
      frame(performance.now())
    }
  }
  function viewCamera(chosen: number) {
    if (settings.view === 'walk') {
      focalDistance = 2
      return lens.firstPerson()
    }
    if (settings.view === 'desk' && chosen >= 0) {
      const target = lens.desk(plan.seats[chosen])
      focalDistance = followVisitor(
        target,
        plan.seats[chosen],
        agents[chosen].position,
        agents[chosen].pose.rise,
      )
      return target
    }
    const target = lens.overview()
    focalDistance = lens.focusDistance
    return target
  }
  function render(now: number) {
    if (!width || !height) return
    const elapsed = then ? (now - then) / 1000 : 0
    then = now
    const { people, view, selectedId, paused, reducedMotion } = settings
    const still = paused || reducedMotion
    const t = world.time + (paused ? 0 : Math.min(0.23, elapsed))
    const driving =
      view === 'walk' && !paused && walk(world.walkPlan, lens.pose, input.keys, input.stick, elapsed)
    const chosen = people.findIndex((p) => p.id === selectedId)
    const desk = view === 'desk' && chosen >= 0
    const wide = !desk && view !== 'walk'
    const step = world.advance(people, settings.meeting, t, elapsed, reducedMotion, paused)
    let animated = step.animated
    dirty ||= step.returned
    const dt = Math.min(0.04, elapsed)
    const adjusting =
      !paused && (lens.advanceAdjustment(dt) || (wide && lens.advanceAlignment(dt, reducedMotion)))
    if (dirty || driving || moveCamera.active || adjusting || (desk && agents[chosen].pose.rise > 0)) {
      const target = viewCamera(chosen)
      resized = false
      visitor.copy(target.position)
      camera = moveCamera.frame(target, focalDistance, Math.min(0.045, elapsed), wide)
      canvas.toggleAttribute('data-travelling', moveCamera.active)
      const outside =
        (desk || moveCamera.active) &&
        (Math.abs(camera.position.x) > plan.halfWidth ||
          camera.position.z > plan.front ||
          camera.position.z < plan.back)
      if (
        cutaway(
          camera,
          wide || outside || (moveCamera.active && camera.position.y > 3.2),
          moveCamera.overviewMix,
        )
      )
        renderer.shadowMap.needsUpdate = true
      // A steep view projects the last row under the usual bottom toolbar.
      canvas.toggleAttribute('data-overhead', wide && -camera.rotation.x > 0.94)
      if (wide || desk) {
        const orbit = desk ? lens.deskChanged() : lens.hasOrbit()
        if (orbit !== lastOrbit) settings.onOrbitChange?.(orbit)
        lastOrbit = orbit
        camera.getWorldDirection(facing)
        facing.y = 0
        facing.normalize()
        canvas.parentElement?.style.setProperty('--azimuth', Math.atan2(facing.x, -facing.z) + 'rad')
      }
      const percent = Math.round((wide ? lens.overviewZoom : desk ? lens.deskZoom : 0) * 100)
      if (lastZoom !== percent) {
        if (wide || desk) settings.onZoom?.(percent)
        lastZoom = percent
      }
      overlay.begin(height)
      if (desk || moveCamera.active) overlay.hide()
      else
        plan.seats.forEach((seat, i) => {
          if (people[i].vacancy) return
          // Seen side-on, rows project into columns. Place names beside the
          // chairs, clear of the other desks and the camera toolbar.
          if (wide && Math.abs(facing.x) > 0.95 && plan.columns > 1) {
            const gap = 0.7 * lens.pixelsPerUnit
            overlay.place(
              people[i].id,
              camera,
              seat.x,
              1.26,
              seat.z,
              width,
              height,
              Math.sign(facing.x) * gap,
            )
            return
          }
          if (wide && plan.studio) {
            // A fixed offset towards the monitor points into the neighbouring
            // desk when seen diagonally. Give the two overlapping stations
            // outward-facing tags, with the arrow pointing at each head.
            const center = i === 1
            const diagonal = facing.z < 0 && Math.abs(facing.x) > 0.34
            if (diagonal && (center || seat.x * facing.x < 0)) {
              const scale = lens.pixelsPerUnit
              // As the near display turns broadside, clear its outer edge.
              const gap = center
                ? 0.32
                : 0.32 + 0.38 * T.MathUtils.smoothstep(Math.abs(facing.x), 0.66, 0.95)
              const edge = Math.sign(facing.x) * (center ? 1 : -1) * (gap * scale + 8)
              if (overlay.place(people[i].id, camera, seat.x, 1.34, seat.z, width, height, edge)) return
            }
            // If a side tag would leave the viewport, use the overhead
            // position. Compensate for foreshortening when looking down.
            const pitch = -camera.rotation.x
            // At the window seat the display sits directly behind the head.
            // Clear its top edge as more of the desk comes into view.
            const y =
              center && facing.z < -0.88
                ? 1.55 + (1.04 * Math.sin(pitch) + (lens.wholeRoom ? 0.09 : 0.34)) / Math.cos(pitch)
                : 1.3 + 0.53 / Math.cos(pitch)
            overlay.place(people[i].id, camera, seat.x, y, seat.z, width, height)
            return
          }
          if (wide && plan.inward && facing.z < -0.94 && !lens.wholeRoom) {
            if (i >= plan.columns) {
              // The displays now face inward. Leave the outer shoulders clear for labels.
              const gap = (portrait ? 0.34 : 0.43) * lens.pixelsPerUnit + 6
              const edge = Math.sign(seat.x) * gap
              if (overlay.place(people[i].id, camera, seat.x, 1.41, seat.z, width, height, edge, portrait))
                return
            }
            overlay.place(people[i].id, camera, seat.x, 1.92, seat.z, width, height, 0, true)
            return
          }
          // In straight rows a label above the monitor would point at the
          // previous row. Anchor the arrow beside its own seated person.
          if (wide && !lens.wholeRoom && i >= plan.columns && facing.z < -0.94 && seat.yaw === 0) {
            const gap = Math.min(0.44 * lens.pixelsPerUnit + 6, width * 0.173)
            const edge = seat.x > 0 ? gap : -gap
            if (overlay.place(people[i].id, camera, seat.x, 1.43, seat.z, width, height, edge)) return
          }
          // In the long room the far nameplate sits next to the person,
          // leaving the top of the window free without shrinking the desks.
          if (wide && portrait && stations.length === 3 && i === 0 && facing.z < -0.88) {
            const offset = Math.min(48, 0.48 * lens.pixelsPerUnit)
            if (overlay.place(people[i].id, camera, seat.x, 1.45, seat.z, width, height, -offset)) return
          }
          const anchor = localToWorld(seat, 0, -0.421)
          // Keep labels above heads even when the back of each monitor faces us.
          const side = wide ? 1 - Math.max(0, -facing.z) : 0
          if (wide) {
            anchor.x = T.MathUtils.lerp(anchor.x, seat.x, side) + facing.x * 0.421
            anchor.z = T.MathUtils.lerp(anchor.z, seat.z, side) + Math.max(0, facing.z) * 0.421
          }
          const y = 2.075 - side * 0.263
          if (
            !overlay.place(people[i].id, camera, anchor.x, y, anchor.z, width, height) &&
            wide &&
            plan.columns === 1
          )
            overlay.place(people[i].id, camera, seat.x, y, seat.z, width, height, 0, true)
        })
      if (wide && !lastOrbit) overlay.reserve()
    }
    if (restoreId && !moveCamera.active && !paused && wide) {
      overlay.restore(restoreId)
      restoreId = null
    }
    dirty = false
    plan.seats.forEach((seat, index) => {
      const state = people[index]
      if (state.vacancy) return
      const agent = agents[index]
      const away = agent.pose.rise > 0
      if (away && !desk && !moveCamera.active)
        overlay.place(state.id, camera, agent.position.x, 2.075, agent.position.z, width, height)
      const dx = visitor.x - seat.x,
        dz = visitor.z - seat.z
      const near = view === 'walk' && Math.hypot(dx, dz) < 2.09
      const lateral = dx * Math.cos(seat.yaw) - dz * Math.sin(seat.yaw)
      const forward = dx * Math.sin(seat.yaw) + dz * Math.cos(seat.yaw)
      const direction = desk
        ? T.MathUtils.clamp(lateral / 0.72, -1, 1) *
          T.MathUtils.clamp((1 + forward / Math.max(0.001, Math.hypot(dx, dz))) * 0.82, 0, 1)
        : Math.sign(lateral) || 1
      const attending = (desk && chosen === index) || near
      const quiet = still || (light && view === 'walk' && Math.hypot(dx, dz) > 4.2)
      if (
        world.pose(
          index,
          state,
          still,
          now,
          attending ? direction : 0,
          wide && hovered === index ? direction : undefined,
          light,
          quiet,
        )
      )
        animated = true
    })
    world.prepare(renderer)
    overlay.connect(width)
    if (!detail || !detail.draw(scene, camera)) {
      detail?.dispose()
      detail = undefined
      renderer.render(scene, camera)
    }
    if (firstPaint) {
      firstPaint = false
      settings.onFirstPaint?.()
      // Indoor lighting draws to a linear render target. The lobby draws
      // to the display, which requires a second set of shader variants.
      if (!arrivingRenderer && detail && !cancelPreparation && !settings.reducedMotion) {
        const prepare = () => {
          if (!disposed && !failed && !lent && !settings.occluded && !document.hidden)
            renderer.compile(scene, camera)
        }
        if (window.requestIdleCallback) {
          const handle = window.requestIdleCallback(prepare, { timeout: 300 })
          cancelPreparation = () => window.cancelIdleCallback(handle)
        } else {
          // WebKit may have no idle callback. Let the indoor frame reach
          // the screen before submitting the display shader variants.
          const handle = window.setTimeout(prepare, 50)
          cancelPreparation = () => window.clearTimeout(handle)
        }
      }
    }
    settled = !moveCamera.active && !adjusting && !driving && !(desk && agents[chosen].pose.rise > 0)
    if (!light && (animated || driving)) {
      slow = elapsed > 0.041 && elapsed < 0.35 ? slow + 1 : Math.max(0, slow - 1)
      if (slow >= 14) {
        light = true
        detail?.dispose()
        detail = undefined
        renderer.shadowMap.enabled = false
        resize()
      }
    }
    if (!paused && (animated || driving || moveCamera.active || adjusting)) schedule()
    else if (!still && !light && people.some((p) => !p.stopped)) {
      // Breathing and blinking can sleep between samples. Do not count time
      // spent asleep against the GPU budget.
      wake = window.setTimeout(() => {
        slow = 0
        schedule()
      }, 175)
    }
  }
  function frame(now: number) {
    raf = 0
    if (disposed || failed || lent || settings.occluded || !visible || document.hidden) return
    try {
      render(now)
    } catch {
      fail()
    }
  }
  function syncTime() {
    if (disposed || failed || document.hidden) return
    if (!settings.occluded && world.syncTime(settings.lighting ?? decor.time)) invalidate()
  }
  const clock = decor.time === 'local' ? window.setInterval(syncTime, 60000) : undefined
  window.addEventListener('focus', syncTime)
  document.addEventListener('visibilitychange', syncTime)
  const sizeObserver = new ResizeObserver(resize)
  function visibility() {
    if (visible && !document.hidden) invalidate()
    else {
      input.reset()
      if (!settings.occluded) world.stopActions()
      window.clearTimeout(wake)
      moveCamera.cancel()
      lens.stopAdjustment()
      lens.cancelAlignment()
      then = 0
      settled = false
    }
  }
  const viewObserver = new IntersectionObserver((entries) => {
    visible = entries[entries.length - 1].isIntersecting
    visibility()
  })
  sizeObserver.observe(canvas)
  viewObserver.observe(canvas)
  window.addEventListener('resize', resize)
  document.addEventListener('visibilitychange', visibility)
  canvas.addEventListener('webglcontextlost', fail)
  resize()
  if (roomView) lens.restoreRoom(roomView)
  refresh(initial)
  if (initial.area !== undefined && document.documentElement.hasAttribute('data-office-slide')) {
    cancelAnimationFrame(raf)
    frame(performance.now())
  }
  initial.onWholeRoomChange?.(lens.wholeRoom)
  return {
    roomView: () => lens.roomView(),
    isLent: () => lent,
    // A covered indoor view lends the canvas itself, so the departure
    // frame can use the same shader programs and uploaded scene. The
    // building takes ownership if this view unmounts during the flight.
    lendSurface() {
      if (disposed || failed || lent || !settings.occluded || context?.isContextLost()) return
      lent = true
      return {
        renderer,
        restore() {
          if (disposed || failed) return false
          lent = false
          returned = true
          canvas.className = 'pine-world'
          canvas.removeAttribute('aria-hidden')
          if (canvas.parentElement !== host) joystick.before(canvas)
          renderer.setScissorTest(false)
          renderer.shadowMap.enabled = !light
          renderer.renderLists.dispose()
          resize()
          if (!settings.occluded) refresh(settings)
          return true
        },
      }
    },
    getCamera() {
      // A rotation can rebuild the floor plan while indoor rendering sleeps.
      // Resolve the actual sized lens without drawing or advancing the room.
      if (resized) camera = viewCamera(settings.people.findIndex((p) => p.id === settings.selectedId))
      return { camera: camera.clone(), distance: focalDistance }
    },
    refresh,
    projectScreen,
    rotate,
    toggleWholeRoom() {
      if (settings.view === 'overview') adjustView(0.36, () => lens.toggleWholeRoom())
    },
    diagonal() {
      if (settings.view === 'overview') adjustView(0.34, () => lens.diagonal())
    },
    align() {
      if (!allowOrbit()) return
      takeOver()
      input.reset()
      lens.stopAdjustment()
      lens.align(true)
      invalidate()
    },
    resetView,
    hasOrbit: () => (settings.view === 'desk' ? lens.deskChanged() : lens.hasOrbit()),
    dispose() {
      disposed = true
      cancelPreparation?.()
      if (zoomControl?.current === adjust) zoomControl.current = null
      overlay.hide()
      overlay.mark()
      host.style.removeProperty('--azimuth')
      host.style.removeProperty('--display-clearance')
      host.removeAttribute('data-rig')
      host.removeEventListener('pointerover', overLabel)
      host.removeEventListener('pointerout', overLabel)
      window.clearTimeout(wake)
      if (raf) cancelAnimationFrame(raf)
      input.dispose()
      sizeObserver.disconnect()
      viewObserver.disconnect()
      window.clearInterval(clock)
      window.removeEventListener('focus', syncTime)
      document.removeEventListener('visibilitychange', syncTime)
      window.removeEventListener('resize', resize)
      document.removeEventListener('visibilitychange', visibility)
      canvas.removeEventListener('webglcontextlost', fail)
      delete canvas.dataset.world
      release(lent)
      effects.dispose()
      detail?.dispose()
      if (lent) return
      clearStandby(renderer)
      renderer.resetState()
      renderer.dispose()
    },
  }
}
