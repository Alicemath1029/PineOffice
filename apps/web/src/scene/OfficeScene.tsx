/// <reference types="vite/client" />
import { useLayoutEffect, useRef } from 'react'
import { engine } from './engine.js'
import type { OfficeSceneProps } from './types.js'
import './scene.css'

export type { ScenePerson, OfficeSceneProps, PickKind } from './types.js'

export default function OfficeScene(props: OfficeSceneProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const stick = useRef<HTMLDivElement>(null)
  const world = useRef<ReturnType<typeof engine> | null>(null)
  const roster = JSON.stringify(props.people.map((person) => [person.id, person.seatKey]))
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
            : '三维办公室。可通过工位按钮选择员工。'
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
