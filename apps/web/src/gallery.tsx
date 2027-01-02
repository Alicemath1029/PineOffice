import {
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ArrowsInSimpleIcon,
  ArticleIcon,
  BrowserIcon,
  BuildingOfficeIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CheckIcon,
  ClipboardTextIcon,
  ColumnsIcon,
  DownloadSimpleIcon,
  EyeIcon,
  FileCodeIcon,
  FileTextIcon,
  MonitorArrowUpIcon,
  MonitorIcon,
  PackageIcon,
  PushPinIcon,
  PushPinSlashIcon,
  TicketIcon,
} from '@phosphor-icons/react'
import { statusLabel, type Lobby, type Snapshot } from '../../../packages/shared/index.js'
import type { ShowcaseItem, ShowcasePage } from '../../../packages/shared/showcase.js'
import { client, useAction, useDetail, useStudio } from './client.js'
import { Modal, Warning } from './ui.js'
import { useCompact } from './task-list.js'
import { addressAt, roomAddress } from './buildings.js'
import { lodgeImage } from './lodge/assets.js'
import { ShowcaseCard } from './showcase.js'
import { GalleryContent, downloadFor, galleryDate } from './gallery-content.js'
import './gallery.css'

type Props = {
  s: Snapshot
  lobby: Lobby
  rooms: Lobby['workspaces']
  close: () => void
  visit: () => void
  select: (id: string) => void
  open: (taskId: string, revisionId?: string, itemId?: string) => void
  initial?: string
  projects: boolean
  back?: RefObject<{ nested: boolean; back: () => void } | null>
  tools?: ReactNode
}
const kinds = {
  preview: { label: '页面预览', Icon: BrowserIcon },
  code: { label: '代码变更', Icon: FileCodeIcon },
  checks: { label: '检查结果', Icon: ClipboardTextIcon },
  report: { label: '交付报告', Icon: FileTextIcon },
  answer: { label: '文字成果', Icon: ArticleIcon },
}

function Badge({ item }: { item: ShowcaseItem }) {
  return (
    <span className="gallery-tag" data-status={item.current ? item.status : 'history'}>
      {item.baseline ? '基线' : item.current ? statusLabel[item.status] : '历史版本'}
    </span>
  )
}

function ReviewCount({ count }: { count: number }) {
  return count > 0 ? <span className="gallery-tag">{count} 项待验收</span> : null
}

function ProjectList({ rooms, s, select }: Pick<Props, 'rooms' | 's' | 'select'>) {
  const { network } = useStudio()
  return (
    <div className="gallery-projects">
      <div className="gallery-line">
        <strong>选择项目</strong>
        <small>{rooms.length} 个项目</small>
      </div>
      {rooms.map((office, index) => (
        <button
          className="gallery-entry"
          key={office.id}
          aria-current={office.id === s.workspace.id || undefined}
          disabled={!office.showcase || (s.workspace.id !== office.id && network !== 'online')}
          onClick={() => select(office.id)}
        >
          <img alt="" src={lodgeImage(office.theme, true)} loading="lazy" />
          <span className="gallery-description">
            <b title={office.name}>{office.name}</b>
            <small>
              {addressAt(index)} ·{' '}
              {office.status === 'archived'
                ? '已归档'
                : office.showcase
                  ? office.showcase.count + ' 份产物'
                  : '暂无产物'}
            </small>
          </span>
          <ReviewCount count={office.showcase?.review ?? 0} />
          {office.id === s.workspace.id ? <CheckIcon /> : <CaretRightIcon />}
        </button>
      ))}
    </div>
  )
}

