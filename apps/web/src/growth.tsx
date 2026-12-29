import { useEffect, useState } from 'react'
import {
  ArrowRightIcon,
  ArrowClockwiseIcon,
  DownloadSimpleIcon,
  MedalIcon,
  SunHorizonIcon,
  ImagesSquareIcon,
  CheckCircleIcon,
  FileCodeIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import { statusLabel } from '../../../packages/shared/index.js'
import {
  type Growth as Yearbook,
  type DigestItem,
  type Exhibit,
  type Contributor,
  exhibitLimit,
  honors,
  honorDetails,
  ranks,
} from '../../../packages/shared/growth.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
import { priorityLabel } from '../../../packages/shared/board.js'
import type { GeneralGrowth } from '../../../packages/shared/general.js'
import { capabilityLabel } from '../../../packages/shared/staff.js'
import { client, fileUrl, useStudio } from './client.js'
import { Modal, Warning, Avatar } from './ui.js'
import './growth.css'

const sections = ['工作晨报', '成长与荣誉', '作品展厅'] as const
const icons = [SunHorizonIcon, MedalIcon, ImagesSquareIcon]
const labels = { ...statusLabel, scheduled: '已排期', pending: '待审批', unknown: '待核对' }
const date = (t: number) =>
  new Date(t).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
const time = (t: number) =>
  new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
type Open = (id: string) => void

function contents(data: Yearbook) {
  return [
    { title: '昨日工作', rows: data.yesterday, note: '昨天没有验收、答复或提交验收的工单。' },
    { title: '今日计划', rows: data.plan, note: '今天暂无排期或待推进的工单。' },
    { title: '待办事项', rows: data.todo, note: '没有待审批、核对、返工或验收的事项。' },
  ]
}
function status(row: DigestItem, today: number) {
  if (row.status === 'scheduled')
    return (row.time < today ? '逾期 · ' + date(row.time) + ' ' : '') + time(row.time)
  return labels[row.status]
}

function saveDigest(data: Yearbook, name: string) {
  const lines = [name + ' · 工作晨报', date(data.today)]
  for (const part of contents(data)) {
    lines.push('', part.title)
    for (const row of part.rows)
      lines.push('• ' + status(row, data.today) + '　' + row.title + '　' + row.name)
    if (!part.rows.length) lines.push(part.note)
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = '工作晨报-' + date(data.today) + '.txt'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function Morning({ data, name, open }: { data: Yearbook; name: string; open: Open }) {
  return (
    <section className="stack">
      <div className="year-banner">
        <div>
          <h2>
            {date(data.today)} · {name}
          </h2>
          <p>今日计划包含定时派单、进行中的工单和待派草稿，按排期与优先级排列。</p>
        </div>
        <button className="secondary" onClick={() => saveDigest(data, name)}>
          <DownloadSimpleIcon />
          导出晨报
        </button>
      </div>
      <div className="year-columns">
        {contents(data).map(({ title, rows, note }) => (
          <section key={title} className="stack tight">
            <h3>
              {title}
              <span>{rows.length}</span>
            </h3>
            {!rows.length && <p className="sub">{note}</p>}
            {rows.map((row, i) => {
              const content = (
                <span>
                  <small>
                    {status(row, data.today)} · {row.name}
                    {row.priority > 1 ? ' · ' + priorityLabel[row.priority] : ''}
                  </small>
                  {row.title}
                </span>
              )
              return row.id ? (
                <button key={row.id} className="year-task" onClick={() => open(row.id!)}>
                  {content}
                  <ArrowRightIcon />
                </button>
              ) : (
                <div className="year-task" key={i}>
                  {content}
                </div>
              )
            })}
          </section>
        ))}
      </div>
    </section>
  )
}

function Member({ person: p }: { person: Contributor }) {
  const rank = ranks[p.rank],
    next = ranks[p.rank + 1]
  return (
    <article className="year-member stack tight">
      <div className="row">
        <Avatar p={p} />
        <div>
          <h3>{p.name}</h3>
          <small>
            {p.role}
            {p.retired ? ' · 已离职' : ''}
          </small>
        </div>
        <strong>
          Lv.{p.rank + 1} · {rank.name}
        </strong>
      </div>
      <div className="year-progress">
        <span>参与 {p.count} 项交付</span>
        <small>{next ? '距升级还差 ' + (next.min - p.count) + ' 项' : '已达最高等级'}</small>
      </div>
      <progress
        aria-label={p.name + '的成长进度'}
        value={p.count - rank.min + (next ? 0 : 1)}
        max={next ? next.min - rank.min : Math.max(1, p.count - rank.min + 1)}
      />
      <small>
        实现 {p.implementation}　验证 {p.tests}　交付报告 {p.reports}
      </small>
      <div className="year-medals">
        {p.honors.map((key) => (
          <span title={honorDetails[key]} key={key}>
            <MedalIcon weight="duotone" />
            {honors[key]}
          </span>
        ))}
      </div>
    </article>
  )
}
function GeneralSkills({ data }: { data: Yearbook }) {
  const [records, setRecords] = useState<GeneralGrowth>()
  const [error, warn] = useState('')
  useEffect(() => {
    let active = true
    void client.get<GeneralGrowth>('/general/growth').then(
      (rows) => {
        if (active) {
          setRecords(rows)
          warn('')
        }
      },
      (e) => {
        if (active) warn(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [data])
  return (
    <section className="stack tight" aria-label="通用任务能力成长">
      <h3>通用任务能力成长</h3>
      <small>按验收通过的轮次记录每位成员用到的能力，单独统计，不计入研发等级。</small>
      <Warning text={error} />
      {!error && !records?.length && (
        <p className="sub">{records ? '还没有通过验收的通用任务。' : '正在读取成长记录…'}</p>
      )}
      <div className="year-medals">
        {records?.map((row) => (
          <span key={row.employeeId + row.capability}>
            {data.members.find((p) => p.id === row.employeeId)?.name ?? '历史成员'} ·{' '}
            {capabilityLabel[row.capability]} {row.count} 次
          </span>
        ))}
      </div>
    </section>
  )
}

function Members({ data }: { data: Yearbook }) {
  const { lobby } = useStudio()
  return (
    <div className="stack">
      {lobby?.generalEnabled && !lobby.account && <GeneralSkills data={data} />}
      <div className="year-banner">
        <div>
          <h2>已验收 {data.accepted} 项正式交付</h2>
          <p>
            实现、验证与报告的参与者均获成长记录。同一成员每张工单只累计一次。{data.samples}{' '}
            项内置练习单独收录。
          </p>
        </div>
        <MedalIcon size={49} weight="duotone" />
      </div>
      <div className="year-grid">
        {data.members.map((p) => (
          <Member person={p} key={p.id} />
        ))}
      </div>
      <details className="sub">
        <summary>荣誉获取条件</summary>
        {Object.entries(honorDetails).map(([key, note]) => (
          <p key={key}>
            {honors[key as keyof typeof honors]} · {note}
          </p>
        ))}
      </details>
    </div>
  )
}

function Work({ work, w, open }: { work: Exhibit; w: string; open: Open }) {
  const [selected, setSelected] = useState(0),
    [missing, setMissing] = useState('')
  const shot = work.screenshots[selected] ?? work.screenshots[0]
  return (
    <article className="year-work stack tight">
      {shot && missing !== shot.id ? (
        <a className="year-picture" href={fileUrl(w, shot.id)} target="_blank" rel="noreferrer">
          <img
            loading="lazy"
            src={fileUrl(w, shot.id)}
            alt={work.title + ' · ' + projectCaseLabel(shot.kind.slice(11))}
            onError={() => setMissing(shot.id)}
          />
        </a>
      ) : (
        <div className="year-picture">
          <FileCodeIcon size={34} weight="duotone" />
          {shot ? '截图不可用' : work.files + ' 个变更文件'}
        </div>
      )}
      {work.screenshots.length > 1 && (
        <select
          aria-label={work.title + '的截图'}
          value={selected}
          onChange={(e) => {
            setSelected(Number(e.target.value))
            setMissing('')
          }}
        >
          {work.screenshots.map((img, i) => (
            <option key={img.id} value={i}>
              {projectCaseLabel(img.kind.slice(11))}
            </option>
          ))}
        </select>
      )}
      <div>
        <small>
          {work.sample ? '内置练习' : '项目交付'} · {work.owner}
        </small>
        <button className="year-title" onClick={() => open(work.id)}>
          {work.title}
          <ArrowRightIcon />
        </button>
        <small className="row">
          <CheckCircleIcon />
          {date(work.acceptedAt)} 验收 · {work.passed} 项通过
        </small>
      </div>
      <div className="row year-links">
        {work.patch && (
          <a className="link" download href={fileUrl(w, work.patch)}>
            <DownloadSimpleIcon />
            文件变更
          </a>
        )}
        {work.report && (
          <a className="link" download href={fileUrl(w, work.report)}>
            <DownloadSimpleIcon />
            报告
          </a>
        )}
        {shot && missing !== shot.id && (
          <a className="link" download={work.id + '-' + shot.kind + '.png'} href={fileUrl(w, shot.id)}>
            <DownloadSimpleIcon />
            截图
          </a>
        )}
      </div>
    </article>
  )
}

export function Growth({ s, close, open }: { s: Snapshot; close: () => void; open: Open }) {
  const [tab, setTab] = useState(0),
    [data, setData] = useState<Yearbook>()
  const [error, setError] = useState(''),
    [key, setKey] = useState(0)
  const [kind, setKind] = useState('all'),
    [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    let live = true
    setLoading(true)
    const params = new URLSearchParams({ q: query, kind, offset: String(offset) })
    const timer = setTimeout(
      () => {
        client
          .get<Yearbook>('/growth?' + params)
          .then((book) => {
            if (live) {
              setData(book)
              setError('')
            }
          })
          .catch((e) => {
            if (live) setError(e instanceof Error ? e.message : '年鉴暂时不可用。')
          })
          .finally(() => {
            if (live) setLoading(false)
          })
      },
      query ? 180 : 0,
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [s.workspace.id, s.cursor, key, kind, query, offset])
  return (
    <Modal title="工作室年鉴" wide close={close}>
      <div className="pad stack yearbook">
        <div className="year-tabs">
          {sections.map((title, i) => {
            const Icon = icons[i]
            return (
              <button key={i} aria-pressed={tab === i} onClick={() => setTab(i)}>
                <Icon weight="duotone" />
                {title}
              </button>
            )
          })}
          <button onClick={() => setKey(key + 1)} className="icon" disabled={loading} aria-label="刷新年鉴">
            <ArrowClockwiseIcon />
          </button>
        </div>
        <Warning text={error} />
        {!data && loading && (
          <p role="status" className="hint">
            正在汇总办公室记录…
          </p>
        )}
        {data && tab === 0 && <Morning data={data} name={s.workspace.name} open={open} />}
        {data && tab === 1 && <Members data={data} />}
        {data && tab === 2 && (
          <>
            <div className="year-filters">
              <input
                aria-label="搜索作品"
                type="search"
                placeholder="按工单标题或实现人搜索"
                value={query}
                maxLength={100}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setOffset(0)
                }}
              />
              <select
                aria-label="作品类型"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value)
                  setOffset(0)
                }}
              >
                <option value="all">全部作品</option>
                <option value="project">项目交付</option>
                <option value="sample">内置练习</option>
              </select>
            </div>
            {!data.total && (
              <div className="hint">
                {query || kind !== 'all'
                  ? '没有符合条件的作品。'
                  : '验收工单后，作品与交付证据会收录在这里。'}
              </div>
            )}
            <div className="year-gallery" aria-busy={loading}>
              {data.exhibits.map((work) => (
                <Work key={work.id} work={work} w={s.workspace.id} open={open} />
              ))}
            </div>
            {data.total > exhibitLimit && (
              <div className="row year-pages">
                <button
                  className="secondary"
                  disabled={loading || !data.offset}
                  onClick={() => setOffset(data.offset - exhibitLimit)}
                >
                  上一页
                </button>
                <small>
                  第 {data.offset + 1}–{data.offset + data.exhibits.length} 项，共 {data.total} 项
                </small>
                <button
                  className="secondary"
                  disabled={loading || data.offset + exhibitLimit >= data.total}
                  onClick={() => setOffset(data.offset + exhibitLimit)}
                >
                  下一页
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
