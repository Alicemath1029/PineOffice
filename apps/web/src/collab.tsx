import { useEffect, useState } from 'react'
import {
  ArrowRightIcon,
  CheckIcon,
  GitBranchIcon,
  PlusIcon,
  TrashIcon,
  UsersThreeIcon,
  ChatCircleTextIcon,
  ScalesIcon,
} from '@phosphor-icons/react'
import type { Snapshot, Task } from '../../../packages/shared/index.js'
import {
  proposal,
  recommend,
  type PlanInput,
  type Part,
  type Collaboration,
  type CollaborationPlan,
} from '../../../packages/shared/collab.js'
import { providerLabel } from '../../../packages/shared/staff.js'
import { canParent } from '../../../packages/shared/board.js'
import { client, fileUrl, useAction, useStudio, useDetail } from './client.js'
import { Modal, Warning, Badge, latestChecks, prettyTime } from './ui.js'
import './collab.css'

type Props = { s: Snapshot; close: () => void; open: (id: string) => void; initialId?: string }
type Common = Pick<Props, 's' | 'open'> & { task: Task; data: Collaboration; writable: boolean }
type Suggested = Array<{ title: string; details?: string }>
const endpoint = (id: string, op: string) => '/collab/' + id + '/' + op
const owner = (s: Snapshot, id: string) =>
  [...s.employees, ...(s.alumni ?? [])].find((p) => p.id === id)?.name ?? '原成员'
const personOptions = (s: Snapshot) =>
  s.employees.map((p) => (
    <option value={p.id} key={p.id}>
      {p.name} · {p.role}
    </option>
  ))
const branches = (s: Snapshot) => s.roots.filter((r) => r.available && r.accessMode === 'write')
const tabs = [
  { name: '任务拆分', Icon: GitBranchIcon },
  { name: '讨论与委派', Icon: ChatCircleTextIcon },
  { name: '执行与对比', Icon: ScalesIcon },
]
function suggest(content: string): Suggested | undefined {
  try {
    const json = JSON.parse(
      content
        .trim()
        .replace(/^```(?:json)?/i, '')
        .replace(/```$/, ''),
    )
    return proposal.safeParse(json).data
  } catch {
    return
  }
}