function Catalog({
  page,
  compact,
  active,
  pick,
  turn,
}: {
  page: ShowcasePage
  compact: boolean
  active?: ShowcaseItem
  pick: (id: string) => void
  turn: (offset: number) => void
}) {
  const { summary, groups, offset, nextOffset, pageSize } = page
  return (
    <>
      <div className="gallery-line">
        <strong>全部产物 · {summary.count}</strong>
        <ReviewCount count={summary.review} />
      </div>
      <div className="gallery-list" key={offset}>
        {groups.map((group) => {
          const item = group[0]
          const { label, Icon } = kinds[item.kind]
          const displayed = group.find((v) => v.id === summary.display?.id)
          return (
            <button
              className="gallery-entry"
              key={item.id}
              title={item.title + ' · ' + label + ' · ' + item.version}
              aria-pressed={compact ? undefined : group.some((v) => v.id === active?.id)}
              onClick={() => pick(item.id)}
            >
              <span className="gallery-kind" data-kind={item.kind}>
                <Icon weight="duotone" />
              </span>
              <span className="gallery-description">
                <b>
                  {label} {compact && <span>· {item.version}</span>}
                </b>
                <small>
                  {displayed && <MonitorIcon aria-label={'已上屏 · ' + displayed.version} />}
                  <span>{item.title}</span>
                </small>
              </span>
              {compact ? (
                <>
                  <Badge item={item} />
                  <CaretRightIcon />
                </>
              ) : (
                item.current && item.status === 'in_review' && <i aria-label="待验收" />
              )}
            </button>
          )
        })}
      </div>
      {(offset > 0 || nextOffset !== null) && (
        <div className="gallery-pages">
          <button
            disabled={!offset}
            onClick={() => turn(Math.max(0, offset - pageSize))}
            aria-label="上一页产物"
          >
            <CaretLeftIcon />
          </button>
          {Math.floor(offset / pageSize) + 1} / {Math.ceil(summary.count / pageSize)}
          <button
            disabled={nextOffset === null}
            onClick={() => {
              if (nextOffset !== null) turn(nextOffset)
            }}
            aria-label="下一页产物"
          >
            <CaretRightIcon />
          </button>
        </div>
      )}
    </>
  )
}

function Version({
  group,
  item,
  pick,
  label,
}: {
  group: ShowcaseItem[]
  item: ShowcaseItem
  pick: (id: string) => void
  label: string
}) {
  if (group.length < 2) return <span>{item.version}</span>
  const unique = new Set(group.map((v) => v.version)).size === group.length
  return (
    <select
      value={item.id}
      aria-label={label}
      title={galleryDate(item.createdAt)}
      onChange={(e) => pick(e.target.value)}
    >
      {group.map((v) => (
        <option key={v.id} value={v.id}>
          {v.version}
          {!unique && ' · ' + galleryDate(v.createdAt) + ' · ' + v.runId.slice(0, 6)}
        </option>
      ))}
    </select>
  )
}

type Shot = { url: string; label: string }

function Zoom({ shot, shrink }: { shot: Shot; shrink: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const trigger = document.activeElement
    button.current?.focus({ preventScroll: true })
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected)
        requestAnimationFrame(() => trigger.focus({ preventScroll: true }))
    }
  }, [])
  return (
    <div className="gallery-zoom">
      <button ref={button} onClick={shrink}>
        <ArrowsInSimpleIcon />
        缩小截图
      </button>
      <div>
        <img src={shot.url} alt={shot.label} />
      </div>
    </div>
  )
}

function Detail({
  s,
  open,
  group,
  item,
  pick,
  controls,
  enlarge,
}: Pick<Props, 's' | 'open'> & {
  group: ShowcaseItem[]
  item: ShowcaseItem
  pick: (id: string) => void
  controls: ReactNode
  enlarge: (shot?: Shot) => void
}) {
  const ready = useDetail(item.taskId)
  const { network, missing } = useStudio()
  const [compare, comparing] = useState(false)
  const [against, setAgainst] = useState<string>()
  const others = group.filter((v) => v.id !== item.id)
  const pair = compare && others.length > 0
  const other = pair ? (others.find((v) => v.id === against) ?? others[0]) : undefined
  const download = downloadFor(s.workspace.id, item)
  return (
    <section className="gallery-detail" aria-label="产物详情">
      <div className="gallery-heading">
        <div className="gallery-subject">
          <h3 title={item.title}>{item.title}</h3>
          <div className="gallery-info">
            <span title={item.author}>{item.author}</span> · {kinds[item.kind].label}
            <Badge item={item} />
          </div>
        </div>
        {controls}
      </div>
      <div className="gallery-line gallery-toolbar">
        <div className="gallery-tabs">
          <button aria-pressed={!pair} onClick={() => comparing(false)}>
            <EyeIcon />
            内容预览
          </button>
          {others.length > 0 && (
            <button aria-pressed={pair} onClick={() => comparing(true)}>
              <ColumnsIcon />
              版本对比
            </button>
          )}
        </div>
        <Version group={group} item={item} pick={pick} label="查看版本" />
      </div>
      <div className="gallery-view" data-kind={item.kind}>
        {!ready ? (
          <div className="gallery-empty" role="status">
            {missing === item.taskId
              ? '该产物的工单已不可用。'
              : network === 'online'
                ? '正在读取交付记录…'
                : '等待重新连接…'}
          </div>
        ) : (
          <>
            {other && (
              <div className="gallery-against">
                对比版本
                <Version group={others} item={other} pick={setAgainst} label="对比版本" />
                <button
                  onClick={() => {
                    pick(other.id)
                    comparing(false)
                  }}
                >
                  预览此版 <ArrowUpRightIcon />
                </button>
              </div>
            )}
            <GalleryContent s={s} item={item} other={other} enlarge={enlarge} />
          </>
        )}
      </div>
      <div className="gallery-line gallery-footer">
        <button onClick={() => open(item.taskId, item.revisionId ?? undefined, item.id)}>
          <TicketIcon />
          查看工单
        </button>
        {download ? (
          <a href={download} download>
            <DownloadSimpleIcon />
            下载{item.kind === 'report' ? '报告' : item.kind === 'code' ? '变更' : '文字'}
          </a>
        ) : (
          <small>{galleryDate(item.createdAt)}</small>
        )}
      </div>
    </section>
  )
}

