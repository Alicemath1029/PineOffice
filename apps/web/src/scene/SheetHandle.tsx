import { useRef } from 'react'

/** Capture only gestures that start on the grip. Content keeps native scrolling. */
export function SheetHandle({
  label,
  onExpand,
  onCollapse,
}: {
  label: string
  onExpand?: () => void
  onCollapse: () => void
}) {
  const start = useRef<{ id: number; x: number; y: number } | null>(null)
  const dragged = useRef(false)
  return (
    <button
      type="button"
      className="sheet-handle"
      aria-label={label}
      aria-description={onExpand ? '上滑展开，下滑返回' : '下滑返回'}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) {
          start.current = null
          dragged.current = true
          return
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        dragged.current = false
      }}
      onLostPointerCapture={() => {
        start.current = null
      }}
      onPointerUp={(e) => {
        const origin = start.current
        if (!origin || origin.id !== e.pointerId) return
        start.current = null
        const dx = Math.abs(e.clientX - origin.x)
        const dy = e.clientY - origin.y
        dragged.current = dx > 8 || Math.abs(dy) > 8
        if (Math.abs(dy) < 28 || Math.abs(dy) <= dx) return
        if (dy > 0) onCollapse()
        else onExpand?.()
      }}
      onClick={(e) => {
        // Browsers may also dispatch a click after a captured swipe.
        if (e.detail === 0 || !dragged.current) (onExpand ?? onCollapse)()
      }}
    />
  )
}
