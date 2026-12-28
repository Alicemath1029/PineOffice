import { z } from 'zod'
import { layout } from './floorplan.js'
import { routes } from './walking.js'

export const furnitureLabels = {
  plant: '琴叶榕',
  lamp: '阅读灯',
  shelf: '胡桃木书柜',
  coffee: '咖啡机',
  empty: '留空',
} as const
export const cornerLabels = {
  leftWindow: '左窗边',
  rightWindow: '右窗边',
  leftSofa: '沙发左侧',
  rightSofa: '沙发右侧',
} as const
export const timeLabels = { day: '日间', sunset: '黄昏', night: '夜间', local: '跟随本地时间' } as const
export const weatherLabels = { clear: '晴天', rain: '细雨', snow: '飘雪' } as const
export const rugLabels = { sage: '鼠尾草绿', clay: '赤陶棕', sky: '海雾蓝' } as const
export const roomSchema = z.strictObject({
  version: z.int().nonnegative(),
  time: z.enum(['local', 'day', 'sunset', 'night']),
  weather: z.enum(['clear', 'rain', 'snow']),
  rug: z.enum(['sage', 'clay', 'sky']),
  items: z
    .array(
      z.strictObject({
        kind: z.enum(['plant', 'lamp', 'shelf', 'coffee']),
        x: z.int().min(0).max(18),
        z: z.int().min(0).max(20),
      }),
    )
    .max(8),
  furniture: z.record(
    z.enum(['leftWindow', 'rightWindow', 'leftSofa', 'rightSofa']),
    z.enum(['plant', 'lamp', 'shelf', 'coffee', 'empty']),
  ),
})
export type Room = z.infer<typeof roomSchema>
export type Corner = keyof Room['furniture']
export type Furniture = Room['furniture'][Corner]
export const defaultRoom = (): Room => ({
  version: 0,
  time: 'local',
  weather: 'clear',
  rug: 'sage',
  items: [],
  furniture: { leftWindow: 'plant', rightWindow: 'plant', leftSofa: 'plant', rightSofa: 'plant' },
})

export function canArrange(decor: Room, seats: number) {
  for (const portrait of [false, true]) {
    const plan = layout(seats, portrait, decor)
    if (
      plan.furniture.length !== decor.items.length ||
      (!portrait && plan.furniture.some((p) => p.snapped))
    )
      return false
    const route = routes(plan)
    if (!plan.seats.every((_, i) => route(i).length > 0)) return false
  }
  return true
}
