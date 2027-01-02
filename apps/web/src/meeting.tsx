import { useEffect, useState } from 'react'
import { useAction, client, fileUrl } from './client.js'
import { Empty, Modal, Warning, prettyTime } from './ui.js'
import { Dictate, Speak } from './voice.js'
import type { Snapshot, Lobby } from '../../../packages/shared/index.js'
import type { Meeting, BoardCard } from '../../../packages/shared/meeting.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import './meeting.css'
type Props = {
  s: Snapshot
  lobby: Lobby
  close: () => void
  open: (id: string) => void
  initialId?: string
}
const kinds = { architecture: '架构图', design: '设计稿', option: '对比方案' }
const meetingLimit = 6
function Paper({ card, s }: { card: BoardCard; s: Snapshot }) {
  const parts = card.detail
    .split(/\n|->|→/)
    .map((x) => x.trim())
    .filter(Boolean)
  return (
    <div className={'paper ' + card.kind}>
      <h3>{card.title}</h3>
      {card.imageId && <img alt={card.title} src={fileUrl(s.workspace.id, card.imageId)} />}
      {card.kind === 'option' ? (
        <p className="description">{card.detail}</p>
      ) : (
        <div className="nodes">
          {parts.map((x, i) => (
            <div key={i}>{x}</div>
          ))}
        </div>
      )}
    </div>
  )
}
export function MeetingRoom({ s, lobby, close, open, initialId }: Props) {
  const [history, set] = useState<Meeting[]>([])
  const [topic, title] = useState('')
  const [members, invite] = useState(s.employees.slice(0, meetingLimit).map((p) => p.id))
  const tasks = s.tasks.filter((t) => !t.general)
  const [taskId, context] = useState(tasks.find((t) => t.id === initialId)?.id ?? '')
  const [message, say] = useState('')
  const [decision, decide] = useState('')
  const [person, pick] = useState(s.employees[0]?.id ?? '')
  const [rootId, choose] = useState(s.roots.find((r) => r.available)?.id ?? '')
  const [card, design] = useState<BoardCard>({ kind: 'architecture', title: '', detail: '' })
  const [tab, select] = useState(0),
    [previous, visit] = useState('')
  const [errorText, warn] = useState('')
  const { error, act, busy } = useAction()
  const [loading, load] = useState(true)
  useEffect(() => {
    let closed = false
    void client.get<Meeting[]>('/meetings').then(
      (items) => {
        if (!closed) {
          set(items)
          load(false)
        }
      },
      (e) => {
        if (!closed) warn(e.message)
      },
    )
    return () => {
      closed = true
    }
  }, [s.cursor])
  const row = previous ? history.find((h) => h.id === previous) : history.find((h) => !h.endedAt)
  const endpoint = '/meetings/' + row?.id
  const change = async (body: object) =>
    client.command(endpoint, { expectedVersion: row?.version, ...body })
  const team = [...s.employees, ...(s.alumni ?? [])]
  const assigned = s.employees.some((p) => p.id === person)
  const canWrite = !lobby.account && s.workspace.status !== 'archived' && !lobby.readOnly
  const active = canWrite && row && !row.endedAt
  const next = row && s.staff?.find((p) => p.id === row.members[row.turn % row.members.length])
  const speak = () =>
    act(async () => {
      if (!row || !next) return
      await client.post(
        endpoint + '/speech',
        {
          commandId: crypto.randomUUID(),
          expectedVersion: row.version,
          rootId,
          profileVersion: next.version,
          confirmed: true,
        },
        31 * 60_000,
      )
      await client.refresh()
    })
  const shots = s.artifacts.filter((a) => a.kind.startsWith('screenshot.'))
  return (
    <Modal title="会议室" close={close} wide={!!row}>
      <div className="pad stack">
        {loading ? (
          <p>正在读取会议记录…</p>
        ) : !row ? (
          <>
            {canWrite && !s.employees.length && <Empty>先邀请项目成员，再发起会议。</Empty>}
            {canWrite && s.employees.length > 0 && (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  void act(async () => {
                    await client.command('/meetings', { topic, members, taskId: taskId || undefined })
                    select(0)
                    title('')
                    decide('')
                    say('')
                  })
                }}
              >
                <label>
                  议题
                  <input
                    required
                    maxLength={140}
                    value={topic}
                    onChange={(e) => title(e.target.value)}
                    placeholder="这次需要做出什么决定？"
                  />
                </label>
                <label>
                  关联工单
                  <select value={taskId} onChange={(e) => context(e.target.value)}>
                    <option value="">自由讨论 · 手动记录</option>
                    {tasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset>
                  <legend>
                    邀请成员{s.employees.length > meetingLimit && ' · 最多 ' + meetingLimit + ' 人'}
                  </legend>
                  <div className="repo-tools">
                    {s.employees.map((p) => (
                      <label className="check" key={p.id}>
                        <input
                          type="checkbox"
                          checked={members.includes(p.id)}
                          disabled={members.length >= meetingLimit && !members.includes(p.id)}
                          onChange={(e) =>
                            invite(
                              e.target.checked ? [...members, p.id] : members.filter((m) => m !== p.id),
                            )
                          }
                        />
                        {p.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <button className="primary" disabled={!topic.trim() || !members.length || busy}>
                  开始会议
                </button>
              </form>
            )}
            {!canWrite && !history.length && <p className="hint">当前没有会议记录。</p>}
            {history.length > 0 && <h3>往期会议</h3>}
            {history.map((m) => (
              <button
                key={m.id}
                className="choice"
                onClick={() => {
                  visit(m.id)
                  select(0)
                }}
              >
                <strong className="grow">{m.topic}</strong>
                <span className="sub">{prettyTime(m.createdAt)}</span>
              </button>
            ))}
          </>
        ) : (
          <>
            <div className="row">
              <h2 className="grow">{row.topic}</h2>
              {row.endedAt ? (
                <button className="link" onClick={() => visit('')}>
                  返回会议室
                </button>
              ) : (
                active && (
                  <button
                    className="link"
                    disabled={busy}
                    onClick={() => act(() => change({ action: 'finish' }))}
                  >
                    结束会议
                  </button>
                )
              )}
            </div>
            <span className="sub">
              {row.members.map((id) => team.find((p) => p.id === id)?.name).join(' · ')}　
              {prettyTime(row.createdAt)}
            </span>
            <div className="tabs">
              {['讨论', '白板', '决策'].map((name, i) => (
                <button key={name} aria-pressed={tab === i} onClick={() => select(i)}>
                  {name}
                </button>
              ))}
            </div>
            {tab === 0 && (
              <>
                <div
                  className="meeting-log"
                  ref={(el) => {
                    if (el) el.scrollTop = el.scrollHeight
                  }}
                >
                  {!row.entries.length && <Empty>记录问题和不同意见，形成方案后可在白板上对比。</Empty>}
                  {row.entries.map((entry, i) => {
                    const p = team.find((p) => p.id === entry.employeeId)
                    return (
                      <article key={i}>
                        <div className="row">
                          <strong>{p?.name ?? (entry.kind === 'decision' ? '会议决定' : '主持人')}</strong>
                          <small className="sub grow">{prettyTime(entry.at)}</small>
                          {p && entry.kind === 'model' && <Speak seat={p.seatKey} text={entry.message} />}
                        </div>
                        <p className="description">{entry.message}</p>
                      </article>
                    )
                  })}
                </div>
                {active && (
                  <>
                    <form
                      className="stack tight"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void act(async () => {
                          await change({ action: 'say', message })
                          say('')
                        })
                      }}
                    >
                      <textarea
                        aria-label="主持人发言"
                        rows={2}
                        placeholder="补充需求、限制或提问…"
                        maxLength={2400}
                        value={message}
                        onChange={(e) => say(e.target.value)}
                      />
                      <div className="row">
                        <Dictate append={(text) => say((m) => (m + text).slice(0, 2400))} />
                        <span className="grow" />
                        <button className="secondary" disabled={busy || !message.trim()}>
                          记录发言
                        </button>
                      </div>
                    </form>
                    <div className="box stack tight">
                      <div className="row">
                        <strong className="grow">下一位 · {next?.name ?? '已离职成员'}</strong>
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() => act(() => change({ action: 'skip' }))}
                        >
                          跳过本轮
                        </button>
                      </div>
                      {row.taskId && next ? (
                        <>
                          <select
                            aria-label="会议只读仓库"
                            value={rootId}
                            onChange={(e) => choose(e.target.value)}
                          >
                            {s.roots
                              .filter((r) => r.available)
                              .map((r) => (
                                <option key={r.id} value={r.id}>
                                  {r.name}
                                </option>
                              ))}
                          </select>
                          <p className="sub">
                            本次会将议题、工单、讨论摘要及选定仓库的副本交给 {providerLabel[next.provider]}
                            ，仅读取。按一次调用计入项目预算。
                          </p>
                          <button
                            className="primary"
                            disabled={busy || !rootId || !lobby.providers?.includes(next.provider)}
                            onClick={speak}
                          >
                            {busy ? '处理中…' : '授权一次只读发言'}
                          </button>
                          {!lobby.providers?.includes(next.provider) && (
                            <p className="sub">当前执行器不可用，可跳过或手动记录。</p>
                          )}
                        </>
                      ) : (
                        <p className="sub">关联工单后可以邀请在职员工进行只读分析。</p>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
            {tab === 1 && (
              <>
                <div className="papers">
                  {row.cards.map((a, i) => (
                    <article key={i}>
                      <Paper s={s} card={a} />
                      {active && (
                        <button
                          className="link"
                          disabled={busy}
                          onClick={() => act(() => change({ action: 'remove', index: i }))}
                        >
                          移除卡片
                        </button>
                      )}
                    </article>
                  ))}
                </div>
                {active && (
                  <form
                    className="stack tight"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void act(async () => {
                        await change({ action: 'card', card })
                        design({ kind: card.kind, title: '', detail: '' })
                      })
                    }}
                  >
                    <label>
                      白板类型
                      <select
                        value={card.kind}
                        onChange={(e) => design({ ...card, kind: e.target.value as BoardCard['kind'] })}
                      >
                        {Object.entries(kinds).map(([key, name]) => (
                          <option key={key} value={key}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <input
                      placeholder="卡片标题"
                      aria-label="卡片标题"
                      required
                      maxLength={48}
                      value={card.title}
                      onChange={(e) => design({ ...card, title: e.target.value })}
                    />
                    <textarea
                      aria-label="卡片内容"
                      required
                      maxLength={660}
                      rows={3}
                      value={card.detail}
                      placeholder={
                        card.kind === 'architecture'
                          ? '按调用顺序逐行填写模块，或用 → 连接'
                          : card.kind === 'design'
                            ? '用每行描述一个界面区块'
                            : '记录取舍，添加多个方案后可并排比较'
                      }
                      onChange={(e) => design({ ...card, detail: e.target.value })}
                    />
                    {shots.length > 0 && (
                      <select
                        aria-label="附上截图"
                        value={card.imageId ?? ''}
                        onChange={(e) => design({ ...card, imageId: e.target.value || undefined })}
                      >
                        <option value="">可选 · 关联项目截图</option>
                        {shots.map((a) => {
                          const v = s.revisions.find((v) => v.id === a.revisionId)
                          return (
                            <option key={a.id} value={a.id}>
                              {s.tasks.find((t) => t.id === v?.taskId)?.title} · {v?.treeHash.slice(0, 7)} ·{' '}
                              {a.kind.replace('screenshot.', '')}
                            </option>
                          )
                        })}
                      </select>
                    )}
                    <button className="secondary" disabled={busy}>
                      加入白板
                    </button>
                  </form>
                )}
              </>
            )}
            {tab === 2 &&
              (active ? (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void act(async () => {
                      const draft = await change({ action: 'draft', decision, employeeId: person })
                      open(draft)
                    })
                  }}
                >
                  <label>
                    会议决定
                    <textarea
                      required
                      rows={5}
                      value={decision}
                      maxLength={2000}
                      onChange={(e) => decide(e.target.value)}
                    />
                  </label>
                  <label>
                    交给
                    <select value={person} onChange={(e) => pick(e.target.value)}>
                      {!assigned && (
                        <option value={person} disabled>
                          选择负责人
                        </option>
                      )}
                      {s.employees.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="sub">会议决定和白板要点会保存为工单草稿，不会自动派发。</p>
                  <button className="primary" disabled={busy || !decision.trim() || !assigned}>
                    结束并生成草稿
                  </button>
                </form>
              ) : row.draftId ? (
                <button className="secondary" onClick={() => open(row.draftId!)}>
                  查看决策工单
                </button>
              ) : (
                <Empty>没有生成决策工单</Empty>
              ))}
          </>
        )}
        <Warning text={error || errorText} />
      </div>
    </Modal>
  )
}
