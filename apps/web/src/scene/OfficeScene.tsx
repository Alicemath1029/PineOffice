/// <reference types="vite/client" />
import { useLayoutEffect, useRef, useState } from 'react'
import { engine } from './engine.js'
import type { OfficeSceneProps } from './types.js'
import './scene.css'
import { period } from './weather.js'

export type { ScenePerson, OfficeSceneProps, PickKind } from './types.js'

export default function OfficeScene(props: OfficeSceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stick = useRef<HTMLDivElement>(null)
  const world = useRef<ReturnType<typeof engine> | null>(null)
  const [hour, setHour] = useState(() => new Date().getHours())
  useLayoutEffect(() => {
    if (props.room?.time !== 'local') return
    const sync = () => setHour(new Date().getHours())
    sync()
    const timer = window.setInterval(sync, 60000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [props.room?.time])
  const roster = JSON.stringify([
    props.people.map((p) => [p.id, p.seatKey, p.appearance]),
    props.room,
    props.room && period(props.room, hour),
  ])
  const latest = useRef(props)
  useLayoutEffect(() => {
    latest.current = props
    world.current?.refresh(props)
  }, [props])
  useLayoutEffect(() => {
    const surface = canvas.current!,
      joystick = stick.current!
    let portrait: boolean | undefined
    function arrange() {
      if (!surface.clientWidth || !surface.clientHeight) return
      const tall = surface.clientWidth / surface.clientHeight < 0.735
      if (portrait === tall) return
      portrait = tall
      world.current?.dispose()
      world.current = null
      try {
        world.current = engine(surface, joystick, latest.current, tall)
        const { orbitControl, onOrbitChange } = latest.current
        if (orbitControl) orbitControl.current = world.current
        onOrbitChange?.(world.current.hasOrbit())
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
      if (latest.current.orbitControl) latest.current.orbitControl.current = null
      world.current?.dispose()
      world.current = null
    }
  }, [roster])
  return (
    <>
      <canvas
        ref={canvas}
        className="pine-world"
        aria-label={
          props.view === 'walk'
            ? '巡视办公室。用 WASD 移动，拖动环视，靠近后按 E 查看，Esc 返回。'
            : '三维办公室。拖动旋转与俯仰，滚轮或双指缩放。点击电脑查看员工的处理过程。'
        }
        tabIndex={props.view === 'walk' && !props.paused ? 0 : -1}
      />
      <div
        ref={stick}
        className="pine-joystick"
        aria-hidden="true"
        hidden={props.view !== 'walk' || props.paused}
      >
        <span />
      </div>
    </>
  )
}