function Planner({
  s,
  task,
  writable,
  complete,
  seed,
}: {
  s: Snapshot
  task: Task
  writable: boolean
  complete: () => void
  seed?: Suggested
}) {
  const { busy, act, error } = useAction()
  const [version] = useState(task.version)
  const [kind, mode] = useState<PlanInput['kind']>('split')
  const roots = branches(s)
  const defaultRoot = roots.find((r) => r.isPrimary) ?? roots[0]
  const blank = (title = '', details = '', index = 0) => ({
    title,
    details,
    employeeId: s.employees[index % s.employees.length]?.id ?? '',
    rootId: defaultRoot?.id ?? '',
  })
  const [parts, set] = useState(
    () => seed?.map((p, i) => blank(p.title, p.details, i)) ?? [blank(), blank('', '', 1)],
  )
  const stale = version !== task.version
  const compare = kind === 'compare'
  function patch(index: number, fields: Partial<ReturnType<typeof blank>>) {
    set(parts.map((p, i) => (index === i ? { ...p, ...fields } : p)))
  }
  function assign() {
    const simulated = [...s.tasks]
    set(
      parts.map((p) => {
        const best =
          recommend(p.title + ' ' + p.details, s.staff ?? [], simulated)[0]?.person.id ?? p.employeeId
        simulated.push({ ...task, employeeId: best, status: 'draft' })
        return { ...p, employeeId: best }
      }),
    )
  }
  function save() {
    void act(async () => {
      const entries = parts.map((p) => ({
        title: p.title.trim(),
        details: p.details.trim() || undefined,
        employeeId: p.employeeId,
        rootId: (compare ? parts[0].rootId : p.rootId) || null,
      }))
      await client.command(endpoint(task.id, 'plan'), { expectedVersion: version, kind, parts: entries })
      complete()
    })
  }
  if (!canParent(task.status))
    return <p className="hint">草稿和待修改工单可以继续拆分。请选择其他工单，或查看已有的执行记录。</p>
  return (
    <div className="stack">
      <div className="coop-row">
        <button aria-pressed={!compare} onClick={() => mode('split')}>
          并行拆分
        </button>
        <button aria-pressed={compare} onClick={() => mode('compare')}>
          A/B 方案
        </button>
        <button className="link" disabled={!writable || busy} onClick={assign}>
          <UsersThreeIcon />
          按能力分配
        </button>
      </div>
      <p className="hint">
        {compare
          ? '每个方案都从同一仓库的相同提交开始，完成后可对照补丁与检查结果，选择一版验收。'
          : '按描述与成员的能力、Skills 和岗位匹配，同分时优先分配给待办较少的人。不同仓库可独立执行。'}{' '}
        创建后仅生成草稿，逐项审批才会执行。
      </p>
      <fieldset disabled={!writable || busy || stale} className="coop-parts">
        {parts.map((p, i) => (
          <div className="coop-part stack tight" key={i}>
            <div className="coop-row">
              <strong>{compare ? '方案 ' + String.fromCharCode(65 + i) : '子任务 ' + (i + 1)}</strong>
              {parts.length > 2 && (
                <button
                  aria-label={'移除第 ' + (i + 1) + ' 项'}
                  className="icon"
                  onClick={() => set(parts.filter((_, j) => i !== j))}
                >
                  <TrashIcon />
                </button>
              )}
            </div>
            <label>
              标题
              <input
                aria-label={'第 ' + (i + 1) + ' 项标题'}
                maxLength={140}
                value={p.title}
                placeholder="可独立验证的任务目标"
                onChange={(e) => patch(i, { title: e.target.value })}
              />
            </label>
            <label>
              工作说明
              <textarea
                rows={2}
                value={p.details}
                maxLength={6000}
                placeholder="范围、约束和验收方式"
                onChange={(e) => patch(i, { details: e.target.value })}
              />
            </label>
            <div className="coop-pair">
              <label>
                负责人
                <select value={p.employeeId} onChange={(e) => patch(i, { employeeId: e.target.value })}>
                  {personOptions(s)}
                </select>
              </label>
              <label>
                仓库
                <select
                  disabled={compare && i > 0}
                  value={compare ? parts[0].rootId : p.rootId}
                  onChange={(e) => patch(i, { rootId: e.target.value })}
                >
                  {!compare && <option value="">仅建草稿</option>}
                  {roots.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        ))}
      </fieldset>
      {compare && !defaultRoot && <Warning text="请先添加一个可写仓库。" />}
      <Warning text={stale ? '负责人或工单已有变化，请重新打开拆分面板。' : error} />
      <div className="actions">
        <button
          className="secondary"
          disabled={parts.length >= 6 || busy}
          onClick={() => set([...parts, blank('', '', parts.length)])}
        >
          <PlusIcon />
          再加一项
        </button>
        <button
          className="primary"
          disabled={
            !writable ||
            stale ||
            busy ||
            parts.some((p) => !p.title.trim()) ||
            (compare && !parts[0].rootId)
          }
          onClick={save}
        >
          创建 {parts.length} 张草稿
          <ArrowRightIcon />
        </button>
      </div>
    </div>
  )
}

function Thread({ s, task, writable, data, apply }: Common & { apply: (parts: Suggested) => void }) {
  const { busy, error, act, clear } = useAction()
  const [content, change] = useState('')
  const [to, assign] = useState(s.employees.find((p) => p.id === task.employeeId)?.id ?? s.employees[0]?.id)
  const [op, mode] = useState<'comment' | 'delegate' | 'discussion' | 'plan' | 'review'>('comment')
  const [approval, consent] = useState('')
  const { lobby } = useStudio()
  const person = s.staff?.find((p) => p.id === (op === 'plan' ? task.employeeId : to))
  const messages = data.messages.filter((m) => m.taskId === task.id)
  const model = op !== 'comment' && op !== 'delegate'
  const v = s.revisions.find((v) => v.id === task.currentRevisionId)
  const source = s.runs.find((r) => r.id === v?.sourceRunId)
  const canReview = !!v?.checkpointId && s.roots.some((r) => r.id === source?.rootId && !r.sample)
  const root =
    op === 'review' ? s.roots.find((r) => r.id === source?.rootId) : s.roots.find((r) => r.isPrimary)
  const intent = JSON.stringify([op, task.version, person?.id, person?.version, root?.id, content])
  const agree = approval === intent
  const enabled = person && lobby?.providers?.includes(person.provider)
  const ready = model
    ? agree &&
      (op !== 'review' || canReview) &&
      data.models &&
      enabled &&
      root?.available &&
      person &&
      s.workspace.status === 'active' &&
      !!content.trim()
    : op === 'delegate'
      ? to !== task.employeeId
      : !!content.trim()
  function reset() {
    consent('')
    clear()
  }
  function submit() {
    if (!writable || !ready || (model && lobby?.account)) return
    void act(async () => {
      const target = endpoint(task.id, model ? 'ask' : op)
      if (model && person && root)
        await client.post(
          target,
          {
            commandId: crypto.randomUUID(),
            confirmed: true,
            kind: op,
            content,
            employeeId: person.id,
            profileVersion: person.version,
            rootId: root.id,
            expectedVersion: task.version,
          },
          31 * 60_000,
        )
      else if (op === 'delegate')
        await client.command(target, {
          employeeId: to,
          expectedVersion: task.version,
          content: content.trim() || undefined,
        })
      else await client.command(target, { content })
      change('')
      mode('comment')
      reset()
    })
  }
  return (
    <div className="stack">
      <div className="coop-thread">
        {!messages.length && (
          <p className="hint">
            {lobby?.account?.role === 'viewer'
              ? '这张工单还没有讨论记录。'
              : '写下安排、交接说明或问题。讨论只保留在这间办公室。'}
          </p>
        )}
        {messages
          .slice()
          .reverse()
          .map((m) => {
            const parts = m.kind === 'plan' ? suggest(m.content) : undefined
            return (
              <article key={m.id}>
                <small>
                  {m.employeeId ? owner(s, m.employeeId) : m.kind === 'error' ? '执行记录' : '项目成员'} ·{' '}
                  {prettyTime(m.createdAt)}
                </small>
                {m.kind === 'review' && (
                  <small title={m.revisionId && '修订 ' + m.revisionId + ' · 运行 ' + m.runId}>
                    {m.revisionId
                      ? (m.stale ? '已过期' : '当前版本') +
                        ' · 审查修订 ' +
                        m.revisionId.slice(0, 12) +
                        ' · 运行 ' +
                        m.runId?.slice(0, 12)
                      : '历史审查未绑定修订，不能作为当前版本意见'}
                  </small>
                )}
                <p>{parts ? parts.map((p, i) => i + 1 + '. ' + p.title).join('\n') : m.content}</p>
                {!lobby?.account && parts && canParent(task.status) && (
                  <button className="link" onClick={() => apply(parts)}>
                    核对拆分建议
                    <ArrowRightIcon />
                  </button>
                )}
              </article>
            )
          })}
      </div>
      {lobby?.account?.role !== 'viewer' && (
        <>
          <fieldset disabled={!writable || busy} className="stack tight">
            <div className="coop-pair">
              <label>
                操作
                <select
                  value={op}
                  onChange={(e) => {
                    mode(e.target.value as typeof op)
                    reset()
                  }}
                >
                  <option value="comment">记录讨论</option>
                  {canParent(task.status) && <option value="delegate">委派给其他成员</option>}
                  {!lobby?.account && (
                    <>
                      <option value="discussion">请成员分析问题</option>
                      {canParent(task.status) && <option value="plan">请负责人拆单</option>}
                      {canReview && <option value="review">追加模型审查</option>}
                    </>
                  )}
                </select>
              </label>
              {op !== 'comment' && (
                <label>
                  成员
                  <select
                    value={op === 'plan' ? task.employeeId : to}
                    disabled={op === 'plan'}
                    onChange={(e) => {
                      assign(e.target.value)
                      reset()
                    }}
                  >
                    {personOptions(s)}
                  </select>
                </label>
              )}
            </div>
            <label>
              讨论内容
              <textarea
                value={content}
                maxLength={op === 'delegate' ? 800 : 1600}
                rows={3}
                onChange={(e) => change(e.target.value)}
                placeholder={op === 'delegate' ? '可选，记录交接重点' : '写下安排或希望解决的问题'}
              />
            </label>
            {model &&
              (!data.models || !enabled || !root?.available ? (
                <p className="hint">
                  需要启用模型执行器，并授权访问{op === 'review' ? '交付仓库' : '主仓库'}。
                </p>
              ) : (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={agree}
                    onChange={(e) => consent(e.target.checked ? intent : '')}
                  />
                  同意 {person?.name} 通过 {person && providerLabel[person.provider]} 读取「{root.name}」
                  {op === 'review' ? '候选修订 ' + v?.id.slice(0, 12) + ' 的完整只读' : ''}
                  副本、工单和近期讨论{op === 'review' ? '及变更节选' : ''}，消耗一次模型调用。
                </label>
              ))}
          </fieldset>
          <Warning text={error} />
          <div className="actions">
            <button className="primary" disabled={!writable || busy || !ready} onClick={submit}>
              {busy ? '正在处理…' : model ? '发送给成员' : op === 'delegate' ? '确认委派' : '发布讨论'}
            </button>
          </div>
        </>
      )}
    </div>
  )
}

const auditText = { passed: '静态检查通过', attention: '需人工核对', failed: '验证未通过' }
function Branch({
  s,
  data,
  task,
  writable,
  open,
  part,
  label,
  chosen,
  thread,
}: Common & { part: Part; label: string; chosen: boolean; thread: (id: string) => void }) {
  const { act, busy, error, clear } = useAction()
  const [approval, setApproval] = useState('')
  const { lobby } = useStudio()
  const [fix, setFix] = useState(true)
  const root = s.roots.find((r) => r.id === part.rootId)
  const member = s.staff?.find((p) => p.id === task.employeeId)
  const rev = s.revisions.find((v) => v.id === task.currentRevisionId)
  const checks = rev ? latestChecks(s, rev.id) : []
  const files = s.artifacts.filter((a) => a.revisionId === rev?.id)
  const review = data.reviews.find((r) => r.taskId === task.id)
  const draft = s.tasks.find((t) => t.id === review?.draftId && t.status === 'draft')
  const intent = JSON.stringify([member?.version, task.version, draft?.id, draft?.version])
  const confirm = approval === intent
  const start = (yes: boolean) => setApproval(yes ? intent : '')
  const actionable =
    !lobby?.account &&
    ((!review && task.status === 'draft') ||
      (!!draft && ['in_review', 'cancelled', 'changes_requested'].includes(task.status)))
  const allowed =
    writable &&
    !chosen &&
    !busy &&
    member &&
    s.workspace.status === 'active' &&
    root?.available &&
    root.accessMode === 'write' &&
    !!part.base &&
    (root.sample ||
      (data.models && member.tools.includes('write') && lobby?.providers?.includes(member.provider)))
  const retries = data.reviews.filter((m) => m.taskId === task.id).length
  const limit = !!draft && !root?.sample && retries > data.retries
  function approve() {
    if (!member || !root || !allowed) return
    void act(async () => {
      await client.command(endpoint(task.id, 'approve'), {
        expectedVersion: task.version,
        employeeId: task.employeeId,
        profileVersion: member.version,
        expectedBase: part.base,
        rootId: root.id,
        confirmed: true,
        confirmModel: !root.sample,
        projectVersion: part.projectVersion ?? undefined,
        sampleFix: root.sample ? fix : undefined,
        draft: draft ? { id: draft.id, version: draft.version } : undefined,
      })
      start(false)
    })
  }
  return (
    <article className="coop-part stack tight">
      <div className="coop-row">
        <strong>{label}</strong>
        <Badge task={task} s={s} />
      </div>
      <button className="coop-name" onClick={() => open(task.id)}>
        {task.title}
      </button>
      <small>
        {owner(s, task.employeeId)} · {root?.name ?? (part.rootId ? '未连接仓库' : '仅建草稿')}
        {part.base ? ' · 基线 ' + part.base.slice(0, 9) : ''}
      </small>
      {task.details && (
        <details>
          <summary>工作说明</summary>
          <p>{task.details}</p>
        </details>
      )}
      {rev && (
        <>
          <p>
            版本 {rev.treeHash.slice(0, 9)} · 变更 {rev.fileCount ?? rev.files.length} 个文件 · 检查{' '}
            {checks.filter((c) => c.status === 'passed').length} / {checks.length} 通过
          </p>
          <details>
            <summary>变更与证据</summary>
            {rev.files.length ? (
              <p>{rev.files.join('\n')}</p>
            ) : (
              !!rev.fileCount && (
                <button className="link" onClick={() => open(task.id)}>
                  查看变更文件
                </button>
              )
            )}
            {checks.map((c) => (
              <p key={c.caseId}>
                {c.caseId} · {c.summary}
              </p>
            ))}
            <div className="coop-files">
              {files.map((a) => (
                <a
                  className="link"
                  key={a.id}
                  href={fileUrl(s.workspace.id, a.id)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {a.kind === 'changes'
                    ? '变更记录'
                    : a.kind === 'patch'
                      ? '补丁'
                      : a.kind === 'report'
                        ? '报告'
                        : a.kind}
                </a>
              ))}
            </div>
          </details>
        </>
      )}
      {review && (
        <div className={'coop-result ' + review.state}>
          <strong>{auditText[review.state]}</strong>
          {review.notes.map((note, i) => (
            <p key={i}>{note}</p>
          ))}
        </div>
      )}
      {draft && (
        <button className="link" onClick={() => open(draft.id)}>
          查看返工草稿
        </button>
      )}
      <button className="link" onClick={() => thread(task.id)}>
        讨论与委派
        <ArrowRightIcon />
      </button>
      {actionable &&
        part.rootId &&
        !chosen &&
        (!confirm ? (
          <button
            className="secondary"
            disabled={!allowed || limit}
            onClick={() => {
              start(true)
              clear()
            }}
          >
            {draft ? '审批返工' : '审批派发'}
          </button>
        ) : (
          <div className="coop-confirm stack tight">
            {root?.sample && (
              <label>
                本地演练
                <select value={fix ? 'yes' : 'no'} onChange={(e) => setFix(e.target.value === 'yes')}>
                  <option value="yes">完整修复</option>
                  <option value="no">保留手机端问题</option>
                </select>
              </label>
            )}
            <p>
              允许 {member?.name} 写入「{root?.name}」的独立副本。
              {root?.sample
                ? '本地演练不使用模型。'
                : member &&
                  '确认调用一次 ' +
                    providerLabel[member.provider] +
                    '（' +
                    (member.model || '默认模型') +
                    '）及对应用量。'}
              {part.projectVersion && '使用验证配置第 ' + part.projectVersion + ' 版。'}
              {draft ? '将使用草稿说明在原工单返工，草稿转为已取消。' : ''}
            </p>
            {draft && <p>返工说明 · {draft.details || draft.title}</p>}
            <div className="actions">
              <button className="link" onClick={() => start(false)}>
                返回
              </button>
              <button className="primary" disabled={!allowed || limit} onClick={approve}>
                批准并执行
              </button>
            </div>
          </div>
        ))}
      {!lobby?.account && limit && (
        <p className="hint">已达到真实模型重试预算，当前上限为 {data.retries} 次。</p>
      )}
      {actionable && part.rootId && !allowed && !busy && !chosen && (
        <small>请核对仓库授权、派单状态、执行器与成员写入权限。</small>
      )}
      <Warning text={error} />
    </article>
  )
}

function Group({
  s,
  data,
  open,
  writable,
  plan,
  thread,
}: {
  s: Snapshot
  data: Collaboration
  open: (id: string) => void
  writable: boolean
  plan: CollaborationPlan
  thread: (id: string) => void
}) {
  const all = data.parts.filter((p) => p.planId === plan.id)
  const list = all.map((p) => s.tasks.find((t) => t.id === p.taskId))
  const [selection, pick] = useState('')
  const [reason, note] = useState('')
  const { busy, act, error } = useAction()
  const compare = plan.kind === 'compare'
  const eligible = list.every(
    (t) =>
      t &&
      ['in_review', 'accepted'].includes(t.status) &&
      t.currentRevisionId &&
      data.reviews.some((r) => r.taskId === t.id && r.revisionId === t.currentRevisionId),
  )
  const choose = () =>
    void act(async () => {
      await client.command(endpoint(plan.id, 'choose'), {
        winnerId: selection,
        rationale: reason.trim(),
        confirmed: true,
        versions: list.map((t) => ({ id: t!.id, version: t!.version, revisionId: t!.currentRevisionId })),
      })
    })
  return (
    <div className="stack">
      <div className="coop-row">
        <strong>
          {compare ? '同基线对比' : '并行任务'} · {all.length} 项
        </strong>
        <small>
          负责人 {owner(s, plan.leaderId)} · {prettyTime(plan.createdAt)}
        </small>
      </div>
      <div className="coop-parts">
        {all.map((part, i) => {
          const t = list[i]
          return t ? (
            <Branch
              key={t.id + t.version}
              part={part}
              label={compare ? '方案 ' + String.fromCharCode(65 + i) : '子任务 ' + (i + 1)}
              task={t}
              s={s}
              writable={writable}
              data={data}
              open={open}
              chosen={!!plan.winnerId}
              thread={thread}
            />
          ) : (
            <p key={part.taskId}>草稿已删除。</p>
          )
        })}
      </div>
      {compare &&
        (plan.winnerId ? (
          <div className="coop-result passed">
            <strong>已选定 · {list.find((t) => t?.id === plan.winnerId)?.title}</strong>
            <p>{plan.rationale}</p>
          </div>
        ) : eligible && writable ? (
          <div className="stack tight">
            <label>
              优选方案
              <select value={selection} onChange={(e) => pick(e.target.value)}>
                <option value="">选择一版验收</option>
                {list.map((t) => (
                  <option
                    disabled={data.reviews.find((r) => r.taskId === t!.id)?.state === 'failed'}
                    key={t!.id}
                    value={t!.id}
                  >
                    {t!.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              选择理由
              <textarea value={reason} rows={2} maxLength={600} onChange={(e) => note(e.target.value)} />
            </label>
            <p className="hint">
              请先核对补丁和报告。确认将验收选中的版本并保留其余方案，不会合并到原仓库。
            </p>
            <button
              className="primary"
              disabled={!selection || !reason.trim() || busy || !writable}
              onClick={choose}
            >
              <CheckIcon />
              确认选优并验收
            </button>
            <Warning text={error} />
          </div>
        ) : (
          <p className="hint">
            {writable
              ? '所有方案均产生同基线证据并完成审查后，可以选择一版验收。'
              : '等待项目所有者选定方案。'}
          </p>
        ))}
    </div>
  )
}

export function Collab({ s, close, open, initialId }: Props) {
  const { network, lobby } = useStudio()
  const [data, store] = useState<Collaboration>()
  const [error, warn] = useState('')
  const [revision, reload] = useState(0)
  const [id, select] = useState(initialId)
  const [tab, show] = useState<number>()
  const [seed, seedPlan] = useState<Suggested>()
  useEffect(() => {
    let active = true
    void client.get<Collaboration>('/collab').then(
      (result) => {
        if (active) {
          store(result)
          warn('')
        }
      },
      (e) => {
        if (active) warn(e instanceof Error ? e.message : '暂时无法读取团队协作。')
      },
    )
    return () => {
      active = false
    }
  }, [s.workspace.id, s.cursor, revision, network])
  const isOwner = !lobby?.account
  const viewer = lobby?.account?.role === 'viewer'
  const writable =
    !viewer && !lobby?.readOnly && s.workspace.status !== 'archived' && network === 'online' && !error
  const tasks = s.tasks.filter((t) => !t.general)
  const task = tasks.find((t) => t.id === (id ?? data?.plans[0]?.taskId)) ?? tasks[0]
  const groups = data?.plans.filter((p) => p.taskId === task?.id) ?? []
  const current = tab ?? (groups.length ? 2 : isOwner ? 0 : 1)
  const ready = useDetail(current === 1 ? task?.id : undefined)
  const thread = (target: string) => {
    select(target)
    show(1)
    seedPlan(undefined)
  }
  const parent = data?.parts.find((p) => p.taskId === task?.id)?.planId
  const source = data?.plans.find((p) => p.id === parent)
  return (
    <Modal title="团队协作" close={close} wide>
      <section className="coop pad stack">
        {error && (
          <>
            <Warning text={error} />
            <button className="link" onClick={() => reload(revision + 1)}>
              重试
            </button>
          </>
        )}
        {!data ? (
          !error && <p>正在读取协作记录…</p>
        ) : !task ? (
          <p>这里可为研发工单安排协作。通用任务请在工单详情查看分工。</p>
        ) : (
          <>
            <div className="coop-context">
              <label>
                目标工单
                <select
                  value={task.id}
                  onChange={(e) => {
                    select(e.target.value)
                    show(undefined)
                    seedPlan(undefined)
                  }}
                >
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <button onClick={() => open(task.id)} className="link">
                工单详情
                <ArrowRightIcon />
              </button>
            </div>
            <div className="coop-row">
              <small>当前负责人 · {owner(s, task.employeeId)}</small>
              <Badge s={s} task={task} />
              {source && (
                <button
                  className="link"
                  onClick={() => {
                    select(source.taskId)
                    show(2)
                  }}
                >
                  返回执行组
                </button>
              )}
            </div>
            <div className="coop-tabs">
              {tabs.map(
                ({ name, Icon }, i) =>
                  (i !== 0 || isOwner) && (
                    <button
                      key={name}
                      aria-pressed={current === i}
                      onClick={() => {
                        select(task.id)
                        show(i)
                      }}
                    >
                      <Icon />
                      {name}
                    </button>
                  ),
              )}
            </div>
            {current === 0 && isOwner ? (
              <Planner
                key={task.id}
                seed={seed}
                task={task}
                s={s}
                writable={writable}
                complete={() => {
                  select(task.id)
                  show(2)
                  seedPlan(undefined)
                }}
              />
            ) : current === 1 && !ready ? (
              <p role="status">正在读取修订…</p>
            ) : current === 1 ? (
              <Thread
                key={task.id}
                task={task}
                s={s}
                writable={writable}
                data={data}
                open={open}
                apply={(parts) => {
                  seedPlan(parts)
                  show(0)
                }}
              />
            ) : groups.length ? (
              groups.map((plan) => (
                <Group
                  key={plan.id}
                  s={s}
                  plan={plan}
                  data={data}
                  open={open}
                  writable={writable && isOwner}
                  thread={thread}
                />
              ))
            ) : (
              <p className="hint">还没有执行组。{isOwner && '请在任务拆分中创建并行工单或同基线方案。'}</p>
            )}
          </>
        )}
      </section>
    </Modal>
  )
}
