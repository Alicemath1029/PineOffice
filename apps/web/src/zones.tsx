import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { SquaresFourIcon, UsersIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import type { ProjectSpace } from '../../../packages/shared/space.js'
import { client, useAction } from './client.js'
import { areas, areaName, areaPeople } from './space.js'
import type { ScenePerson } from './scene/types.js'
import './zones.css'

function countWorking(people: ScenePerson[]) {
  return people.filter((p) => !p.stopped && p.status === 'running').length
}

export function SpaceInfo({
  s,
  people,
  editable,
}: {
  s: Snapshot
  people: ScenePerson[]
  editable: boolean
}) {
  const { busy, error, act } = useAction()
  return (
    <div className="space-summary">
      <span>
        {people.length} 人在场 · {countWorking(people)} 人执行中
      </span>
      {editable && s.space?.slots.some((p) => !p.present && p.heldUntil !== null) && (
        <button
          className="link"
          disabled={busy}
          onClick={() =>
            act(() => client.command('/space/clear', { expectedVersion: s.workspace.version }))
          }
        >
          收起空桌
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}

export function AreaBar({
  space,
  people,
  area,
  select,
  reduced,
  team,
  overview,
}: {
  space: ProjectSpace
  people: ScenePerson[]
  area: number
  select: (area: number) => void
  reduced: boolean
  team: () => void
  overview: () => void
}) {
  const zones = areas(space)
  const bar = useRef<HTMLElement>(null)
  const multiple = zones.length > 1
  useLayoutEffect(() => {
    const nav = bar.current
    const stage = nav?.parentElement
    const dock = stage?.querySelector<HTMLElement>('.stage-bottom')
    if (!nav || !stage || !dock || !multiple) return
    // The ticket expands to two lines, and compact landscape moves the
    // toolbar. Use the visible dock edge instead of guessing its height.
    const layout = () => {
      nav.style.setProperty('--above-dock', stage.clientHeight - dock.offsetTop + 7 + 'px')
    }
    const observer = new ResizeObserver(layout)
    observer.observe(dock)
    observer.observe(stage)
    layout()
    return () => observer.disconnect()
  }, [multiple])
  const start = useRef<number | null>(null)
  const moving = useRef(false)
  function move(next?: number) {
    if (moving.current || next === undefined || next === area) return
    if (reduced || !document.startViewTransition) return select(next)
    moving.current = true
    const root = document.documentElement
    root.dataset.officeSlide = next > area ? 'forward' : 'back'
    // Browsers may suspend animation frames until this callback returns.
    // The newly mounted area paints synchronously during layout.
    const flight = document.startViewTransition(() => flushSync(() => select(next)))
    void flight.finished.finally(() => {
      moving.current = false
      delete root.dataset.officeSlide
    })
  }
  if (!people.length && zones.length === 1) return null
  return (
    <nav
      ref={bar}
      className="area-bar"
      aria-label="楼层工作区"
      data-multiple={zones.length > 1 || undefined}
      onTouchStart={(e) => {
        start.current = e.touches.length === 1 ? e.touches[0].clientX : null
      }}
      onTouchCancel={() => {
        start.current = null
      }}
      onTouchEnd={(e) => {
        if (start.current === null) return
        const delta = e.changedTouches[0].clientX - start.current
        start.current = null
        if (Math.abs(delta) > 40) move(zones[zones.indexOf(area) - Math.sign(delta)])
      }}
    >
      <button
        className="area-count"
        onClick={team}
        aria-label={people.length + ' 人在场，' + countWorking(people) + ' 人执行中，查看团队'}
      >
        <UsersIcon /> {people.length} 在场 <span>· {countWorking(people)} 执行中</span>
      </button>
      {zones.length > 1 && (
        <>
          {zones.map((n) => {
            const group = areaPeople(people, space, n)
            return (
              <button key={n} data-zone={n} aria-pressed={area === n} onClick={() => move(n)}>
                {areaName(n)} <small>{group.length}</small>
                {n !== area && group.some((p) => ['error', 'waiting', 'review'].includes(p.status)) && (
                  <i title="有待处理事项" />
                )}
              </button>
            )
          })}
          <button onClick={overview}>
            <SquaresFourIcon />
            全层
          </button>
        </>
      )}
    </nav>
  )
}
