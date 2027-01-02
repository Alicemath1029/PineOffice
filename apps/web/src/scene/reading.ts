import { useEffect, useRef } from 'react'
import type { OfficeSceneProps, ScreenProjection } from './types.js'

export type ScreenSource = {
  projection: NonNullable<OfficeSceneProps['screenProjection']>
  origin: ScreenProjection | null
  employeeId: string
}

function side(frame: ScreenProjection | null) {
  if (!frame?.head || window.innerWidth < 1120 || window.innerHeight < 515) return
  const x = frame.head.x / window.innerWidth
  const center = frame.points.reduce((n, p) => n + p.x, 0) / 4 / window.innerWidth
  if (x < 0.41 && center > 0.53) return 'right'
  if (x > 0.59 && center < 0.47) return 'left'
}

function motion(node: HTMLDialogElement, frame: ScreenProjection | null, exit = false) {
  const box = node.getBoundingClientRect()
  const phone = window.innerWidth <= 800
  const full = 'polygon(0% 0%, 100% 0%, 100% 100%, 0% 100%)'
  const frames: Keyframe[] =
    frame && !phone
      ? [
          {
            clipPath:
              'polygon(' +
              frame.points.map((p) => p.x - box.left + 'px ' + (p.y - box.top) + 'px').join(', ') +
              ')',
            opacity: 0.58,
          },
          { clipPath: full, opacity: 1 },
        ]
      : [
          { transform: phone ? 'translateY(35%)' : 'translateY(5px)', opacity: 0 },
          { transform: 'none', opacity: 1 },
        ]
  return node.animate(exit ? frames.reverse() : frames, {
    duration: exit ? 230 : frame || phone ? 350 : 155,
    easing: 'cubic-bezier(.2,.74,.2,1)',
  })
}

// Measure once at entry. A resize, changed seat or lost WebGL surface
// invalidates the old projection. Don't fly back to a stale screen.
export function useScreenMotion(
  source: ScreenSource | undefined,
  employee: string,
  still: boolean,
  close: () => void,
) {
  const surface = useRef<HTMLDivElement>(null)
  const entering = useRef<Animation>(null)
  const leaving = useRef<Animation>(null)
  const resized = useRef(false)
  useEffect(() => {
    const node = surface.current?.closest('dialog')
    if (!node || !source || !node.open) return
    const frame = source.origin
    const placement = side(frame)
    if (placement) node.dataset.side = placement
    const resize = () => {
      resized.current = true
      delete node.dataset.side
      if (leaving.current) leaving.current.finish()
      else entering.current?.cancel()
    }
    if (!still) entering.current = motion(node, frame)
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      entering.current?.cancel()
      leaving.current?.cancel()
    }
  }, [source, still])
  function dismiss() {
    const node = surface.current?.closest('dialog')
    if (still || !node || !source) return close()
    if (leaving.current) return
    const active = entering.current
    const same = source.employeeId === employee && !resized.current
    if (same && active?.playState === 'running') {
      active.reverse()
      leaving.current = active
    } else {
      active?.cancel()
      leaving.current = motion(node, same ? (source.projection.current?.(employee) ?? null) : null, true)
    }
    const anim = leaving.current
    anim.finished.then(
      () => {
        if (node.isConnected && node.open) close()
      },
      () => {},
    )
  }
  return { surface, dismiss, leaving }
}
