import * as T from 'three'
import type { OfficeSceneProps, PickKind } from './types.js'
import type { Station } from './station.js'
import type { Lens } from './camera.js'

type Reading = () => OfficeSceneProps

const face = new T.Vector3()
const line = new T.Vector3()
const target = new T.Vector3()

type PickableStation = Pick<Station, 'group' | 'seat'> & {
  frame: T.Mesh
  person: Pick<Station['person'], 'group' | 'chair'>
  display: Pick<Station['display'], 'panel'>
  objects: Pick<Station['objects'], 'bugs'>
}

export function picking(stations: (PickableStation | undefined)[], walls: T.Group[]) {
  const caster = new T.Raycaster()
  const parts = new Map<T.Object3D, { index: number; kind: PickKind; defectId?: string }>()
  const furniture: T.Object3D[] = []
  const sphere = new T.Sphere()
  const local = new T.Vector3()
  // The screen texture is single-sided. A ray from behind first hits the
  // monitor casing, merged into the desk mesh. Test only that local volume.
  const monitor = new T.Box3(new T.Vector3(-0.58, 0.887, -0.947), new T.Vector3(0.58, 1.525, -0.826))
  stations.forEach((s, index) => {
    if (!s) return
    for (const [o, kind] of [
      [s.person.group, 'person'],
      [s.person.chair, 'person'],
      [s.frame, 'person'],
      [s.display.panel, 'screen'],
    ] as const) {
      furniture.push(o)
      o.traverse((child) => parts.set(child, { kind, index }))
    }
  })
  function visiblePart(hit: T.Intersection) {
    for (let p: T.Object3D | null = hit.object; p; p = p.parent) if (!p.visible) return false
    return true
  }
  function unobstructed(distance: number) {
    caster.far = distance - 0.012
    const blocking = caster.intersectObjects(
      walls.filter((group) => group.visible),
      true,
    )
    // Contact shadows are transparent decals and must never intercept pointer events.
    return !blocking.some(
      (hit) => visiblePart(hit) && hit.object instanceof T.Mesh && !hit.object.material.transparent,
    )
  }
  return (camera: T.Camera, view: OfficeSceneProps['view'], x: number, y: number, keyboard = false) => {
    caster.far = view === 'walk' ? 2.61 : 65
    if (view === 'walk') {
      // Walking reach is measured from the eye.
      caster.setFromCamera(new T.Vector2(x, y), camera)
    } else {
      // Start at the visible near plane for both lenses and all intermediate
      // frames, whose rays need not originate at camera.position.
      const origin = caster.ray.origin.set(x, y, -1).unproject(camera)
      caster.ray.direction.set(x, y, 0).unproject(camera).sub(origin).normalize()
    }
    const hit = caster.intersectObjects(furniture, true).find(visiblePart)
    let distance = hit?.distance ?? caster.far
    let picked = hit && parts.get(hit.object)
    if (
      hit &&
      picked &&
      hit.object === stations[picked.index]?.frame &&
      monitor.containsPoint(hit.object.worldToLocal(local.copy(hit.point)))
    )
      picked = { index: picked.index, kind: 'screen' }
    for (let index = 0; index < stations.length; index++) {
      const desk = stations[index]
      if (!desk?.group.visible || !desk.person.group.visible) continue
      for (const { model, id } of desk.objects.bugs) {
        if (!model.visible) continue
        sphere.radius = 0.21 * model.scale.x
        model.getWorldPosition(sphere.center)
        if (!caster.ray.intersectSphere(sphere, target)) continue
        const range = target.distanceTo(caster.ray.origin)
        if (range >= caster.near && range < distance) {
          distance = target.distanceTo(caster.ray.origin)
          picked = { index, kind: 'bug', defectId: id }
        }
      }
    }
    if (picked && unobstructed(distance))
      return stations[picked.index]?.person.group.visible ? picked : undefined
    if (!keyboard || view !== 'walk') return undefined
    camera.getWorldDirection(face)
    let nearest = 2.61,
      match = -1
    for (let i = 0; i < stations.length; i++) {
      const desk = stations[i]
      if (!desk?.person.group.visible || !desk.group.visible) continue
      const seat = desk.seat
      target.set(seat.x, 1.19, seat.z)
      line.subVectors(target, camera.position)
      const range = line.length()
      line.normalize()
      if (range >= nearest || face.dot(line) < 0.715) continue
      caster.set(camera.position, line)
      caster.far = range
      const front = caster.intersectObjects(furniture, true).find(visiblePart)
      if (front && parts.get(front.object)?.index === i && unobstructed(front.distance)) {
        nearest = range
        match = i
      }
    }
    return match < 0 ? undefined : { index: match, kind: 'person' as const, defectId: undefined }
  }
}

