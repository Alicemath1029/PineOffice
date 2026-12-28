import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultRoom } from '../../packages/shared/room.js'
import { daylightMix } from '../../apps/web/src/scene/weather.js'

const local = { ...defaultRoom(), time: 'local' as const }
const clock = (hour: number, minute = 0) => new Date(2026, 0, 12, hour, minute)

test('本机时钟按分钟平滑过渡，跨午夜、休眠唤醒均以当前时刻为准', () => {
  assert.equal(daylightMix(local, clock(6, 30)).dawn, 1)
  assert.equal(daylightMix(local, clock(12)).day, 1)
  assert.equal(daylightMix(local, clock(18, 30)).sunset, 1)
  assert.equal(daylightMix(local, clock(22)).night, 1)
  assert.deepEqual(daylightMix(local, clock(5, 45)), { day: 0, night: 0.5, dawn: 0.5, sunset: 0 })
  assert.deepEqual(daylightMix(local, clock(19, 15)), { day: 0, night: 0.5, dawn: 0, sunset: 0.5 })
  let previous = Object.values(daylightMix(local, clock(0)))
  for (let minute = 1; minute <= 1440; minute++) {
    const weights = Object.values(daylightMix(local, clock(0, minute)))
    assert.ok(
      weights.every((weight, i) => weight >= 0 && weight <= 1 && Math.abs(weight - previous[i]) < 0.017),
    )
    assert.ok(Math.abs(weights.reduce((sum, value) => sum + value, 0) - 1) < 1e-9)
    previous = weights
  }
})

test('手动选择的天色不受时钟影响', () => {
  for (const time of ['day', 'sunset', 'night'] as const) {
    const fixed = { ...local, time }
    const morning = daylightMix(fixed, clock(6, 30))
    assert.equal(morning[time], 1)
    assert.deepEqual(morning, daylightMix(fixed, clock(18, 45)))
  }
})
