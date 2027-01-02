import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeftIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  ClipboardTextIcon,
  FileCodeIcon,
  FileTextIcon,
  MonitorIcon,
  PackageIcon,
  PlusIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import type { Lobby } from '../../../packages/shared/index.js'
import type { LodgePerson, LodgeRoom } from '../../../packages/shared/lodge.js'
import { defaultAppearance } from '../../../packages/shared/staff.js'
import { Portrait } from './portrait.js'
import { fileUrl } from './client.js'
import { areas, currentArea, areaPeople, slotName } from './space.js'
import { Modal } from './ui.js'
import { lodgeImage } from './lodge/assets.js'
import { elevation } from './lodge/geometry.js'
import { addressAt, floorsPerBuilding, roomNumber, type ProjectRoom as Room } from './buildings.js'
import type { OfficeSceneProps } from './scene/types.js'
import { liveLodge, type Flight } from './lodge/live.js'
import { useFloors } from './lodge/feed.js'
import './lodge.css'

const wingName = (index: number) => roomNumber(index * floorsPerBuilding).building + ' 栋'
interface LodgeProps {
  lobby: Lobby
  current: string
  rooms: Room[]
  enter: (id: string) => void
  close: () => void
  create?: () => void
  gallery: (id: string, itemId?: string) => void
  online?: boolean
  reduced: boolean
  paused: boolean
  locked: boolean
  orbit?: OfficeSceneProps['orbitControl']
  back: { current: (() => void) | null }
  tools?: ReactNode
}

function activity(room: Room, live?: LodgeRoom) {
  if (room.status === 'archived') return '已归档'
  if (room.status === 'paused') return '已暂停'
  if (room.pending) return room.pending + ' 项待审批'
  if (live) {
    const active = live.people.filter((p) => p.activity !== 'idle')
    if (active.length) {
      const first =
        active.find((p) => p.stopped || p.status === 'waiting' || p.status === 'error') ??
        active.find((p) => p.status === 'running') ??
        active[0]
      const count = active.filter((p) => p.label === first.label).length
      return count > 1 ? count + ' 人' + first.label : first.label
    }
  }
  if (room.showcase?.review) return room.showcase.review + ' 项待验收'
  if (room.open === 1 && live?.people.some((p) => p.label === '草稿待派')) return '草稿待派'
  return room.open ? room.open + ' 项未结' : '空闲'
}

function Status({ room, live }: { room: Room; live?: LodgeRoom }) {
  const signal =
    room.status !== 'active'
      ? 'idle'
      : room.pending || room.showcase?.review
        ? 'review'
        : room.open || live?.people.some((p) => p.activity !== 'idle')
          ? 'busy'
          : 'idle'
  return (
    <small className="lodge-status" data-signal={signal}>
      <span aria-hidden="true" />
      {room.showcase && (
        <em title={room.showcase.count + ' 份产物'}>
          <PackageIcon />
          {room.showcase.count} ·{' '}
        </em>
      )}
      {live?.space && areas(live.space).length > 1
        ? areas(live.space).length +
          ' 个区 · ' +
          live.space.slots.filter((s) => s.present).length +
          ' 人在场'
        : activity(room, live)}
    </small>
  )
}

function Miniature({ room, open, disabled }: { room: Room; open: () => void; disabled: boolean }) {
  const display = room.showcase?.display
  const [failed, fail] = useState<string>()
  if (!display) return null
  const thumbnail = display.thumbnailId && fileUrl(room.id, display.thumbnailId)
  const Icon = {
    checks: ClipboardTextIcon,
    code: FileCodeIcon,
    report: FileTextIcon,
    answer: FileTextIcon,
    preview: MonitorIcon,
  }[display.kind]
  return (
    <button
      type="button"
      className="lodge-monitor"
      disabled={disabled}
      aria-label={'查看' + room.name + '的产物'}
      title={display.title + ' · ' + display.version}
      onClick={open}
    >
      {thumbnail && thumbnail !== failed ? (
        <img alt="" src={thumbnail} onError={() => fail(thumbnail)} />
      ) : (
        <>
          <Icon />
          <span>{display.title}</span>
        </>
      )}
    </button>
  )
}

