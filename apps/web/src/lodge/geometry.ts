// Only the front elevation carries hit targets. The eye is shifted left of the
// facade rather than tilted, so the floor edges always stay parallel to the UI.
export function elevation(w: number, h: number, count: number) {
  const mobile = w < 664
  const shallow = h < 520
  const plaque = mobile ? 0 : Math.min(232, Math.max(165, w * 0.218))
  const front = mobile ? 34 : shallow ? 9 : 13
  const base = shallow ? 49 : mobile ? 75 : 85
  const destination = Math.min(1120, (w - plaque) * 0.7)
  const width = mobile
    ? Math.min(w * 0.827, 466)
    : Math.min(destination, (h - 105) * (count < 3 ? 1.24 : 0.98))
  const top = (mobile ? 102 : shallow ? 64 : 96) + width * 0.112
  const available = h - top - base
  const pitch = Math.min(available / Math.max(count, 1), width * (count === 1 ? 0.64 : 0.5) + front)
  const extra = available - pitch * count
  const x = mobile ? w * 0.515 : (w - plaque) * 0.5 + 14
  const y = top + extra * 0.6
  const gutter = Math.min(w - plaque - x - width / 2 - 16, 124)
  return {
    w,
    h,
    x,
    y,
    pitch,
    front,
    plaque,
    count,
    half: width / 2,
    mobile,
    callout: mobile ? width : width + gutter + plaque,
  }
}

export type Elevation = ReturnType<typeof elevation>

// Shared projection for the woodwork and each live camera. The lens moves
// toward the chosen opening while the facade remains parallel to the screen.
export function approach(frame: Elevation, selection: number, travel: number) {
  const { w, h, x, y, half, pitch, front, mobile } = frame
  const rim = mobile ? 12 : Math.max(14, (19 * half) / 260)
  const inner = half - rim
  const target = (selection + 0.5) * pitch - front / 2
  const move = 1 - (1 - travel) ** 2
  const cx = x + (w / 2 - x) * move,
    cy = y + target + (h / 2 - y - target) * move
  const magnification = (Math.max(h / (pitch - front), w / (inner * 2)) * 1.04) ** travel
  return { rim, inner, move, cx, cy, magnification, target }
}

// Clip at the edges of the device before allocating GPU pixels. In portrait
// the uncut facade can become over six times wider than the screen on entry.
export function openings(frame: Elevation, selection = 0, travel = 0) {
  const { cx, cy, inner, magnification: k, target } = approach(frame, selection, travel)
  const { w, h, pitch, front, count } = frame
  const left = Math.max(0, cx - (inner + 1) * k),
    right = Math.min(w, cx + (inner + 1) * k)
  return Array.from({ length: count }, (_, i) => {
    const y = cy + (i * pitch - target) * k
    const top = Math.max(0, y),
      bottom = Math.min(h, y + (pitch - front + 1) * k)
    // Other levels slide off the edge with the building. Scissor those
    // viewports instead of fitting their cameras to the shrinking sliver.
    const cut = i !== selection && travel > 0
    return {
      left,
      top,
      width: right - left,
      height: Math.max(0, bottom - top),
      viewport: cut
        ? {
            left: cx - (inner + 1) * k,
            top: y,
            width: 2 * (inner + 1) * k,
            height: (pitch - front + 1) * k,
          }
        : undefined,
    }
  })
}
