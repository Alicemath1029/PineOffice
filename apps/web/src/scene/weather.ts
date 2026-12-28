import * as T from 'three'
import type { Room } from '../../../../packages/shared/room.js'
import type { Plan } from './layout.js'

export function period(room: Room, hour = new Date().getHours()) {
  if (room.time !== 'local') return room.time
  return hour >= 20 || hour < 6 ? 'night' : hour < 8 || hour >= 17 ? 'sunset' : 'day'
}

export interface Daylight {
  night: number
  dawn: number
  day: number
  sunset: number
}

// The same smooth weights drive the window and the room's lights. Use local
// wall time so a suspended tab can catch up immediately when it resumes.
export function daylightMix(room: Room, date = new Date()): Daylight {
  if (room.time !== 'local') {
    const fixed = { night: 0, dawn: 0, day: 0, sunset: 0 }
    fixed[room.time] = 1
    return fixed
  }
  const hour = date.getHours() + date.getMinutes() / 60
  const { smoothstep } = T.MathUtils
  const firstLight = smoothstep(hour, 5, 6.5)
  const morning = smoothstep(hour, 6.5, 8)
  const evening = smoothstep(hour, 17, 18.5)
  const dark = smoothstep(hour, 18.5, 20)
  return {
    night: 1 - firstLight + dark,
    dawn: firstLight - morning,
    day: morning - evening,
    sunset: evening - dark,
  }
}

// The original drawing is a daylight landscape with no sun baked into it.
// Work from the clean artwork every time to prevent cumulative tinting.
export function sky(
  g: CanvasRenderingContext2D,
  shoreline: HTMLCanvasElement,
  bleed: number,
  weather: Room['weather'],
  mix: Daylight,
  cottages: number[][],
  random: () => number,
) {
  const w = shoreline.width,
    h = shoreline.height - 2 * bleed
  const { night, dawn, sunset } = mix
  g.save()
  g.drawImage(shoreline, 0, 0)
  g.translate(0, bleed)
  const tint = (amount: number, ...colors: string[]) => {
    if (!amount) return
    const gradient = g.createLinearGradient(0, 0, 0, h)
    colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color))
    g.globalAlpha = amount
    g.fillStyle = gradient
    g.fillRect(0, -bleed, w, h + 2 * bleed)
  }
  tint(dawn, '#8271b393', '#f3aedcba', '#ffcab1b8', '#fdb39471', '#95529f58')
  tint(sunset, '#52306bb2', '#e16d61b2', '#ff953cb2', '#ef715f85', '#58346877')
  tint(night, '#071335fc', '#142b60e8', '#314f89d0', '#122e61c9', '#051631c6')

  // Hold a thin band of warm light through the blue hour.
  tint(4 * night * (1 - night), '#25206775', '#78519480', '#fc8b7567', '#633a7d8a', '#28375844')

  const halo = (x: number, y: number, r: number, color: string) => {
    const shine = g.createRadialGradient(x, y, 0, x, y, r)
    shine.addColorStop(0, color)
    shine.addColorStop(1, color.slice(0, 7) + '00')
    g.fillStyle = shine
    g.fillRect(x - r, y - r, 2 * r, 2 * r)
  }
  const { smoothstep } = T.MathUtils
  const cloud = weather === 'clear' ? 1 : weather === 'snow' ? 0.64 : 0.32
  const moon = smoothstep(night, 0.5, 0.92)
  const sun = 1 - smoothstep(night, 0.03, 0.5)
  g.fillStyle = '#fff9dc'
  for (let i = 0; i < 328; i++) {
    const x = random() * w,
      y = random() * 341 - 88
    const size = 0.85 + random() * 2.25
    g.globalAlpha = moon * cloud * (0.36 + random() * 0.64)
    g.fillRect(x, y, size, size)
    if (i % 12 === 0) {
      g.fillRect(x - size, y, 3 * size, 1.1)
      g.fillRect(x, y - size, 1.1, 3 * size)
    }
  }
  // Keep both discs clear of the window mullions. At dusk the sun sinks
  // behind the ridge before the moon appears in the centre pane.
  const sunX = 680 - 26 * dawn + 36 * sunset
  const sunY = 254 + 34 * (dawn + sunset) + 78 * night
  const moonX = 961,
    moonY = 250 + 53 * (1 - moon)
  g.globalAlpha = cloud * (sun || moon)
  const x = sun ? sunX : moonX,
    y = sun ? sunY : moonY
  halo(x, y, sun ? 338 : 174, sun ? '#ffe8849e' : '#9dceffaa')
  halo(x, y, sun ? 130 : 84, sun ? '#fff7d6' : '#ffffd4')
  g.fillStyle = sun ? '#fffde1' : '#fff6d6'
  g.beginPath()
  g.arc(x, y, sun ? 47 : 39, 0, Math.PI * 2)
  g.fill()

  for (let i = 0; i < 94; i++) {
    const dy = random() * (sun ? 105 : 69)
    g.fillStyle = i % 3 ? '#fffbd8' : '#ffd991'
    g.globalAlpha = (sun || moon) * cloud * (0.34 + 0.52 * random()) * (1 - dy / 148)
    g.fillRect(
      x + (random() - random()) * (65 + dy * 0.68),
      400 + dy,
      4 + 27 * random(),
      1 + 1.7 * random(),
    )
  }
  // Small pools of lamplight repeat in broken vertical trails on the lake.
  const lights = night + 0.32 * dawn + 0.65 * sunset
  for (const [cx, cy, s] of cottages) {
    g.globalAlpha = lights
    halo(cx, cy - 6, 36 * s, '#ffb441af')
    g.fillStyle = '#ffea98'
    for (const ox of [-9, 9, 13]) g.fillRect(cx + ox * s, cy - 9 * s, 3.8 * s, 5 * s)
    for (let i = 0; i < 10; i++) {
      g.globalAlpha = lights * (0.58 - 0.045 * i)
      g.fillRect(cx + random() * 20 - 12, 401 + i * 4, 3 + random() * 14, 1.4)
    }
  }
  if (weather !== 'clear') {
    g.globalAlpha = weather === 'snow' ? 0.38 - night * 0.25 : 0.33
    g.fillStyle = weather === 'snow' ? '#dcf0fb' : '#304965'
    g.fillRect(0, -bleed, w, h + 2 * bleed)
  }
  g.restore()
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