function itemQuery(id: string) {
  return 'itemId=' + encodeURIComponent(id)
}

export function Gallery({
  s,
  lobby,
  rooms,
  close,
  visit,
  select,
  open,
  initial,
  projects,
  back,
  tools,
}: Props) {
  const compact = useCompact()
  const { network, office } = useStudio()
  const space = rooms.find((r) => r.id === s.workspace.id)
  const [picker, showProjects] = useState(projects)
  const [detail, showDetail] = useState(!!initial)
  const [selection, choose] = useState(initial)
  const [query, request] = useState(initial ? itemQuery(initial) : 'offset=0')
  const [page, receive] = useState<ShowcasePage>()
  const [attempt, retry] = useState(0)
  const [error, warn] = useState('')
  const [shot, enlarge] = useState<Shot>()
  const { act, busy, error: writeError, clear } = useAction()
  const live = useRef(true)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  // A refresh can reorder a page. Keep the exact item visible across new
  // deliveries, without refetching when only the local selection changes.
  const pageQuery = useEffectEvent(() => (selection ? itemQuery(selection) : query))
  useEffect(() => {
    if (picker || network !== 'online') return
    let active = true
    void client.get<ShowcasePage>('/showcase?' + pageQuery()).then(
      (result) => {
        if (!active) return
        receive(result)
        if (!compact) choose((id) => id ?? result.groups[0]?.[0]?.id)
        warn('')
      },
      (e) => {
        if (active) {
          receive(undefined)
          enlarge(undefined)
          warn(e.message)
        }
      },
    )
    return () => {
      active = false
    }
  }, [picker, network, query, attempt, s.cursor, s.workspace.id, office?.sync.generation, compact])
  const groups = page?.groups ?? []
  const group = selection ? groups.find((g) => g.some((item) => item.id === selection)) : groups[0]
  const item = selection ? group?.find((v) => v.id === selection) : group?.[0]
  const mobileDetail = compact && detail && !!item
  const nested = picker || mobileDetail || !!shot
  const backOne = () => {
    if (shot) enlarge(undefined)
    else if (picker) showProjects(false)
    else if (mobileDetail) showDetail(false)
    else close()
  }
  useImperativeHandle(back, () => ({ nested, back: backOne }))
  function go(query: string, id?: string) {
    clear()
    warn('')
    receive(undefined)
    request(query)
    retry((n) => n + 1)
    choose(id)
    showDetail(!!id)
    enlarge(undefined)
  }
  function pick(id: string) {
    clear()
    if (!groups.some((g) => g.some((v) => v.id === id))) go(itemQuery(id), id)
    else {
      choose(id)
      showDetail(true)
    }
  }
  const summary = page?.summary
  const writable =
    !!space?.showcase && !lobby.account && !lobby.readOnly && s.workspace.status !== 'archived'
  const blocked = network !== 'online' || busy
  const displayed = summary?.display
  const showing = displayed?.id === item?.id
  const pinned = !!summary?.pinned
  const pin = (itemId: string | null) => {
    if (!summary || blocked || !writable) return
    void act(async () => {
      await client.command('/showcase', { itemId, expectedVersion: summary.version })
      if (live.current) visit()
    })
  }
  const release = writable && pinned && (
    <button disabled={blocked} onClick={() => pin(null)}>
      <PushPinSlashIcon />
      恢复自动展示
    </button>
  )
  const header = (
    <>
      {picker || mobileDetail ? (
        <button className="gallery-back" onClick={backOne} aria-label="返回产物目录">
          <ArrowLeftIcon />
        </button>
      ) : (
        <span className="gallery-logo">
          <PackageIcon />
        </span>
      )}
      <button
        className="gallery-project"
        aria-label="选择项目"
        aria-expanded={picker}
        title={s.workspace.name}
        onClick={() => {
          enlarge(undefined)
          showProjects(!picker)
        }}
      >
        <span>{picker ? '全部项目' : s.workspace.name}</span>
        <CaretDownIcon />
      </button>
      {tools}
    </>
  )
  return (
    <Modal title="产物中心" wide className="gallery" tools={header} close={close} cancel={backOne}>
      {picker ? (
        <ProjectList
          s={s}
          rooms={rooms}
          select={(id) => {
            if (id !== s.workspace.id) select(id)
            else {
              showProjects(false)
              go('offset=0')
            }
          }}
        />
      ) : (
        <>
          {network !== 'online' && (
            <div className="gallery-banner" role="status">
              同步中断，重新连接后可更新展示屏。
            </div>
          )}
          <Warning text={writeError} />
          {error || (page && ((!item && selection) || (!groups.length && page.offset > 0))) ? (
            <div className="gallery-empty" role="alert">
              {error || '这份产物已不在本页。'}
              <button onClick={() => go('offset=0')}>重新读取目录</button>
            </div>
          ) : !page ? (
            <div className="gallery-empty" role="status">
              {network === 'online' ? '正在读取产物…' : '等待重新连接…'}
            </div>
          ) : !groups.length ? (
            <div className="gallery-empty">
              <PackageIcon weight="duotone" />
              <h3>还没有产物</h3>
              <p>工单交付后，可以在这里查看页面、变更、报告和文字成果。</p>
              <button onClick={visit}>
                进入项目房间 <ArrowUpRightIcon />
              </button>
            </div>
          ) : (
            <div className="gallery-layout" inert={!!shot}>
              {!mobileDetail && (
                <div className="gallery-catalog">
                  {compact && (
                    <>
                      <div className="gallery-line">
                        <strong>
                          <MonitorIcon /> 成果展示屏
                        </strong>
                        <button onClick={visit}>
                          <ArrowUpRightIcon />
                          返回房间
                        </button>
                      </div>
                      {space && displayed && (
                        <button
                          className="gallery-hero"
                          onClick={() => pick(displayed.id)}
                          aria-label={'查看展示中的' + displayed.title}
                        >
                          <ShowcaseCard office={{ ...space, showcase: summary }} />
                        </button>
                      )}
                      {release}
                    </>
                  )}
                  <Catalog
                    compact={compact}
                    page={page}
                    active={item}
                    pick={pick}
                    turn={(offset) => go('offset=' + offset)}
                  />
                  {!compact && (
                    <div className="gallery-address">
                      <small>
                        <BuildingOfficeIcon />
                        {roomAddress(rooms, s.workspace.id)}
                      </small>
                      {release}
                      <button onClick={visit}>
                        <ArrowUpRightIcon />
                        查看成果展示屏
                      </button>
                    </div>
                  )}
                </div>
              )}
              {(!compact || mobileDetail) && item && group && (
                <Detail
                  key={item.taskId + ':' + item.kind}
                  s={s}
                  item={item}
                  group={group}
                  pick={pick}
                  open={open}
                  enlarge={enlarge}
                  controls={
                    showing && pinned ? (
                      <button className="gallery-action" onClick={visit}>
                        <MonitorIcon />
                        已上屏
                      </button>
                    ) : writable ? (
                      <button
                        className="gallery-action"
                        data-pin={!showing}
                        disabled={blocked}
                        onClick={() => pin(item.id)}
                        aria-label={showing ? '固定展示' : '放到展示屏'}
                      >
                        {showing ? (
                          <>
                            <PushPinIcon />
                            固定展示
                          </>
                        ) : (
                          <>
                            <MonitorArrowUpIcon />
                            {compact ? '上屏' : '放到展示屏'}
                          </>
                        )}
                      </button>
                    ) : showing ? (
                      <button className="gallery-action" onClick={visit}>
                        <MonitorIcon />
                        展示中
                      </button>
                    ) : null
                  }
                />
              )}
            </div>
          )}
          {shot && <Zoom shot={shot} shrink={() => enlarge(undefined)} />}
        </>
      )}
    </Modal>
  )
}
