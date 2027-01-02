import { useLayoutEffect, useRef, useState } from 'react'
import { PCFShadowMap, WebGLRenderer } from 'three'
import { CaretRightIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import { defaultRoom } from '../../../packages/shared/room.js'
import { areaDecor, areaPeople, areas, areaName, stationsFor } from './space.js'
import { createFloor, type FloorData } from './lodge/floor.js'
import type { ScenePerson } from './scene/types.js'
import { Modal } from './ui.js'

// One renderer for two adjacent openings. The directory below remains
// available even if a device cannot allocate another WebGL context.
function Openings({
  data,
  reduced,
  select,
}: {
  data: FloorData[]
  reduced: boolean
  select: (area: number) => void
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [failed, fail] = useState(false)
  const host = useRef<((rooms: FloorData[]) => void) | null>(null)
  const shape = JSON.stringify(data.map((r) => [r.id, r.area, r.room, r.people.length]))
  useLayoutEffect(() => {
    const canvas = ref.current!
    if (!canvas) return
    const parent = canvas.parentElement!
    let gl: WebGLRenderer
    try {
      gl = new WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'low-power' })
    } catch {
      fail(true)
      return
    }
    const floors: ReturnType<typeof createFloor>[] = []
    let raf = 0,
      sleep = 0,
      disposed = false
    let portrait = innerWidth / innerHeight < 0.735
    function wake() {
      clearTimeout(sleep)
      if (!disposed && !raf && !document.hidden) raf = requestAnimationFrame(draw)
    }
    let current = data
    function draw(now: number) {
      raf = 0
      const w = canvas.clientWidth,
        h = canvas.clientHeight
      if (!w || !h || disposed || document.hidden) return
      try {
        const tall = innerWidth / innerHeight < 0.735
        if (portrait !== tall) {
          floors.splice(0).forEach((f) => f.dispose())
          portrait = tall
        }
        if (!floors.length)
          for (const room of current) {
            const floor = createFloor(room, innerWidth, innerHeight, wake)
            floors.push(floor)
            floor.update(room)
          }
        const dpr = Math.min(devicePixelRatio || 1, 1.5, Math.sqrt(900000 / (w * h)))
        if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr))
          gl.setSize(w * dpr, h * dpr, false)
        gl.setScissorTest(false)
        gl.clear()
        gl.setScissorTest(true)
        const boxes = parent.querySelectorAll('button')
        let active = false
        floors.forEach((floor, i) => {
          const box = boxes[i]
          const x = box.offsetLeft * dpr,
            y = (h - box.offsetTop - box.offsetHeight) * dpr
          const width = box.offsetWidth * dpr,
            height = box.offsetHeight * dpr
          gl.setViewport(x, y, width, height)
          gl.setScissor(x, y, width, height)
          if (floor.draw(gl, now, width, height, 0, false, reduced)) active = true
        })
        if (!reduced) sleep = window.setTimeout(wake, active ? 100 : 400)
      } catch {
        fail(true)
      }
    }
    gl.shadowMap.enabled = true
    gl.shadowMap.type = PCFShadowMap
    gl.shadowMap.autoUpdate = false
    host.current = (rooms) => {
      current = rooms
      floors.forEach((floor, i) => floor.update(rooms[i]))
      wake()
    }
    const observer = new ResizeObserver(wake)
    observer.observe(canvas)
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('resize', wake)
    wake()
    return () => {
      disposed = true
      observer.disconnect()
      window.removeEventListener('resize', wake)
      document.removeEventListener('visibilitychange', wake)
      host.current = null
      clearTimeout(sleep)
      cancelAnimationFrame(raf)
      floors.forEach((f) => f.dispose())
      gl.dispose()
    }
  }, [shape, reduced, failed])
  useLayoutEffect(() => host.current?.(data), [data])
  if (failed) return null
  return (
    <div className="floor-compare">
      <canvas aria-hidden ref={ref} />
      {data.map((room) => (
        <button key={room.area} onClick={() => select(room.area!)}>
          <strong>{areaName(room.area!)}</strong>
          <span>{room.people.filter((p) => !p.vacancy).length} 人在场</span>
        </button>
      ))}
    </div>
  )
}

function FloorDirectory({
  groups,
  area,
  select,
}: {
  groups: { zone: number; members: ScenePerson[] }[]
  area: number
  select: (area: number) => void
}) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = groups.filter(
    ({ zone, members }) =>
      areaName(zone).toLowerCase().includes(term) ||
      members.some((person) => person.name.toLowerCase().includes(term)),
  )
  return (
    <div className="floor-directory">
      <input
        type="search"
        aria-label="查找分区或在场成员"
        placeholder="查找分区或在场成员"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {!matches.length && <span role="status">没有找到匹配的分区或在场成员</span>}
      {matches.map(({ zone, members }) => (
        <button key={zone} aria-current={zone === area} onClick={() => select(zone)}>
          <strong>{areaName(zone)}</strong>
          <span>
            {members.map((p) => p.name + (p.label ? ' · ' + p.label : '')).join('、') || '暂无成员在场'}
          </span>
          <CaretRightIcon />
        </button>
      ))}
    </div>
  )
}

export default function FloorOverview({
  s,
  people,
  area,
  select,
  close,
  reduced,
}: {
  s: Snapshot
  people: ScenePerson[]
  area: number
  select: (area: number) => void
  close: () => void
  reduced: boolean
}) {
  const zones = areas(s.space)
  const start = Math.max(0, Math.min(zones.indexOf(area), zones.length - 2))
  const data = zones.slice(start, start + 2).map((n) => ({
    id: s.workspace.id,
    area: n,
    people: stationsFor(people, s.space, n),
    room: areaDecor(s.room ?? defaultRoom(), s.space, n),
    meeting: (s.meeting ?? []).filter((id) =>
      s.space?.slots.some((p) => p.present && p.area === n && p.employeeId === id),
    ),
  }))
  return (
    <Modal title={s.workspace.name + ' · 全层'} close={close} wide>
      <Openings data={data} reduced={reduced} select={select} />
      <FloorDirectory
        groups={zones.map((zone) => ({ zone, members: areaPeople(people, s.space, zone) }))}
        area={area}
        select={select}
      />
    </Modal>
  )
}