function Buildings({
  rooms,
  current,
  enter,
  close,
  online,
}: Pick<LodgeProps, 'rooms' | 'current' | 'enter' | 'close' | 'online'>) {
  const [query, search] = useState('')
  const term = query.toLowerCase().replaceAll(/[\s·]/g, '')
  const results = rooms
    .map((room, index) => ({ room, address: addressAt(index) }))
    .filter(({ room, address }) =>
      (room.name + ' ' + address).toLowerCase().replaceAll(/[\s·]/g, '').includes(term),
    )
  return (
    <Modal title="查找项目" close={close} className="lodge-find">
      <div className="pad stack">
        <input
          type="search"
          value={query}
          aria-label="搜索项目名称或楼层"
          placeholder="搜索项目名称或楼层"
          onChange={(e) => search(e.target.value)}
        />
        {results.length ? (
          results.map(({ room, address }) => (
            <button
              type="button"
              key={room.id}
              className="choice"
              disabled={!online && room.id !== current}
              aria-current={room.id === current ? 'location' : undefined}
              onClick={() => enter(room.id)}
            >
              <img src={lodgeImage(room.theme)} alt="" />
              <span>
                <strong>{room.name}</strong>
                <small>
                  {address} · {activity(room)}
                </small>
              </span>
              <CaretRightIcon />
            </button>
          ))
        ) : (
          <p>没有找到匹配的项目。</p>
        )}
      </div>
    </Modal>
  )
}

function Face({ person: p }: { person: LodgePerson }) {
  return (
    <span className="lodge-face">
      {p.appearance || Number(p.seatKey) > 6 ? (
        <Portrait appearance={p.appearance ?? defaultAppearance(p.seatKey)} seat={p.seatKey} />
      ) : (
        <img src={'/portraits/' + p.seatKey + '.png'} alt="" />
      )}
    </span>
  )
}

function Roster({ room, close, open }: { room: LodgeRoom; close: () => void; open: () => void }) {
  return (
    <Modal className="lodge-roster" title={room.name + ' · 实时工位'} close={close}>
      <div className="pad">
        {room.people.length === 0 && <p>暂无成员，等待首次组队</p>}
        {room.people.map((p) => (
          <div className="lodge-member" key={p.id}>
            <Face person={p} />
            <div>
              <strong>{p.name}</strong>
              <small>
                {room.space && slotName(room.space.slots.find((s) => s.employeeId === p.id)) + ' · '}
                {p.role}
              </small>
              {p.task && <p>{p.task}</p>}
            </div>
            <span className="lodge-signal" data-state={p.activity}>
              {p.label}
            </span>
          </div>
        ))}
        <button className="primary" onClick={open}>
          进入房间 <CaretRightIcon />
        </button>
      </div>
    </Modal>
  )
}

// Load the module alongside the ready indoor scene. Only an open building
// owns a feed, canvas, keyboard focus and event subscriptions.
export default function LodgeLayer(props: LodgeProps | { preload: true }) {
  return 'preload' in props ? null : <Lodge {...props} />
}

