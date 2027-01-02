import type { Room } from '../../../../packages/shared/room.js'

type Time = Room['time']
const fixed = ['day', 'sunset', 'night'] as const

// The UI can resolve its icon and next preview without loading the WebGL renderer.
export function studioLighting(saved: Time, configured: Time, hour: number) {
  const local = hour >= 20 || hour < 6 ? 'night' : hour < 8 || hour >= 17 ? 'sunset' : 'day'
  const time = configured === 'local' ? local : configured
  const nextFixed = fixed[(fixed.indexOf(time) + 1) % fixed.length]
  const next = saved === 'local' && nextFixed === local ? 'local' : nextFixed
  return { time, next } as const
}