interface Context {
  settings: Reading
  lens: Lens
  takeOver: () => void
  invalidate: () => void
  pick: (x: number, y: number, byKey?: boolean) => void
  hover: (x?: number, y?: number) => void
}
export function controls(canvas: HTMLCanvasElement, joystick: HTMLDivElement, context: Context) {
  const { settings, lens, invalidate, pick } = context
  const keys = new Set<string>()
  const life = new AbortController()
  const signal = life.signal
  const stick = { x: 0, y: 0 }
  const pointer = { x: 0, y: 0 }
  const points = new Map<number, { x: number; y: number }>()
  const arrow = joystick.firstElementChild as HTMLElement
  let dragged = false,
    controller: number | undefined
  let levelY: number | undefined
  let rotated = false
  let hoverFrame = 0
  function clearHover() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    context.hover()
  }
  canvas.addEventListener('pointerleave', clearHover, { signal })
  let pinch: ReturnType<Lens['pinch']> | undefined
  function pair(): [number, number, number] {
    const [a, b] = points.values()
    const box = canvas.getBoundingClientRect()
    return [
      ((a.x + b.x) * 0.5 - box.left) / box.width - 0.5,
      ((a.y + b.y) * 0.5 - box.top) / box.height - 0.5,
      Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    ]
  }
  function stop() {
    stick.x = stick.y = 0
    arrow.style.transform = ''
    controller = undefined
  }
  function reset() {
    clearHover()
    keys.clear()
    points.clear()
    pinch = undefined
    stop()
  }
  function moveJoystick(e: PointerEvent) {
    if (controller !== e.pointerId || settings().paused) return
    const box = joystick.getBoundingClientRect()
    const x = e.clientX - box.left - box.width / 2
    const y = e.clientY - box.top - box.height / 2
    const max = box.width * 0.299
    const len = Math.max(max, Math.hypot(x, y))
    stick.x = x / len
    stick.y = y / len
    arrow.style.transform = 'translate(' + stick.x * max + 'px,' + stick.y * max + 'px)'
    invalidate()
  }
  joystick.addEventListener(
    'pointerdown',
    (e) => {
      if (settings().paused || settings().view !== 'walk' || controller !== undefined) return
      joystick.setPointerCapture(e.pointerId)
      controller = e.pointerId
      moveJoystick(e)
    },
    { signal },
  )
  joystick.addEventListener('pointermove', moveJoystick, { signal })
  joystick.addEventListener(
    'lostpointercapture',
    (e) => {
      if (e.pointerId === controller) stop()
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0 || settings().paused || points.size >= 2) return
      clearHover()
      canvas.focus({ preventScroll: true })
      lens.stopAdjustment()
      lens.cancelAlignment()
      rotated = false
      levelY = undefined
      if (!points.size) {
        pointer.x = e.clientX
        pointer.y = e.clientY
        dragged = false
      } else dragged = true
      canvas.setPointerCapture(e.pointerId)
      points.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (points.size === 2 && settings().view === 'overview') pinch = lens.pinch(...pair())
      if (points.size === 2 && settings().view === 'desk') {
        const scale = lens.deskZoom / pair()[2]
        pinch = (_x, _y, distance) => {
          lens.deskZoom = distance * scale
        }
      }
    },
    { signal },
  )
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const start = points.get(e.pointerId)
      const { view, paused } = settings()
      if (paused) return
      if (!start) {
        if (!points.size && view !== 'walk' && e.pointerType === 'mouse') {
          if (hoverFrame) cancelAnimationFrame(hoverFrame)
          hoverFrame = requestAnimationFrame(() => {
            hoverFrame = 0
            const b = canvas.getBoundingClientRect()
            context.hover(
              ((e.clientX - b.left) / b.width) * 2 - 1,
              1 - ((e.clientY - b.top) / b.height) * 2,
            )
          })
        }
        return
      }
      if (!dragged && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) < 5) return
      context.takeOver()
      const dx = e.clientX - start.x
      let dy = e.clientY - start.y
      // A horizontal orbit should stay level through small hand movements.
      // Intentional diagonal drags, panning and pinching remain one-to-one.
      if (view !== 'walk' && !e.shiftKey && points.size === 1) {
        if (!dragged && Math.abs(dx) > 2.5 * Math.abs(dy)) levelY = start.y
        if (levelY !== undefined) {
          const offset = e.clientY - levelY
          const slack = T.MathUtils.clamp(canvas.clientHeight * 0.016, 6, 14)
          dy = offset - T.MathUtils.clamp(offset, -slack, slack)
          if (dy) levelY = undefined
        }
      } else levelY = undefined
      dragged = true
      start.x = e.clientX
      start.y = e.clientY
      if (points.size === 2 && pinch) {
        pinch(...pair())
      } else if (view === 'walk') {
        lens.pose.yaw += dx * 0.00453
        lens.pose.pitch = T.MathUtils.clamp(lens.pose.pitch + dy * 0.00378, -1.02, 0.696)
      } else if (view === 'desk') {
        lens.rotateDesk(
          (-dx * Math.PI) / Math.max(240, canvas.clientWidth * 0.67),
          (dy * 1.68) / canvas.clientHeight,
        )
      } else if (view === 'overview') {
        if (e.shiftKey) lens.nudge(dx / canvas.clientWidth, dy / canvas.clientHeight)
        else {
          rotated = true
          lens.rotate(
            (-dx * Math.PI) / Math.max(255, canvas.clientWidth * 0.67),
            (dy * 1.68) / canvas.clientHeight,
          )
        }
      }
      invalidate()
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (!points.delete(e.pointerId)) return
      pinch = undefined
      if (rotated && !points.size && !settings().paused && settings().view === 'overview') {
        lens.align()
        invalidate()
      }
      if (dragged || settings().paused) return
      const b = canvas.getBoundingClientRect()
      pick(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2)
    },
    { signal },
  )
  const cancelPointer = (e: PointerEvent) => {
    if (points.delete(e.pointerId)) pinch = undefined
  }
  canvas.addEventListener('lostpointercapture', cancelPointer, { signal })
  canvas.addEventListener('pointercancel', cancelPointer, { signal })
  let lastExitWheel = -Infinity
  // The pointer can still be over the ticket after clicking "去工位".
  // Include the dock summary, leaving popovers and other panels alone.
  const stage = canvas.closest<HTMLElement>('.stage') ?? canvas
  stage.addEventListener(
    'wheel',
    (e) => {
      const { paused, view, reducedMotion, onExit } = settings()
      if (paused || view === 'walk' || e.metaKey || e.ctrlKey) return
      if (
        e.target !== canvas &&
        !(
          view === 'desk' &&
          e.target instanceof Element &&
          e.target.closest('.scene-dock.at-desk') &&
          !e.target.closest('.toys, input, textarea, [contenteditable]')
        )
      )
        return
      e.preventDefault()
      if (!e.deltaY || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return
      const desk = view === 'desk'
      const outward = e.deltaY > 0
      // Keep the tail of a trackpad scroll from zooming the restored overview.
      if (!desk && outward && e.timeStamp - lastExitWheel < 180) {
        lastExitWheel = e.timeStamp
        return
      }
      lastExitWheel = -Infinity
      clearHover()
      // Use the pending zoom, even when several ticks arrive in one frame.
      if (desk && outward && Math.round(lens.targetDeskZoom * 100) <= 100) {
        lastExitWheel = e.timeStamp
        onExit('overview')
        return
      }
      context.takeOver()
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1
      const factor = Math.exp(-e.deltaY * unit * 0.00137)
      const box = canvas.getBoundingClientRect()
      lens.adjust(desk, reducedMotion ? 0 : 0.135, () => {
        if (desk) lens.deskZoom = outward ? Math.max(1, lens.deskZoom * factor) : lens.deskZoom * factor
        else
          lens.zoom(
            factor,
            (e.clientX - box.left) / box.width - 0.5,
            (e.clientY - box.top) / box.height - 0.5,
          )
      })
      invalidate()
    },
    { capture: true, passive: false, signal },
  )
  const moves = new Set(['KeyA', 'KeyW', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
  window.addEventListener(
    'keydown',
    (e) => {
      const { view, paused, onExit } = settings()
      if (
        paused ||
        e.defaultPrevented ||
        document.querySelector(':popover-open') ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.isComposing
      )
        return
      const el = e.target
      if (
        el instanceof HTMLElement &&
        (el.isContentEditable ||
          el.closest('input, textarea, select, [role="textbox"], dialog, [role="dialog"]'))
      )
        return
      if (e.code === 'Escape' && !e.repeat && view !== 'overview') {
        e.preventDefault()
        onExit()
        return
      }
      if (view !== 'walk') return
      if (e.code === 'KeyE' && !e.repeat) {
        pick(0, 0, true)
        return
      }
      if (moves.has(e.code)) {
        if (
          e.code.startsWith('Arrow') &&
          el instanceof HTMLElement &&
          el !== canvas &&
          el !== document.body
        )
          return
        e.preventDefault()
        keys.add(e.code)
        invalidate()
      }
    },
    { signal },
  )
  window.addEventListener('keyup', (e) => keys.delete(e.code), { signal })
  window.addEventListener('blur', reset, { signal })
  window.addEventListener(
    'focusin',
    (e) => {
      if (e.target instanceof HTMLElement && e.target !== canvas && e.target !== joystick) reset()
    },
    { signal },
  )
  document.addEventListener('visibilitychange', reset, { signal })
  return {
    keys,
    stick,
    reset,
    dispose: () => {
      life.abort()
      clearHover()
    },
  }
}
