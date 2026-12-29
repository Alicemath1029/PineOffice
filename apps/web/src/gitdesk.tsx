import { useEffect, useRef, useState } from 'react'
import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckCircleIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  TrashIcon,
} from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import {
  actionText,
  gitIntent,
  type GitApproval,
  type GitBranch,
  type GitConflict,
  type GitEntry,
  type GitIntent,
  type GitPlan,
  type GitResolution,
  type GitState,
} from '../../../packages/shared/integration.js'
import { client, useAction } from './client.js'
import { Modal, Warning, Empty, prettyTime } from './ui.js'
import './gitdesk.css'

type Props = { s: Snapshot; close: () => void; initialTaskId?: string }
type Mode = GitIntent['kind']
const tools = {
  branch: GitBranchIcon,
  commit: GitCommitIcon,
  merge: GitMergeIcon,
  pull: GitPullRequestIcon,
}
const short = (oid: string) => oid.slice(0, 8)
function accepted(s: Snapshot) {
  return s.tasks.flatMap((task) => {
    if (task.status !== 'accepted' || !task.currentRevisionId) return []
    const revision = s.revisions.find((v) => v.id === task.currentRevisionId)
    const rootId = s.runs.find((r) => r.id === revision?.sourceRunId)?.rootId
    return revision && rootId ? [{ task, revision, rootId }] : []
  })
}
export function GitDesk({ s, close, initialTaskId }: Props) {
  const roots = s.roots.filter((item) => item.accessMode === 'write' && item.available)
  const preferred = accepted(s).find((d) => d.task.id === initialTaskId)?.rootId
  const [id, select] = useState(preferred ?? roots.find((item) => item.isPrimary)?.id)
  const root = roots.find((item) => item.id === id) ?? roots[0]
  const [locked, lock] = useState(false)
  return (
    <Modal
      title="Git 管理"
      wide
      close={() => {
        if (!locked) close()
      }}
    >
      {!root ? (
        <Empty>请先在仓库管理中连接一个允许修改的本地 Git 仓库。</Empty>
      ) : (
        <div className="gd">
          <div className="gd-root">
            <FolderOpenIcon weight="duotone" />
            <select
              aria-label="Git 仓库"
              disabled={locked}
              value={root.id}
              onChange={(e) => select(e.target.value)}
            >
              {roots.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.isPrimary ? ' · 主仓库' : ''}
                </option>
              ))}
            </select>
            <span>本机拥有者</span>
          </div>
          <Repository
            key={s.workspace.id + ':' + root.id}
            s={s}
            rootId={root.id}
            initialTaskId={initialTaskId}
            lock={lock}
          />
        </div>
      )}
    </Modal>
  )
}

function Repository({
  s,
  rootId,
  initialTaskId,
  lock,
}: {
  s: Snapshot
  rootId: string
  initialTaskId?: string
  lock: (value: boolean) => void
}) {
  const [repo, show] = useState<GitState>(),
    [version, refresh] = useState(0),
    [loading, setLoading] = useState(true)
  const [error, setError] = useState(''),
    [done, finish] = useState<GitEntry>()
  const path = '/git/' + rootId
  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void client
      .get<GitState>(path)
      .then(
        (info) => {
          if (active) show(info)
        },
        (e: Error) => {
          if (active) {
            show(undefined)
            setError(e.message)
          }
        },
      )
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [path, version])
  const retry = () => {
    finish(undefined)
    refresh((v) => v + 1)
  }
  const complete = (entry: GitEntry) => {
    finish(entry)
    refresh((v) => v + 1)
  }
  return (
    <>
      {done && (
        <div role="status" className="gd-result">
          <CheckCircleIcon weight="fill" />
          <span>
            {actionText[done.kind]}
            {done.state === 'completed' ? '完成' : '结果待核对'} · <strong>{done.branch}</strong>
          </span>
          {done.url && (
            <a href={done.url} rel="noopener noreferrer" target="_blank">
              查看 PR <ArrowUpRightIcon />
            </a>
          )}
        </div>
      )}
      {loading ? (
        <p className="pad sub" role="status">
          正在核对本地分支和工作区…
        </p>
      ) : !repo ? (
        <div className="pad stack">
          <Warning text={error} />
          <button className="secondary" onClick={retry}>
            重新读取
          </button>
        </div>
      ) : (
        <Workspace
          key={version}
          repo={repo}
          rootId={rootId}
          s={s}
          preferred={version === 0 ? initialTaskId : undefined}
          path={path}
          retry={retry}
          complete={complete}
          lock={lock}
          selected={done?.branch}
        />
      )}
    </>
  )
}

