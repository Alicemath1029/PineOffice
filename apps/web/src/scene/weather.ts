import * as T from 'three'
import type { Room } from '../../../../packages/shared/room.js'
import type { Plan } from './layout.js'

export function period(room: Room, hour = new Date().getHours()) {
  if (room.time !== 'local') return room.time
  return hour >= 20 || hour < 6 ? 'night' : hour < 8 || hour >= 17 ? 'sunset' : 'day'
}

export function sky(
  g: CanvasRenderingContext2D,
  w: number,
  h: number,
  room: Room,
  random: () => number,
  bleed: number,
) {
  const time = period(room)
  if (time === 'night') {
    const tint = g.createLinearGradient(0, 0, 0, h)
    tint.addColorStop(0, '#0f1f49f9')
    tint.addColorStop(0.62, '#243d74c7')
    tint.addColorStop(1, '#0a254db6')
    g.fillStyle = tint
    g.fillRect(0, -bleed, w, h + 2 * bleed)
    g.fillStyle = '#fffadd'
    for (let i = 0; i < 134; i++) {
      g.globalAlpha = 0.36 + 0.62 * random()
      const r = 1 + random() * 2.3
      g.fillRect(random() * w, random() * 245, r, r)
    }
    g.globalAlpha = 1
    const halo = g.createRadialGradient(1016, 158, 40, 1016, 158, 182)
    halo.addColorStop(0, '#fffdd790')
    halo.addColorStop(1, '#acd7ff00')
    g.fillStyle = halo
    g.fillRect(820, 0, 390, 350)
    g.fillStyle = '#ffefc6'
    g.beginPath()
    g.arc(1016, 158, 45, 0, 2 * Math.PI)
    g.fill()
    g.fillStyle = '#ffe5a76b'
    for (let i = 0; i < 35; i++)
      g.fillRect(985 + 62 * random() - 30 * random(), 405 + 52 * random(), 4 + 36 * random(), 1.7)
  }
  if (time === 'sunset') {
    const tint = g.createLinearGradient(0, 0, 0, h)
    tint.addColorStop(0, '#9b687b82')
    tint.addColorStop(0.55, '#ff975e88')
    tint.addColorStop(1, '#79384b52')
    g.fillStyle = tint
    g.fillRect(0, -bleed, w, h + 2 * bleed)
  }
  if (room.weather !== 'clear') {
    g.fillStyle = room.weather === 'snow' ? (time === 'night' ? '#dcf0fb20' : '#dcf0fb63') : '#30496554'
    g.fillRect(0, -bleed, w, h + 2 * bleed)
  }
}

// A single dynamic buffer behind the window glass, with no per-frame geometry allocation.
export function weather(scene: T.Object3D, plan: Plan, room: Room) {
  if (room.weather === 'clear') return () => false
  const snow = room.weather === 'snow',
    count = snow ? 235 : 180
  const data = new Float32Array(count * (snow ? 3 : 6)),
    positions = new T.BufferAttribute(data, 3).setUsage(T.DynamicDrawUsage)
  const geometry = new T.BufferGeometry().setAttribute('position', positions)
  const drops = snow
    ? new T.Points(
        geometry,
        new T.PointsMaterial({
          color: 0xfff9ee,
          size: 0.052,
          transparent: true,
          opacity: 0.88,
          depthWrite: false,
        }),
      )
    : new T.LineSegments(
        geometry,
        new T.LineBasicMaterial({ color: 0xcce9f5, transparent: true, opacity: 0.67, depthWrite: false }),
      )
  drops.frustumCulled = false
  scene.add(drops)
  return (time: number, still: boolean) => {
    if (!scene.visible) return false
    for (let i = 0; i < count; i++) {
      const offset = i * (snow ? 3 : 6)
      const phase = (i * 0.61803398875 + time * (snow ? 0.132 : 0.91) * (1 + 0.075 * (i % 5))) % 1
      const x =
        plan.halfWidth * 1.91 * (((i * 0.41421356) % 1) - 0.5) +
        (snow ? 0.154 * Math.sin(time * 1.4 + i) : 0.18 * phase)
      const y = 3.79 - 2.96 * phase
      data[offset] = x
      data[offset + 1] = y
      data[offset + 2] = plan.back - 0.084
      if (!snow) {
        data[offset + 3] = x + 0.018
        data[offset + 4] = y - 0.145
        data[offset + 5] = plan.back - 0.084
      }
    }
    positions.needsUpdate = true
    return !still
  }
}
