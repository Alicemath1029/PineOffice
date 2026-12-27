import { useEffect, useState } from 'react'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  PaperPlaneTiltIcon,
  GitBranchIcon,
  BugBeetleIcon,
} from '@phosphor-icons/react'
import {
  type Snapshot,
  type Lobby,
  type Task,
  type Method,
  sampleDetails,
  sampleTitle,
} from '../../../packages/shared/index.js'
import { client, useAction } from './client.js'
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
  open,
}: Context & { employee?: string; open: (id: string) => void }) {
  const [person, setPerson] = useState(employee ?? s.employees[0].id)
  const [title, setTitle] = useState(''),
    [details, setDetails] = useState('')
  const { act, busy, error } = useAction()
  return (
    <Modal title="新建工单" close={close}>
      <form
        className="pad stack"
        onSubmit={(e) => {
          e.preventDefault()
          void act(async () => {
            const id = await client.command('/tasks', {
              employeeId: person,
              title: title.trim(),
              details: details.trim() || undefined,
            })
            open(id)
          })
        }}
      >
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
        <p className="sub">先保存工单，确认仓库和执行权限后再派发。</p>
        <Warning text={error} />
        <button className="primary" disabled={busy || !title.trim()}>
          保存工单
          <ArrowRightIcon />
        </button>
      </form>
    </Modal>
  )
}
type Target = { id: string; base: string; dirty: boolean; message?: string }
export function Dispatch({ s, t, lobby, back, sent }: TaskProps & { back?: () => void; sent: () => void }) {
  const prev = s.revisions.find((v) => v.id === t.currentRevisionId)
  const source = s.runs.find((r) => r.id === prev?.sourceRunId)
  const practice = t.title === sampleTitle || source?.mode === 'sample'
  const chosen =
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
  const [instruction, setInstruction] = useState('')
  const [fix, setFix] = useState(true)
  const [refs, selectRefs] = useState<Reference[]>([])
  const [confirmed, setConfirmed] = useState(false)
  const { act, error, busy } = useAction()
  const root = s.roots.find((d) => d.id === rootId)
  const writing = mode !== 'read'
  useEffect(() => {
    setTarget(undefined)
    setConfirmed(false)
    let cancelled = false
    if (root?.available)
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
  }, [root?.id, root?.available])
  const refsValid = refs.every((r) => s.notes.some((n) => n.id === r.id && n.version === r.version))
  const ready =
    (mode === 'sample' || refsValid) &&
    !!root?.available &&
    target?.id === rootId &&
    !!target?.base &&
    (!prev || prev.baseCommit === target.base) &&
    (mode === 'sample' || (lobby.codex && confirmed)) &&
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
            expectedBase: target!.base,
            mode,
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
      {back && (
        <button type="button" className="link" onClick={back}>
          <ArrowLeftIcon />
          工单详情
        </button>
      )}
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
                  (target.dirty ? ' · 不包含未提交的改动' : ' · 干净的提交')
                : '正在检查仓库…'}
            </div>
          ) : (
            <AttachHint />
          )}
          {target?.message && <Warning text={target.message} />}
          {prev && target?.base && target.base !== prev.baseCommit && (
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
                  Codex 只读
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
                  Codex 修改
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
              {!lobby.codex ? (
                <Warning text="当前未启用 Codex。请完成本机登录后重新启动工作室。" />
              ) : (
                <>
                  <p className="hint">
                    {writing
                      ? '仅允许修改所选仓库的独立副本。验收后可导出补丁。' +
                        (root?.sample
                          ? '包含两种宽度的浏览器检查。'
                          : '仅自动验证补丁重建，功能需人工检查。')
                      : '只读分析选定提交的副本，不交付代码。'}{' '}
                    请求会将任务和相关代码发送给模型。限已信任的项目，工具仍可能读取本机其他文件。
                  </p>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    允许一次 Codex 任务，使用本机账号额度，不自动重试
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
