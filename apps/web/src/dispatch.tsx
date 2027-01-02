import { PlanningComposer, type PlanningLinks } from './planning.js'
import { RequestDialog } from './request.js'
import { GeneralComposer, initialBrief } from './general.js'
import { IntegrationChooser } from './integrations.js'
import type { Approval } from '../../../packages/shared/integrations.js'
import { Dictate } from './voice.js'
import {
  projectRequirements,
  projectCaseLabel,
  type ProjectConfig,
} from '../../../packages/shared/project.js'
import { providerLabel, skillLabel, mcpLabel } from '../../../packages/shared/staff.js'
import { useEffect, useRef, useState } from 'react'
import { ArrowRightIcon, PaperPlaneTiltIcon, GitBranchIcon, BugBeetleIcon } from '@phosphor-icons/react'
import {
  type Snapshot,
  type Lobby,
  type Task,
  type Method,
  sampleDetails,
  sampleTitle,
} from '../../../packages/shared/index.js'
import { client, useAction, useHistory, useStudio } from './client.js'
import { Warning, Modal, Avatar } from './ui.js'
import type { SceneDefect } from './scene/bugs.js'
import { MemoryPicker, type Reference } from './notes.js'
import { AttachHint } from './offices.js'

type Context = { s: Snapshot; lobby: Lobby; close: () => void }
export type TaskProps = Context & { t: Task; evidence?: SceneDefect }
function TeamPick({ s, id, pick }: { s: Snapshot; id: string; pick: (id: string) => void }) {
  return (
    <fieldset>
      <legend>交给谁处理</legend>
      <div className="team-pick">
        {s.employees.map((p) => (
          <button
            key={p.id}
            type="button"
            className={id === p.id ? 'selected' : ''}
            aria-pressed={id === p.id}
            onClick={() => pick(p.id)}
          >
            <Avatar p={p} size={33} />
            {p.name}
          </button>
        ))}
      </div>
    </fieldset>
  )
}
export function NewTask({
  s,
  close,
  employee,
  lobby,
  open,
  openGoal,
  compactStart = false,
}: Context & PlanningLinks & { employee?: string; compactStart?: boolean }) {
  const canAssemble =
    !!s.space?.dynamic && !lobby.account && !lobby.readOnly && s.workspace.status !== 'archived'
  const [assembling, assemble] = useState((!employee && !!s.initialRequest) || !s.employees.length)
  const [quick, setQuick] = useState(compactStart)
  const [mode, switchMode] = useState<'development' | 'general' | 'planning'>('development')
  const [brief, setBrief] = useState(initialBrief)
  const allowGeneral = lobby.generalEnabled && !lobby.account && !lobby.readOnly
  const [person, setPerson] = useState(employee ?? s.employees[0]?.id ?? '')
  const { network } = useStudio()
  const [title, setTitle] = useState(''),
    [details, setDetails] = useState('')
  const work = useAction()
  const { act, busy, error } = work
  const selected = s.employees.find((p) => p.id === person)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const canSave =
    network === 'online' && !busy && !lobby.readOnly && s.workspace.status !== 'archived' && !!selected
  const summary = details
    .trim()
    .split(/\r?\n/)[0]
    .slice(0, 140)
    .replace(/[\uD800-\uDBFF]$/, '')
  const save = (name: string) => {
    if (!canSave || !name.trim()) return
    void act(async () => {
      const id = await client.command('/tasks', {
        employeeId: person,
        title: name.trim(),
        details: details.trim() || undefined,
      })
      if (active.current) open(id)
    })
  }
  if (canAssemble && (assembling || !s.employees.length))
    return (
      <RequestDialog
        s={s}
        lobby={lobby}
        close={close}
        open={open}
        openGoal={openGoal}
        initialText={details || title}
        direct={s.employees.length ? () => assemble(false) : undefined}
      />
    )
  if (!s.employees.length)
    return (
      <Modal title="新建工单" close={close}>
        <p className="pad">项目还没有成员。请联系所有者组队后再创建工单。</p>
      </Modal>
    )
  const teamButton = canAssemble && (
    <button type="button" className="link" disabled={busy} onClick={() => assemble(true)}>
      {s.initialRequest ? '继续编辑需求' : '按需组队'}
    </button>
  )
  if (quick)
    return (
      <Modal title="新任务" close={close}>
        <form
          className="quick-brief"
          onSubmit={(e) => {
            e.preventDefault()
            save(summary)
          }}
        >
          <textarea
            readOnly={busy}
            aria-label="任务描述"
            placeholder="描述要完成的事，以及你希望看到的结果…"
            rows={3}
            required
            maxLength={6000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
          />
          <div className="brief-actions">
            <label>
              {selected && <Avatar p={selected} size={28} />}
              <select
                aria-label="负责人"
                disabled={busy}
                value={selected?.id ?? ''}
                onChange={(e) => setPerson(e.target.value)}
              >
                {!selected && (
                  <option value="" disabled>
                    重选负责人
                  </option>
                )}
                {s.employees.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() => {
                setTitle(summary)
                setQuick(false)
              }}
            >
              详细设置
            </button>
            <button className="primary" disabled={!canSave || !summary}>
              保存草稿
              <ArrowRightIcon />
            </button>
          </div>
          <small>首行作为工单标题，保存后再确认派发。</small>
          {teamButton}
          {!selected && <Warning text="原负责人已离开团队，请重新选择。" />}
          <Warning text={error} />
          {network !== 'online' && <Warning text="等待重新同步后再保存草稿。" />}
        </form>
      </Modal>
    )
  return (
    <Modal title="新建工单" close={close}>
      <div className="pad stack">
        {allowGeneral && (
          <div className="segmented" role="group" aria-label="任务类型">
            {lobby.planningEnabled && (
              <button
                disabled={busy}
                aria-pressed={mode === 'planning'}
                onClick={() => {
                  work.clear()
                  switchMode('planning')
                }}
              >
                智能规划
              </button>
            )}
            <button
              disabled={busy}
              aria-pressed={mode === 'development'}
              onClick={() => {
                work.clear()
                switchMode('development')
              }}
            >
              研发工单
            </button>
            <button
              disabled={busy}
              aria-pressed={mode === 'general'}
              onClick={() => {
                work.clear()
                switchMode('general')
              }}
            >
              通用任务
            </button>
          </div>
        )}
        {allowGeneral && lobby.planningEnabled && (
          <PlanningComposer
            active={mode === 'planning'}
            s={s}
            lobby={lobby}
            open={open}
            openGoal={openGoal}
            work={work}
          />
        )}
        {allowGeneral && mode === 'planning' ? null : allowGeneral && mode === 'general' ? (
          <GeneralComposer s={s} brief={brief} edit={setBrief} open={open} work={work} />
        ) : (
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault()
              save(title)
            }}
          >
            <fieldset className="stack draft-fields" disabled={busy}>
              <label>
                任务标题
                <input
                  required
                  maxLength={140}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="这次想解决什么问题？"
                />
              </label>
              <label>
                任务说明
                <textarea
                  rows={5}
                  maxLength={6000}
                  value={details}
                  onChange={(e) => setDetails(e.target.value)}
                  placeholder="描述预期效果、涉及的文件和验收条件。"
                />
              </label>
              <Dictate append={(text) => setDetails((v) => (v + text).slice(0, 6000))} />
              {s.roots.some((d) => d.sample) && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setTitle(sampleTitle)
                    setDetails(sampleDetails)
                  }}
                >
                  <BugBeetleIcon />
                  填入商品页演练任务
                </button>
              )}
              <TeamPick s={s} id={person} pick={setPerson} />
              {!selected && <Warning text="原负责人已离开团队，请重新选择。" />}
            </fieldset>
            <p className="sub">先保存草稿，确认仓库和执行权限后再派发。</p>
            {teamButton}
            <Warning text={error} />
            {network !== 'online' && <Warning text="等待重新同步后再保存草稿。" />}
            <button className="primary" disabled={!canSave || !title.trim()}>
              保存草稿
              <ArrowRightIcon />
            </button>
          </form>
        )}
      </div>
    </Modal>
  )
}
type Target = { project?: ProjectConfig; id: string; base: string; dirty: boolean; message?: string }
export function Dispatch({ s, t, lobby, sent }: TaskProps & { sent: () => void }) {
  const { network } = useStudio()
  const prev = s.revisions.find((v) => v.id === t.currentRevisionId)
  const source = s.runs.find((r) => r.id === prev?.sourceRunId)
  const practice = t.title === sampleTitle || source?.mode === 'sample'
  const chosen =
    s.roots.find((d) => !source && !practice && d.available && d.isPrimary) ??
    s.roots.find((d) =>
      source ? d.id === source.rootId : d.available && (practice ? d.sample : !d.sample),
    ) ??
    s.roots.find((d) => d.available) ??
    s.roots[0]
  const [rootId, setRoot] = useState(chosen?.id),
    [person, setPerson] = useState(t.employeeId)
  const [target, setTarget] = useState<Target>()
  const [mode, setMode] = useState<Method>(
    source?.mode === 'write' ? 'write' : practice && chosen?.sample ? 'sample' : 'read',
  )
  const [parents, pickParents] = useState<string[]>([])
  const eligible =
    lobby.storage === 'layerfs' && !source && mode !== 'sample'
      ? s.revisions.filter(
          (r) =>
            r.checkpointId &&
            s.runs.some(
              (run) => run.id === r.sourceRunId && run.rootId === rootId && run.status === 'completed',
            ),
        )
      : []
  const selected = eligible.filter((r) => parents.includes(r.id))
  const [rebase, switchBase] = useState(false)
  const [approval, approve] = useState<Approval>()
  const compareInputs = selected[0]?.baseCommit
  const needsReview = parents.length > 1 || rebase
  const comparison = rebase
    ? target?.base
    : (selected[0]?.baseCommit ??
      (lobby.storage === 'layerfs' ? prev?.baseCommit : undefined) ??
      target?.base)
  const [instruction, setInstruction] = useState('')
  const [fix, setFix] = useState(true)
  const [refs, selectRefs] = useState<Reference[]>([])
  const profile = s.staff?.find((p) => p.id === person)
  const provider = profile?.provider ?? 'codex',
    label = providerLabel[provider]
  const canModel = lobby.providers?.includes(provider) ?? (provider === 'codex' && lobby.codex)
  const [resume, restore] = useState(false)
  const [inherit, carry] = useState(true),
    [recall, remember] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const { act, error, busy } = useAction()
  const root = s.roots.find((d) => d.id === rootId)
  const writing = mode !== 'read'
  const loading = useHistory(lobby.storage === 'layerfs' && !source && !root?.sample && mode !== 'sample')
  useEffect(() => {
    setTarget(undefined)
    setConfirmed(false)
    let cancelled = false
    if (network === 'online' && root?.available)
      void client.inspect(root.id).then(
        (info) => {
          if (!cancelled) setTarget({ id: root.id, ...info })
        },
        (e) => {
          if (!cancelled) setTarget({ id: root.id, base: '', dirty: false, message: e.message })
        },
      )
    return () => {
      cancelled = true
    }
  }, [root?.id, root?.available, network])
  useEffect(() => {
    setConfirmed(false)
    remember(false)
    restore(false)
  }, [person, profile?.version, mode, rootId, parents])
  useEffect(() => {
    pickParents([])
  }, [mode, rootId])
  useEffect(() => {
    switchBase(false)
    approve(undefined)
  }, [parents, target?.base])
  useEffect(() => {
    setConfirmed(false)
  }, [approval, rebase])
  const refsValid = refs.every((r) => s.notes.some((n) => n.id === r.id && n.version === r.version))
  const ready =
    network === 'online' &&
    !loading &&
    (mode === 'sample' || refsValid) &&
    !!root?.available &&
    target?.id === rootId &&
    !!target?.base &&
    (!resume || !parents.length) &&
    parents.length <= 4 &&
    selected.length === parents.length &&
    selected.every((r) => r.baseCommit === compareInputs) &&
    (!needsReview || (!!approval && approval.rebase === rebase)) &&
    (mode === 'write' || parents.length < 2) &&
    (!prev || prev.baseCommit === comparison) &&
    (mode === 'sample' ||
      (canModel && confirmed && (!writing || profile?.tools.includes('write') !== false))) &&
    (!writing || root.accessMode === 'write')
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        if (!ready) return
        void act(async () => {
          await client.command('/tasks/' + t.id + '/runs', {
            expectedVersion: t.version,
            employeeId: person,
            rootId,
            expectedBase: comparison,
            integration: needsReview ? approval : undefined,
            inputRevisionIds: parents.length ? parents : undefined,
            projectVersion: writing ? target!.project?.version : undefined,
            mode,
            ...(mode === 'sample'
              ? {}
              : { inherit: inherit && !resume, resume, recall, profileVersion: profile?.version }),
            notes: mode === 'sample' ? undefined : refs,
            confirmModel: mode !== 'sample' && confirmed,
            confirmWrite: writing,
            sampleFix: mode === 'sample' ? fix : undefined,
            instruction: instruction.trim() || undefined,
          })
          sent()
        })
      }}
    >
      <TeamPick
        s={s}
        id={person}
        pick={(id) => {
          setPerson(id)
          selectRefs([])
          setConfirmed(false)
        }}
      />
      {!s.roots.length ? (
        <AttachHint />
      ) : (
        <>
          <label>
            项目仓库
            <select
              value={rootId}
              disabled={!!source}
              onChange={(e) => {
                pickParents([])
                setRoot(e.target.value)
                setMode('read')
              }}
            >
              {s.roots.map((r) => (
                <option value={r.id} key={r.id}>
                  {r.name} · {!r.available ? '未连接' : r.accessMode === 'write' ? '可写副本' : '只读'}
                </option>
              ))}
            </select>
          </label>
          {root?.available ? (
            <div className="base">
              <GitBranchIcon />
              {target?.base
                ? '基线 ' +
                  target.base.slice(0, 10) +
                  (lobby.storage === 'layerfs'
                    ? ' · 独立版本'
                    : target.dirty
                      ? ' · 不包含未提交的改动'
                      : ' · 干净的提交')
                : '正在检查仓库…'}
            </div>
          ) : (
            <AttachHint />
          )}
          {target?.message && <Warning text={target.message} />}
          {loading && <p role="status">正在读取历史检查点…</p>}
          {!loading && !!eligible.length && !root?.sample && (
            <label>
              输入检查点 · 留空从主版本开始{mode === 'write' ? '，同基线可选最多四份' : ''}
              <select
                multiple
                size={Math.min(5, eligible.length + 1)}
                value={parents}
                onChange={(e) => pickParents(Array.from(e.target.selectedOptions, (o) => o.value))}
              >
                {eligible.map((r) => (
                  <option key={r.id} value={r.id}>
                    {s.tasks.find((item) => item.id === r.taskId)?.title} · {r.checkpointId!.slice(0, 12)}
                  </option>
                ))}
              </select>
              {!!parents.length && (
                <button className="link" type="button" onClick={() => pickParents([])}>
                  清空选择
                </button>
              )}
            </label>
          )}
          {parents.length > 4 ||
          parents.length !== selected.length ||
          selected.some((r) => r.baseCommit !== compareInputs) ||
          (mode !== 'write' && parents.length > 1) ? (
            <Warning text="只读可选一份检查点，写入最多可选四份同基线检查点。" />
          ) : null}
          {mode === 'write' &&
            !!compareInputs &&
            !!target?.base &&
            selected.length === parents.length &&
            parents.length <= 4 &&
            selected.every((r) => r.baseCommit === compareInputs) && (
              <>
                {compareInputs !== target.base && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={rebase}
                      onChange={(e) => {
                        approve(undefined)
                        switchBase(e.target.checked)
                      }}
                    />
                    重新集成到当前主版本 {target.base.slice(0, 12)}
                  </label>
                )}
                {needsReview && (
                  <IntegrationChooser
                    key={JSON.stringify([rootId, parents, rebase, target.base])}
                    rootId={rootId}
                    parents={parents}
                    rebase={rebase}
                    target={comparison!}
                    change={approve}
                  />
                )}
              </>
            )}
          {lobby.storage === 'layerfs' && target?.base && comparison !== target.base && (
            <Warning text="你选择了历史基线，可独立验证和下载。需要重新集成到当前主版本后才能发布。" />
          )}
          {lobby.storage !== 'layerfs' && prev && target?.base && target.base !== prev.baseCommit && (
            <Warning text="基线已更新。请根据新提交另建工单。" />
          )}
          <fieldset>
            <legend>执行方式</legend>
            <div className="segmented">
              {practice && root?.sample && (
                <button type="button" aria-pressed={mode === 'sample'} onClick={() => setMode('sample')}>
                  本地演练
                </button>
              )}
              {!source && (
                <button
                  type="button"
                  aria-pressed={mode === 'read'}
                  onClick={() => {
                    setMode('read')
                    setConfirmed(false)
                  }}
                >
                  {label} 只读
                </button>
              )}
              {root?.accessMode === 'write' && (
                <button
                  type="button"
                  aria-pressed={mode === 'write'}
                  onClick={() => {
                    setMode('write')
                    setConfirmed(false)
                  }}
                >
                  {label} 修改
                </button>
              )}
            </div>
          </fieldset>
          {mode === 'sample' ? (
            <>
              <p className="hint">
                在松林商品页的独立副本上应用预设补丁，用浏览器实测桌面和手机两个尺寸。不会调用模型或修改原仓库。
              </p>
              <label className="check">
                <input type="checkbox" checked={!fix} onChange={(e) => setFix(!e.target.checked)} />
                先试一版不完整的修复，体验发现问题和返工
              </label>
            </>
          ) : (
            <>
              {!refsValid && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    selectRefs([])
                    setConfirmed(false)
                  }}
                >
                  所选记忆已变动，清除后重新选择
                </button>
              )}
              <MemoryPicker
                s={s}
                refs={refs}
                employee={person}
                select={(refs) => {
                  selectRefs(refs)
                  setConfirmed(false)
                }}
              />
              <label>
                补充要求
                <textarea
                  rows={3}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  maxLength={6000}
                  placeholder="需要员工特别注意的事项（可选）"
                />
              </label>
              <div className="box stack tight">
                <strong>
                  {label} · {profile?.model || '默认模型'}
                </strong>
                {profile && profile.skills.length > 0 && (
                  <span className="sub">技能　{profile.skills.map((x) => skillLabel[x]).join('、')}</span>
                )}
                {profile && profile.mcp.length > 0 && (
                  <span className="sub">
                    附带只读 MCP 数据　{profile.mcp.map((x) => mcpLabel[x]).join('、')}
                  </span>
                )}
                {!parents.length &&
                  provider === 'codex' &&
                  s.runs.some(
                    (r) =>
                      r.taskId === t.id &&
                      r.rootId === rootId &&
                      r.employeeId === person &&
                      r.mode === mode &&
                      r.status === 'completed',
                  ) && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={resume}
                        onChange={(e) => {
                          restore(e.target.checked)
                          setConfirmed(false)
                        }}
                      />
                      恢复原生 Codex 对话，包含原会话中的上下文和记忆（仅限
                      {lobby.remote ? '服务器' : '本机'}同一基线）
                    </label>
                  )}
                {!resume &&
                  s.runs.some(
                    (r) => r.taskId === t.id && r.employeeId === person && r.status === 'completed',
                  ) && (
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={inherit}
                        onChange={(e) => {
                          carry(e.target.checked)
                          setConfirmed(false)
                        }}
                      />
                      沿用本人在这张工单中的最近 6 轮对话
                    </label>
                  )}
                <label className="check">
                  <input
                    type="checkbox"
                    checked={recall}
                    onChange={(e) => {
                      remember(e.target.checked)
                      setConfirmed(false)
                    }}
                  />
                  检索并附带本人相关经验，最多 3 条
                </label>
                {writing && profile && !profile.tools.includes('write') && (
                  <Warning text="这位员工没有修改副本的权限。" />
                )}
              </div>
              {!canModel ? (
                <Warning
                  text={
                    lobby.remote
                      ? '服务器未启用 ' + label + '，请联系管理员。'
                      : provider === 'codex'
                        ? '当前未启用 Codex。请完成本机登录后重新启动工作室。'
                        : '请安装 ' +
                          label +
                          ' 并配置 ' +
                          (provider === 'claude' ? 'ANTHROPIC_API_KEY' : 'GEMINI_API_KEY') +
                          ' 后重新启动。'
                  }
                />
              ) : (
                <>
                  <p className="hint">
                    {writing
                      ? (lobby.storage === 'layerfs'
                          ? '本次仅写入独立分支。验收后可下载源码或单独确认发布。'
                          : '仅允许修改所选仓库的独立副本。验收后可导出补丁。') +
                        (root?.sample
                          ? '包含两种宽度的浏览器检查。'
                          : target?.project
                            ? '会先验证原始基线，再对重建副本执行以下检查。' +
                              projectRequirements(target.project).map(projectCaseLabel).join('、') +
                              '。' +
                              (target.project.build || target.project.test
                                ? 'npm 运行项目自带的脚本，验收时请复核脚本和测试范围。'
                                : '') +
                              (target.project.renderScripts ? '浏览器会运行本地页面脚本。' : '') +
                              (target.project.npmLockDigest ? '容器会使用锁定的 npm 缓存依赖。' : '')
                            : lobby.storage === 'layerfs'
                              ? '只核对版本完整性，功能需人工检查。'
                              : '仅自动验证补丁重建，功能需人工检查。')
                      : '只读分析选定提交的副本，不交付代码。'}{' '}
                    请求会将任务和相关代码发送给模型。限已信任的项目，工具仍可能读取
                    {lobby.remote ? '服务器' : '本机'}其他文件。
                  </p>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    允许一次 {label} 任务，使用{lobby.remote ? '服务器' : '本机'}账号额度，不自动重试
                  </label>
                </>
              )}
            </>
          )}
        </>
      )}
      {s.workspace.status !== 'active' && <Warning text="当前办公室暂停派单。" />}
      <Warning text={error} />
      <button className="primary" disabled={!ready || busy || s.workspace.status !== 'active'}>
        <PaperPlaneTiltIcon />
        {mode === 'sample' ? '确认演练' : writing ? '确认修改副本' : '确认只读派单'}
      </button>
    </form>
  )
}