export function Lodge({
  lobby,
  current,
  rooms,
  enter,
  close,
  create,
  gallery,
  reduced,
  paused,
  locked,
  orbit,
  back,
  online = true,
  tools,
}: LodgeProps) {
  const [wing, choose] = useState(() =>
    Math.max(0, Math.floor(rooms.findIndex((room) => room.id === current) / floorsPerBuilding)),
  )
  const total = Math.ceil(rooms.length / floorsPerBuilding)
  const index = Math.max(0, Math.min(wing, total - 1))
  const wingStart = index * floorsPerBuilding
  const visible = rooms.slice(wingStart, wingStart + floorsPerBuilding).reverse()
  const key = visible.map((room) => room.id).join(',')
  const [roster, inspect] = useState('')
  const [fallback, flat] = useState(false)
  const [search, find] = useState(false)
  const [selected, highlight] = useState('')
  const [flight, visit] = useState<Flight | undefined>(() =>
    !reduced && online && !paused && orbit?.current ? { id: current, direction: 'out' } : undefined,
  )
  const [size, resize] = useState({ w: 0, h: 0 })
  const suspended = paused || search
  const { rooms: live, failed } = useFloors(key, online, suspended, locked)
  const inspected = live?.find((r) => r.id === roster)
  const section = useRef<HTMLElement>(null)
  const renderer = useRef<ReturnType<typeof liveLodge>>(null)
  const facade = useRef<HTMLCanvasElement>(null)
  const swipe = useRef<{ x: number; y: number } | undefined>(undefined)
  function complete(path: Flight) {
    if (path.direction === 'out') visit(undefined)
    else if (path.restore) close()
    else enter(path.id)
  }
  const callback = useRef(complete)
  const frame = useMemo(() => elevation(size.w, size.h, visible.length), [size, visible.length])
  const moving = !!flight
  useLayoutEffect(() => {
    callback.current = complete
    back.current = goBack
    return () => {
      back.current = null
    }
  })
  useLayoutEffect(() => {
    const node = facade.current!
    const observer = new ResizeObserver(() => {
      resize({ w: node.clientWidth, h: node.clientHeight })
    })
    observer.observe(node)
    section.current?.focus({ preventScroll: true })
    const view = liveLodge(
      orbit?.current?.lendSurface?.(),
      node,
      (path) => callback.current(path),
      (id) => (id === current ? orbit?.current?.getCamera() : undefined),
      () => flat(true),
    )
    renderer.current = view
    return () => {
      renderer.current = null
      view.dispose()
      observer.disconnect()
    }
  }, [])
  useLayoutEffect(() => {
    if (flight && (failed || fallback || reduced)) {
      complete(flight)
      return
    }
    if (roster && !live?.some((r) => r.id === roster)) inspect('')
    renderer.current?.refresh({
      frame,
      wing: index,
      rooms: live ?? [],
      reduced,
      paused: suspended || !!roster,
      flight,
    })
    // A delayed or unavailable feed cannot trap the user behind a blank
    // facade. Continue through ordinary project navigation if it stalls.
    if (flight && !live?.some((r) => r.id === flight.id)) {
      const timer = window.setTimeout(() => callback.current(flight), 900)
      return () => clearTimeout(timer)
    }
  }, [frame, index, live, reduced, suspended, flight, roster, failed, fallback])
  const switchTo = (to: number) => {
    if (moving || to < 0 || to >= total || index === to) return
    highlight('')
    choose(to)
  }
  const open = (id: string, restore = false) => {
    if (moving) return
    const destination = rooms.findIndex((r) => r.id === id)
    const resume = restore || (id === current && !!orbit?.current)
    if (reduced || fallback || !online || failed || destination < 0 || (restore && !orbit?.current)) {
      if (resume) close()
      else enter(id)
      return
    }
    section.current?.focus({ preventScroll: true })
    choose(Math.floor(destination / floorsPerBuilding))
    visit({ id, direction: 'in', restore: resume })
  }
  function goBack() {
    if (flight?.direction === 'in' && live?.some((room) => room.id === flight.id))
      visit({ id: flight.id, direction: 'out' })
    else if (moving) visit(undefined)
    else open(current, true)
  }
  const lit = selected || (visible.some((r) => r.id === current) ? current : visible.at(-1)?.id)
  const first = Math.max(0, Math.min(index - 1, total - 3))
  return (
    <section
      ref={section}
      tabIndex={-1}
      className="lodge"
      aria-label="办公楼总览"
      data-feed={failed ? 'offline' : live ? 'live' : 'loading'}
      data-engine={fallback ? 'list' : 'webgl'}
      data-moving={moving || undefined}
      data-direction={flight?.direction}
      data-reduced={reduced || undefined}
      onKeyDown={(event) => {
        if (search || inspected || event.defaultPrevented || event.repeat) return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          goBack()
        }
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          event.stopPropagation()
          switchTo(index + (event.key === 'ArrowLeft' ? -1 : 1))
        }
      }}
      onTouchStart={(e) => {
        swipe.current =
          e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : undefined
      }}
      onTouchEnd={(e) => {
        if (!swipe.current || search || inspected) return
        const dx = e.changedTouches[0].clientX - swipe.current.x
        const dy = e.changedTouches[0].clientY - swipe.current.y
        swipe.current = undefined
        if (Math.abs(dx) > 50 && Math.abs(dx) > 1.6 * Math.abs(dy)) switchTo(index - Math.sign(dx))
      }}
    >
      <div className="lodge-body">
        <canvas ref={facade} aria-hidden="true" />
        <header className="lodge-head">
          <button type="button" className="lodge-brand" aria-label="查找项目" onClick={() => find(true)}>
            <img src="/mark.svg" alt="" />
            <b>PineOffice</b>
            <i
              className="lodge-beacon"
              title={failed ? '实时工位暂不可用' : live ? '工位实时同步' : '正在同步工位'}
            />
            <span>{wingName(index)}</span>
            <CaretDownIcon />
          </button>
          <div className="lodge-actions">
            {rooms.find((room) => room.id === current)?.showcase && (
              <button type="button" onClick={() => gallery(current)} aria-label="产物中心">
                <PackageIcon />
                <span>产物中心</span>
              </button>
            )}
            {create && !lobby.account && !lobby.readOnly && (
              <button type="button" className="lodge-new" aria-label="新建项目" onClick={create}>
                <PlusIcon />
                <span>新建项目</span>
              </button>
            )}
            {tools}
          </div>
        </header>
        {!!size.w && (
          <div key={index} className="lodge-sections" onMouseLeave={() => highlight('')}>
            {visible.map((base, i) => {
              const running = live?.[i]
              const room = running ?? base
              const floor = visible.length - i + 'F'
              return (
                <div
                  className="lodge-floor"
                  data-room={room.id}
                  data-staff={!!running || undefined}
                  key={room.id}
                  data-lit={lit === room.id || undefined}
                  style={{
                    top: frame.y + i * frame.pitch,
                    left: frame.x - frame.half,
                    width: frame.callout,
                    height: frame.pitch,
                  }}
                  onPointerEnter={(e) => {
                    if (e.pointerType === 'mouse') highlight(room.id)
                  }}
                  onFocus={() => highlight(room.id)}
                >
                  <button
                    type="button"
                    className="lodge-enter"
                    disabled={!online && room.id !== current}
                    aria-current={room.id === current ? 'location' : undefined}
                    aria-label={'进入 ' + floor + ' ' + room.name + '，' + activity(room, running)}
                    onClick={() => open(room.id)}
                  >
                    <span
                      className="lodge-window"
                      style={{ width: frame.half * 2, height: frame.pitch - frame.front }}
                    />
                    <span className="lodge-wire" style={{ top: -frame.front / 2 }} />
                    <span
                      className="lodge-plaque"
                      style={frame.mobile ? undefined : { width: frame.plaque, top: -frame.front / 2 }}
                    >
                      <b>{floor}</b>
                      <span>
                        <strong title={room.name}>{room.name}</strong>
                        <Status room={room} live={running} />
                      </span>
                      {!running && <CaretRightIcon />}
                    </span>
                  </button>
                  {running && (
                    <button
                      className="lodge-crew"
                      type="button"
                      style={frame.mobile ? undefined : { top: (frame.pitch - frame.front) / 2 }}
                      aria-label={'查看' + room.name + '的实时工位'}
                      title={'查看' + room.name + '的实时工位'}
                      onClick={() => inspect(room.id)}
                    >
                      <UsersIcon weight="duotone" />
                      {running.space?.slots.filter((s) => s.present).length ?? running.people.length}
                    </button>
                  )}
                  <div
                    className="lodge-facade"
                    style={{ width: frame.half * 2, height: frame.pitch - frame.front }}
                  >
                    {!running ? (
                      <span className="lodge-loading">{failed ? '工位同步中断' : '正在同步工位…'}</span>
                    ) : fallback ? (
                      <div className="lodge-rows">
                        {running.people.map((p) => (
                          <div key={p.id} data-person={p.id} data-activity={p.activity}>
                            <Face person={p} />
                            <strong>{p.name}</strong>
                            <span>{p.label}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div
                        className="lodge-flags"
                        style={{
                          insetInline: frame.mobile ? 11 : Math.max(14, (19 * frame.half) / 260) - 1,
                        }}
                      >
                        {areaPeople(
                          running.people,
                          running.space,
                          currentArea(running.id, running.space),
                        ).map((p) => (
                          <span
                            className="lodge-tag"
                            key={p.id}
                            data-person={p.id}
                            data-activity={p.activity}
                            data-state={p.activity}
                            data-rest={p.label === '空闲' || undefined}
                          >
                            <strong>{p.name}</strong>
                            <span>{p.label}</span>
                          </span>
                        ))}
                      </div>
                    )}
                    <Miniature
                      room={room}
                      disabled={!online && room.id !== current}
                      open={() => gallery(room.id, room.showcase?.display?.id)}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
        <footer className="lodge-footer">
          <button type="button" className="lodge-back" onClick={goBack}>
            <ArrowLeftIcon />
            返回房间
          </button>
          {total > 1 && (
            <nav aria-label="切换办公楼">
              {total > 3 && (
                <button
                  type="button"
                  aria-label="上一栋"
                  disabled={index === 0}
                  onClick={() => switchTo(index - 1)}
                >
                  <CaretLeftIcon />
                </button>
              )}
              {Array.from({ length: Math.min(3, total) }, (_, i) => i + first).map((block) => (
                <button
                  type="button"
                  key={block}
                  aria-pressed={index === block}
                  onClick={() => switchTo(block)}
                >
                  {wingName(block)}
                  <small>{Math.min(floorsPerBuilding, rooms.length - block * floorsPerBuilding)} 间</small>
                </button>
              ))}
              {total > 3 && (
                <button
                  type="button"
                  aria-label="下一栋"
                  disabled={index === total - 1}
                  onClick={() => switchTo(index + 1)}
                >
                  <CaretRightIcon />
                </button>
              )}
            </nav>
          )}
        </footer>
      </div>
      {inspected && (
        <Roster
          room={inspected}
          close={() => inspect('')}
          open={() => {
            inspect('')
            open(inspected.id)
          }}
        />
      )}
      {search && (
        <Buildings
          rooms={rooms}
          current={current}
          online={online}
          enter={(id) => {
            find(false)
            open(id)
          }}
          close={() => find(false)}
        />
      )}
    </section>
  )
}