function Workspace({
  repo,
  rootId,
  s,
  preferred,
  path,
  retry,
  complete,
  lock,
  selected,
}: {
  repo: GitState
  rootId: string
  s: Snapshot
  preferred?: string
  path: string
  retry: () => void
  complete: (entry: GitEntry) => void
  lock: (v: boolean) => void
  selected?: string
}) {
  const action = useAction()
  const deliveries = accepted(s).filter((item) => item.rootId === rootId)
  const initial = deliveries.find((d) => d.task.id === preferred)
  const [mode, setMode] = useState<Mode>(initial ? 'commit' : 'branch')
  const current = repo.branches.find((x) => x.current)
  const [source, setSource] = useState(selected ?? current?.name ?? '')
  const active = repo.branches.find((x) => x.name === source) ?? current ?? repo.branches[0]
  const [query, filter] = useState('')
  const visible = repo.branches.filter((b) => b.name.toLowerCase().includes(query.toLowerCase()))
  const [review, setReview] = useState<{ plan: GitPlan; input: GitIntent }>()
  const blocked =
    s.workspace.status === 'archived'
      ? '归档办公室仅可查看记录。'
      : repo.dirty
        ? '本地有未提交改动。请在本机整理工作树和暂存区后刷新。'
        : ''
  function select(name: string) {
    setSource(name)
    action.clear()
    if (mode === 'delete') setMode('branch')
  }
  function switchMode(next: Mode) {
    action.clear()
    setMode(next)
    if ((next === 'pull' && !active?.delivery) || (next === 'merge' && active?.current)) {
      const from = repo.branches.find((x) => x.delivery) ?? repo.branches.find((x) => !x.current)
      if (from) setSource(from.name)
    }
  }
  function preflight(input: GitIntent) {
    void action.act(async () => {
      const plan = await client.post<GitPlan>(path + '/plan', input, 90000)
      setReview({ plan, input })
    })
  }
  function submit(body: GitApproval) {
    void action.act(async () => {
      lock(true)
      try {
        complete(await client.post<GitEntry>(path + '/apply', body, 240000))
      } finally {
        lock(false)
      }
    })
  }
  return (
    <>
      {review && (
        <Review
          {...review}
          busy={action.busy}
          error={action.error}
          submit={submit}
          retry={retry}
          cancel={() => {
            setReview(undefined)
            action.clear()
          }}
        />
      )}
      <div hidden={!!review}>
        <div className="gd-body">
          <aside className="gd-aside" aria-label="本地 Git 分支">
            <div className="gd-split">
              <strong>
                本地分支 <small>{repo.branches.length}</small>
              </strong>
              <button className="icon" aria-label="刷新 Git 状态" onClick={retry} disabled={action.busy}>
                <ArrowClockwiseIcon />
              </button>
            </div>
            {repo.branches.length > 6 && (
              <input
                className="gd-search"
                type="search"
                aria-label="筛选分支"
                placeholder="按名称筛选"
                value={query}
                onChange={(e) => filter(e.target.value)}
              />
            )}
            <div className="gd-branches">
              {visible.slice(0, 100).map((b) => (
                <button
                  key={b.name}
                  disabled={action.busy}
                  aria-pressed={active?.name === b.name}
                  onClick={() => select(b.name)}
                >
                  <GitBranchIcon weight={b.current ? 'bold' : 'regular'} />
                  <span>
                    <strong title={b.name}>{b.name}</strong>
                    <small>
                      <code>{short(b.oid)}</code>
                      {b.current ? '当前' : b.checkedOut ? '使用中' : b.delivery ? '已交付' : ''}
                    </small>
                  </span>
                </button>
              ))}
              {!visible.length && <small>没有匹配的本地分支</small>}
              {visible.length > 100 && <small>已显示前 100 项，请筛选。</small>}
            </div>
            <div className="gd-state">
              <span className={repo.dirty ? 'gd-dirty' : ''} />
              {repo.dirty ? '有本地改动' : '工作区干净'} <code>{short(repo.base)}</code>
            </div>
          </aside>
          <div className="gd-main stack">
            <div className="gd-tools">
              {Object.entries(tools).map(([key, Icon]) => (
                <button
                  key={key}
                  aria-pressed={mode === key}
                  disabled={action.busy}
                  onClick={() => switchMode(key as Mode)}
                >
                  <Icon weight="duotone" />
                  {actionText[key as Mode]}
                </button>
              ))}
            </div>
            <Warning text={blocked} />
            {active && mode !== 'commit' && (
              <div className="gd-split gd-selection">
                <div>
                  <small>{mode === 'delete' ? '待删除分支' : '来源分支'}</small>
                  <strong>{active.name}</strong> <code>{short(active.oid)}</code>
                </div>
                {mode === 'branch' && !active.checkedOut && (
                  <button
                    className="link gd-remove"
                    aria-label="删除分支"
                    disabled={action.busy || !!blocked}
                    onClick={() => switchMode('delete')}
                  >
                    <TrashIcon />
                    删除分支
                  </button>
                )}
              </div>
            )}
            <Editor
              key={mode + ':' + active?.name}
              active={active}
              mode={mode}
              deliveries={deliveries}
              preferred={preferred}
              repo={repo}
              disabled={!!blocked}
              error={action.error}
              busy={action.busy}
              preview={preflight}
            />
          </div>
        </div>
        <Journal entries={repo.entries} />
      </div>
    </>
  )
}

