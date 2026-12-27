import * as T from 'three'
import type { OfficeSceneProps, PickKind } from './types.js'
import type { Station } from './station.js'
import type { Lens } from './camera.js'

type Reading = () => OfficeSceneProps

const face = new T.Vector3()
const line = new T.Vector3()
const target = new T.Vector3()

export function picking(stations: Station[], walls: T.Group[]) {
  const caster = new T.Raycaster()
  const parts = new Map<T.Object3D, { index: number; kind: PickKind; defectId?: string }>()
  const furniture: T.Object3D[] = []
  const sphere = new T.Sphere()
  stations.forEach((s, index) => {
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
    return !blocking.some((hit) => hit.object instanceof T.Mesh && !hit.object.material.transparent)
  }
  return (camera: T.Camera, view: OfficeSceneProps['view'], x: number, y: number, keyboard = false) => {
    caster.far = view === 'walk' ? 2.61 : 65
    caster.setFromCamera(new T.Vector2(x, y), camera)
    const hit = caster.intersectObjects(furniture, true).find(visiblePart)
    let distance = hit?.distance ?? caster.far
    let picked = hit && parts.get(hit.object)
    for (let index = 0; index < stations.length; index++) {
      for (const { model, id } of stations[index].objects.bugs) {
        if (!model.visible) continue
        sphere.radius = 0.21 * model.scale.x
        model.getWorldPosition(sphere.center)
        if (caster.ray.intersectSphere(sphere, target) && target.distanceTo(caster.ray.origin) < distance) {
          distance = target.distanceTo(caster.ray.origin)
          picked = { index, kind: 'bug', defectId: id }
        }
      }
    }
    if (picked && unobstructed(distance)) return picked
    if (!keyboard || view !== 'walk') return undefined
    camera.getWorldDirection(face)
    let nearest = 2.61,
      match = -1
    for (let i = 0; i < stations.length; i++) {
      const seat = stations[i].seat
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
  let hoverFrame = 0
  function clearHover() {
    if (hoverFrame) cancelAnimationFrame(hoverFrame)
    hoverFrame = 0
    context.hover()
  }
  canvas.addEventListener('pointerleave', clearHover, { signal })
  const distance = () => {
    const [a, b] = points.values()
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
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
      if (e.button !== 0 || settings().paused) return
      canvas.focus({ preventScroll: true })
      if (!points.size) {
        pointer.x = e.clientX
        pointer.y = e.clientY
        dragged = false
      } else dragged = true
      canvas.setPointerCapture(e.pointerId)
      points.set(e.pointerId, { x: e.clientX, y: e.clientY })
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
        if (view === 'overview' && e.pointerType === 'mouse') {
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
      dragged = true
      const dx = e.clientX - start.x,
        dy = e.clientY - start.y
      const pinch = points.size === 2 && view === 'overview' ? distance() : 0
      start.x = e.clientX
      start.y = e.clientY
      if (pinch) lens.zoom(distance() / pinch)
      else if (view === 'walk') {
        lens.pose.yaw += dx * 0.00453
        lens.pose.pitch = T.MathUtils.clamp(lens.pose.pitch + dy * 0.00378, -1.02, 0.696)
      } else if (view === 'overview') {
        clearHover()
        lens.nudge(dx / canvas.clientWidth, dy / canvas.clientHeight)
      }
      invalidate()
    },
    { signal },
  )
  canvas.addEventListener(
    'pointerup',
    (e) => {
      if (!points.delete(e.pointerId) || dragged || settings().paused) return
      const b = canvas.getBoundingClientRect()
      pick(((e.clientX - b.left) / b.width) * 2 - 1, 1 - ((e.clientY - b.top) / b.height) * 2)
    },
    { signal },
  )
  canvas.addEventListener('lostpointercapture', (e) => points.delete(e.pointerId), { signal })
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (settings().paused || settings().view !== 'overview' || e.metaKey || e.ctrlKey) return
      e.preventDefault()
      clearHover()
      lens.zoom(Math.exp(-e.deltaY * 0.00137))
      invalidate()
    },
    { passive: false, signal },
  )
  const moves = new Set(['KeyA', 'KeyW', 'KeyS', 'KeyD', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'])
  window.addEventListener(
    'keydown',
    (e) => {
      const { view, paused, onExit } = settings()
      if (paused || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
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
