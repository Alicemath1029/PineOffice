/// <reference types="vite/client" />
import { useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { takeArrival } from '../lodge/arrival.js'
import { engine } from './engine.js'
import { portraitLayout } from './layout.js'
import type { OfficeSceneProps } from './types.js'
import './scene.css'

export type { ScenePerson, OfficeSceneProps, PickKind, ScreenProjection } from './types.js'

function describe(canvas: HTMLCanvasElement, props: OfficeSceneProps) {
  canvas.tabIndex = props.view === 'walk' && !props.paused ? 0 : -1
  canvas.setAttribute(
    'aria-label',
    props.view === 'walk'
      ? '巡视办公室。用 WASD 移动，拖动环视，靠近后按 E 查看，Esc 返回。'
      : props.view === 'desk'
        ? '员工工位。拖动环绕与俯仰，滚轮或双指缩放。默认比例下向下滚动返回全景。点击显示器查看电脑。'
        : '三维办公室。拖动旋转与俯仰，滚轮或双指缩放。点击电脑查看员工的处理过程。',
  )
}

export default function OfficeScene(props: OfficeSceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stick = useRef<HTMLDivElement>(null)
  const world = useRef<ReturnType<typeof engine> | null>(null)
  useImperativeHandle(
    props.screenProjection,
    () => (employeeId: string) => world.current?.projectScreen(employeeId) ?? null,
    [],
  )
  // The engine updates local time in place, without recreating the camera.
  const roster = JSON.stringify([
    props.workspaceId,
    props.area ?? props.people.map((p) => [p.id, p.seatKey, p.appearance]),
    props.people.length,
    props.room,
  ])
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
    if (canvas.current && !world.current?.isLent()) describe(canvas.current, props)
    world.current?.refresh(props)
  }, [props])
  useLayoutEffect(() => {
    const joystick = stick.current!
    let transfer = takeArrival(latest.current.workspaceId)
    let surface = transfer?.domElement ?? document.createElement('canvas')
    surface.className = 'pine-world'
    surface.removeAttribute('aria-hidden')
    describe(surface, latest.current)
    canvas.current = surface
    joystick.before(surface)
    let portrait: boolean | undefined
    function arrange() {
      if (!surface.clientWidth || !surface.clientHeight) return
      const tall = portraitLayout(latest.current.people.length, surface.clientWidth, surface.clientHeight)
      if (portrait === tall) return
      portrait = tall
      const roomView = world.current?.roomView()
      const lent = world.current?.isLent()
      world.current?.dispose()
      world.current = null
      // A rotation may require a new plan while the old canvas is busy
      // drawing the building. Leave it there until that view releases it.
      if (lent) {
        observer.unobserve(surface)
        surface = document.createElement('canvas')
        surface.className = 'pine-world'
        canvas.current = surface
        describe(surface, latest.current)
        joystick.before(surface)
        observer.observe(surface)
      }
      try {
        world.current = engine(surface, joystick, latest.current, tall, roomView, transfer)
        transfer = undefined
        const { orbitControl, onOrbitChange } = latest.current
        if (orbitControl) orbitControl.current = world.current
        onOrbitChange?.(world.current.hasOrbit())
        latest.current.onReadyChange?.(true)
      } catch {
        latest.current.onFallback()
      }
    }
    // Rebuild only when a floor plan changes. Task and pose updates reuse the renderer.
    const observer = new ResizeObserver(arrange)
    observer.observe(surface)
    arrange()
    return () => {
      observer.disconnect()
      transfer?.dispose()
      transfer?.forceContextLoss()
      canvas.current = null
      latest.current.onReadyChange?.(false)
      if (latest.current.orbitControl) latest.current.orbitControl.current = null
      world.current?.dispose()
      world.current = null
      if (surface.parentElement === joystick.parentElement) surface.remove()
    }
  }, [roster])
  return (
    <div
      ref={stick}
      className="pine-joystick"
      aria-hidden="true"
      hidden={props.view !== 'walk' || props.paused}
    >
      <span />
    </div>
  )
}