function Editor({
  active,
  mode,
  deliveries,
  preferred,
  repo,
  disabled,
  busy,
  error,
  preview,
}: {
  active?: GitBranch
  mode: Mode
  deliveries: ReturnType<typeof accepted>
  preferred?: string
  repo: GitState
  disabled: boolean
  busy: boolean
  error: string
  preview: (input: GitIntent) => void
}) {
  const initial = deliveries.find((d) => d.task.id === preferred) ?? deliveries[0]
  const [task, choose] = useState(initial?.task.id)
  const delivery = deliveries.find((d) => d.task.id === task)
  const targets = repo.branches.filter((b) => b.name !== active?.name)
  const [target, onto] = useState((targets.find((b) => b.current) ?? targets[0])?.name)
  const into = targets.find((b) => b.name === target)
  const [update, setUpdate] = useState(false)
  const suggestion = (rev?: string) => (rev ? 'pine/delivery-' + short(rev) : '')
  const [name, setName] = useState(mode === 'commit' ? suggestion(initial?.revision.id) : '')
  const [title, setTitle] = useState(
    mode === 'commit' ? (initial?.task.title ?? '') : mode === 'merge' ? '合并 ' + active?.name : '',
  )
  const [body, setBody] = useState('')
  const output = mode === 'merge' && update ? target : name.trim()
  const source = active?.name
  const [invalid, setInvalid] = useState(false)
  const reason =
    mode === 'commit'
      ? !delivery
        ? '还没有可提交的交付。请先验收这个仓库的工单。'
        : delivery.revision.baseCommit !== repo.base
          ? '当前 HEAD 与交付基线不同，请在原基线上操作或重新派单。'
          : ''
      : !active
        ? '没有可操作的本地分支。'
        : mode === 'pull'
          ? !repo.github
            ? '未检测到 GitHub CLI。请安装 gh，执行 gh auth login 后刷新，或在本机手动推送并发起 PR。'
            : !repo.remote
              ? '请为本仓库设置唯一的 GitHub origin 地址后再刷新。'
              : !active.delivery
                ? '请先提交一份已验收交付，再从本地分支中选择它。'
                : !into
                  ? '请先在本机准备目标分支。'
                  : ''
          : mode === 'merge' && !into
            ? '请选择两个不同分支。可先从已验收的交付新建分支并提交。'
            : ''
  function previewInput() {
    const parsed = gitIntent.safeParse(
      mode === 'commit'
        ? { kind: mode, taskId: task, revisionId: delivery?.revision.id, title, branch: output }
        : mode === 'delete'
          ? { kind: mode, branch: source }
          : mode === 'pull'
            ? { kind: mode, source, target, title, body }
            : mode === 'merge'
              ? { kind: mode, source, target, branch: output, title }
              : { kind: mode, source, branch: output },
    )
    setInvalid(!parsed.success)
    if (parsed.success) preview(parsed.data)
  }
  return (
    <fieldset disabled={busy || disabled} className="stack gd-editor">
      {mode === 'commit' && delivery && (
        <>
          <label>
            已验收工单
            <select
              value={task}
              onChange={(e) => {
                const item = deliveries.find((d) => d.task.id === e.target.value)!
                choose(item.task.id)
                setName(suggestion(item.revision.id))
                setTitle(item.task.title)
              }}
            >
              {deliveries.map(({ task }) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                </option>
              ))}
            </select>
          </label>
          <p className="sub">
            从基线 <code>{short(delivery.revision.baseCommit)}</code> 重建补丁，在新分支提交{' '}
            {delivery.revision.fileCount ?? delivery.revision.files.length} 个文件。
          </p>
        </>
      )}
      {reason ? (
        <Empty>{reason}</Empty>
      ) : (
        <>
          {(mode === 'merge' || mode === 'pull') && (
            <>
              <label>
                目标分支
                <select
                  value={target}
                  onChange={(e) => {
                    onto(e.target.value)
                    setUpdate(false)
                  }}
                >
                  {targets.map((b) => (
                    <option key={b.name} value={b.name}>
                      {b.name} · {short(b.oid)}
                      {b.checkedOut ? '（使用中）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {mode === 'merge' &&
                (into?.checkedOut ? (
                  <p className="sub">目标正在工作树中使用，合并结果将保存到新分支。</p>
                ) : (
                  <label className="check">
                    <input type="checkbox" checked={update} onChange={(e) => setUpdate(e.target.checked)} />
                    直接更新空闲目标分支
                  </label>
                ))}
            </>
          )}
          {(mode === 'branch' || mode === 'commit' || (mode === 'merge' && !update)) && (
            <label>
              新分支名称
              <input
                placeholder={mode === 'merge' ? 'pine/merge-review' : 'feature/mobile-layout'}
                maxLength={128}
                spellCheck={false}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
          {(mode === 'commit' || mode === 'merge' || mode === 'pull') && (
            <label>
              {mode === 'pull' ? 'PR 标题' : '提交说明'}
              <input maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
          )}
          {mode === 'pull' && (
            <>
              <label>
                PR 正文
                <textarea
                  rows={3}
                  maxLength={4000}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                />
              </label>
              <p className="sub">GitHub · {repo.remote}。仅推送已验收的单次交付，预检期间保持离线。</p>
            </>
          )}
          {mode === 'delete' && (
            <Warning text="仅可删除已合入当前分支、且未被工作树使用的本地分支。远端分支会保留。" />
          )}
          <Warning
            text={
              invalid ? '请填写完整的分支名和说明。分支名可用文字、数字、短横线、下划线和斜线。' : error
            }
          />
          <div className="gd-split gd-actions">
            <small>保留当前分支、工作区和暂存区</small>
            <button className="primary" onClick={previewInput}>
              {busy ? '正在预检…' : '预检并核对'}
              <ArrowRightIcon />
            </button>
          </div>
        </>
      )}
    </fieldset>
  )
}

function Review({
  plan,
  input,
  busy,
  error,
  submit,
  retry,
  cancel,
}: {
  plan: GitPlan
  input: GitIntent
  busy: boolean
  error: string
  submit: (body: GitApproval) => void
  retry: () => void
  cancel: () => void
}) {
  const [typed, setTyped] = useState('')
  const [choices, setChoices] = useState<Record<number, GitResolution>>({})
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    title.current?.focus()
  }, [])
  const resolutions = Object.values(choices)
  const remaining = plan.conflicts.length - resolutions.length
  const [expired, expire] = useState(Date.now() >= plan.expires)
  useEffect(() => {
    const handle = setTimeout(() => expire(true), Math.max(0, plan.expires - Date.now()))
    return () => clearTimeout(handle)
  }, [plan.expires])
  const external = input.kind === 'pull'
  const destructive = input.kind === 'delete'
  const label = external ? '确认推送并创建 PR' : '确认' + actionText[input.kind]
  const from = input.kind === 'commit' ? '验收基线' : input.kind === 'delete' ? input.branch : input.source
  const description = external
    ? '将使用本机 gh 登录的账号向 GitHub · ' +
      plan.remote +
      ' 推送交付分支并公开给仓库可见人员。请核实变更与正文，移除敏感信息。'
    : destructive
      ? '确认后删除此本地分支。请先记录提交编号。'
      : input.kind === 'merge' && plan.branch === input.target
        ? '确认后将直接更新空闲目标分支。工作区和暂存区保持原样。'
        : '确认后将在本机新建分支。当前检出的分支、工作区和暂存区保持原样。'
  const perform = () =>
    submit({
      commandId: crypto.randomUUID(),
      ticket: plan.ticket,
      branch: plan.branch,
      confirm: true,
      resolutions,
    })
  return (
    <div className="gd-review pad stack">
      <div className="gd-split">
        <h2 tabIndex={-1} ref={title}>
          {actionText[input.kind]} · 核对操作
        </h2>
        <small>预检有效至 {prettyTime(plan.expires)}</small>
      </div>
      <div className="gd-route">
        <GitBranchIcon />
        <span>
          {from} <code>{short(plan.from)}</code>
        </span>
        {'target' in input && plan.onto && (
          <>
            <ArrowRightIcon />
            <span>
              {input.target} <code>{short(plan.onto)}</code>
            </span>
          </>
        )}
        {!external && !destructive && (
          <>
            <ArrowRightIcon />
            <strong>{plan.branch}</strong>
          </>
        )}
      </div>
      {'title' in input && (
        <div>
          <strong>{input.title}</strong>
          {external && input.body && <p className="gd-note">{input.body}</p>}
        </div>
      )}
      {plan.changed.length > 0 && (
        <details open={plan.changed.length <= 5} className="gd-changes">
          <summary>变更文件 · {plan.changed.length}</summary>
          <div>
            {plan.changed.map((name) => (
              <code key={name}>{name}</code>
            ))}
          </div>
        </details>
      )}
      {!!plan.conflicts.length && (
        <fieldset disabled={busy} className="stack tight">
          <legend>文件冲突 · {remaining ? '还需处理 ' + remaining + ' 项' : '已全部处理'}</legend>
          {plan.conflicts.map((conflict, index) => (
            <Resolve
              key={conflict.path}
              conflict={conflict}
              index={index}
              choice={choices[index]}
              choose={(choice) => setChoices((old) => ({ ...old, [index]: choice }))}
            />
          ))}
        </fieldset>
      )}
      {external || destructive ? <Warning text={description} /> : <p className="sub">{description}</p>}
      <Warning text={error || (expired ? '预检已过期，请重新预检。' : '')} />
      {error ? (
        <div className="gd-split">
          <button className="secondary" onClick={cancel}>
            返回修改
          </button>
          <button className="primary" onClick={retry}>
            刷新并核对结果
          </button>
        </div>
      ) : (
        <>
          <label>
            输入分支名 <code>{plan.branch}</code> 以确认
            <input
              aria-label="确认分支名称"
              autoComplete="off"
              spellCheck={false}
              disabled={busy || expired}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
          <div className="gd-split">
            <button className="secondary" disabled={busy} onClick={cancel}>
              返回修改
            </button>
            <button
              className={external || destructive ? 'danger' : 'primary'}
              disabled={busy || expired || typed !== plan.branch || remaining > 0}
              onClick={perform}
            >
              {busy ? '正在执行…' : label}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
function Resolve({
  conflict,
  index,
  choice,
  choose,
}: {
  conflict: GitConflict
  index: number
  choice?: GitResolution
  choose: (r: GitResolution) => void
}) {
  const [text, edit] = useState(conflict.ours.text ?? conflict.theirs.text ?? '')
  return (
    <details className="gd-conflict" open={!choice || choice.use === 'text'}>
      <summary>
        {conflict.path}{' '}
        <small>
          {choice ? { ours: '保留目标', theirs: '保留来源', text: '手动合并' }[choice.use] : '待处理'}
        </small>
      </summary>
      <div className="gd-pair">
        {(['ours', 'theirs'] as const).map((use) => {
          const item = conflict[use]
          return (
            <div key={use}>
              <button
                className="secondary"
                aria-pressed={choice?.use === use}
                onClick={() => choose({ index, use })}
              >
                {use === 'ours' ? '保留目标' : '保留来源'}
                {item.deleted ? '（删除）' : ''}
              </button>
              <pre>
                {item.deleted
                  ? '此侧已删除'
                  : item.text === null
                    ? '二进制、过大或敏感内容已隐藏'
                    : item.text || '空文件'}
              </pre>
            </div>
          )
        })}
      </div>
      {conflict.editable && (
        <>
          <button
            className="link"
            aria-pressed={choice?.use === 'text'}
            onClick={() => choose({ index, use: 'text', text })}
          >
            手动合并文本
          </button>
          {choice?.use === 'text' && (
            <textarea
              aria-label={conflict.path + ' 合并内容'}
              rows={8}
              maxLength={16000}
              value={text}
              spellCheck={false}
              onChange={(e) => {
                edit(e.target.value)
                choose({ index, use: 'text', text: e.target.value })
              }}
            />
          )}
        </>
      )}
    </details>
  )
}
function Journal({ entries }: { entries: GitEntry[] }) {
  if (!entries.length) return null
  return (
    <details className="gd-journal" open={entries[0].state !== 'completed'}>
      <summary>
        最近操作 <small>{entries.length}</small>
      </summary>
      {entries.map((entry) => (
        <div key={entry.id}>
          <GitCommitIcon />
          <time>
            {new Date(entry.createdAt).toLocaleDateString('zh-CN')} {prettyTime(entry.createdAt)}
          </time>
          <span>
            {actionText[entry.kind]} · <strong>{entry.branch}</strong>
            {entry.target && ' → ' + entry.target}
          </span>
          <code>{entry.objectId && short(entry.objectId)}</code>
          <small>
            {entry.state === 'completed' ? '已完成' : entry.state === 'failed' ? '未完成' : '结果待核对'}
          </small>
          {entry.url && (
            <a target="_blank" href={entry.url} rel="noopener noreferrer">
              打开 PR
              <ArrowUpRightIcon />
            </a>
          )}
        </div>
      ))}
    </details>
  )
}
