import { useEffect, useState } from 'react'
import type { LodgeFeed, LodgeRoom } from '../../../../packages/shared/lodge.js'
import { client } from '../client.js'

type Reading = { key: string; locked: boolean; rooms: LodgeRoom[]; failed?: boolean }

// Steps have a separate clock from the browser. Re-opening a wing or
// reconnecting establishes a baseline, never a replay of the last action.
export function observeFloors() {
  let watermark = 0
  return (feed: LodgeFeed): LodgeRoom[] => {
    const previous = watermark
    watermark = Math.max(watermark, feed.now)
    return feed.rooms.map((room) => ({
      ...room,
      people: room.people.map((person) => {
        const { actionAt, action, ...seat } = person
        if (
          !person.runId ||
          !actionAt ||
          !previous ||
          actionAt <= previous ||
          actionAt > feed.now ||
          feed.now - actionAt > 4000 ||
          person.stopped
        )
          return seat
        return (action && person.status === 'running') || person.activity === 'done' ? person : seat
      }),
    }))
  }
}

export function useFloors(key: string, online: boolean, paused: boolean, locked: boolean) {
  const [reading, show] = useState<Reading>()
  useEffect(() => {
    if (!online || !key) {
      show(undefined)
      return
    }
    if (paused) return
    let timer: number | undefined
    let request: AbortController | undefined
    let observe = observeFloors()
    let last = ''
    function pause() {
      clearTimeout(timer)
      request?.abort()
      request = undefined
      observe = observeFloors()
      last = ''
    }
    async function poll() {
      if (document.hidden || request) return
      const active = new AbortController()
      request = active
      let interval = 2400
      try {
        const data = await client.get<LodgeFeed>(
          '/lodge?ids=' + encodeURIComponent(key),
          AbortSignal.any([active.signal, AbortSignal.timeout(6000)]),
        )
        if (active.signal.aborted) return
        if (data.rooms.map((r) => r.id).join(',') !== key) throw new Error('楼层已变化')
        const rooms = observe(data)
        if (
          rooms.some((r) =>
            r.people.some((p) => p.status === 'running' || p.status === 'queued' || p.status === 'waiting'),
          )
        )
          interval = 1200
        const stamp = JSON.stringify(rooms)
        if (stamp !== last) {
          last = stamp
          show({ key, locked, rooms })
        }
      } catch {
        if (active.signal.aborted) return
        observe = observeFloors()
        if (last !== 'failed') show({ key, locked, rooms: [], failed: true })
        last = 'failed'
      }
      request = undefined
      timer = window.setTimeout(poll, interval)
    }
    function visibility() {
      pause()
      show(undefined)
      if (!document.hidden) void poll()
    }
    document.addEventListener('visibilitychange', visibility)
    void poll()
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      pause()
    }
  }, [key, online, paused, locked])
  const current = reading?.key === key && reading.locked === locked ? reading : undefined
  return { rooms: online ? current?.rooms : undefined, failed: !online || !!current?.failed }
}
