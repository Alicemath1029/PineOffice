import { useEffect, useRef, useState } from 'react'
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, PlusIcon, XIcon } from '@phosphor-icons/react'
import { suggestTeam, teamLimit, type TeamAssembly } from '../../../packages/shared/space.js'
import type { Lobby, Snapshot } from '../../../packages/shared/index.js'
import { generalMember, providerLabel } from '../../../packages/shared/staff.js'
import { client, useAction, useStudio } from './client.js'
import { PlanningComposer, type PlanningLinks } from './planning.js'
import { Modal, Warning } from './ui.js'
import './request.css'

type Context = { s: Snapshot; lobby: Lobby; close: () => void }
type Route = 'text' | 'mixed' | 'draft'
type Member = TeamAssembly['members'][number]

export function RequestDialog({
  s,
  lobby,
  close,
  open,
  openGoal,
  initialText,
  direct,
}: Context & PlanningLinks & { initialText: string; direct?: () => void }) {
  const { network } = useStudio()
  const work = useAction()
  const [text, edit] = useState(s.initialRequest ?? initialText)
  const [base, setBase] = useState(s.initialRequest)
  const [savingVersion, setSavingVersion] = useState<number>()
  const [preview, show] = useState<'edit' | 'syncing' | 'proposal'>('edit')
  const [plan, proceed] = useState<'mixed' | 'text'>()
  const request = text.trim()
  const saved = !!request && s.initialRequest === request
  const syncing = savingVersion === s.workspace.version
  const conflict = !saved && s.initialRequest !== base && !work.busy && !syncing
  const blocked = !request || work.busy || network !== 'online' || conflict || syncing

  // A slow acknowledgement can arrive before the next state page. Only show a
  // proposal for the persisted text and bind confirmation to that page's version.
  useEffect(() => {
    if (preview === 'syncing' && saved) show('proposal')
  }, [preview, saved])
  const save = (next: boolean) =>
    work.act(async () => {
      if (blocked) return
      if (!saved) {
        await client.command('/initial-request', { request, expectedVersion: s.workspace.version })
        setSavingVersion(s.workspace.version)
        setBase(request)
      }
      if (next) show(saved ? 'proposal' : 'syncing')
    })

  if (plan)
    return (
      <Modal title="智能规划" close={close}>
        <div className="pad stack">
          <p className="sub">
            团队已确认，尚未派发。请核对{plan === 'mixed' ? '方案范围' : '文字任务'}和验收要求。
          </p>
          <PlanningComposer
            s={s}
            lobby={lobby}
            work={work}
            open={open}
            openGoal={openGoal}
            initialBrief={{ request, route: plan, size: s.employees.length === 1 ? 1 : 0 }}
          />
        </div>
      </Modal>
    )
  if (preview === 'proposal')
    return (
      <Proposal
        s={s}
        lobby={lobby}
        request={request}
        close={close}
        open={open}
        back={() => show('edit')}
        proceed={proceed}
      />
    )
  return (
    <Modal title={s.employees.length ? '按需组队' : '第一件事，想做什么？'} close={close}>
      <form
        className="quick-brief request-brief"
        onSubmit={(e) => {
          e.preventDefault()
          void save(true)
        }}
      >
        <textarea
          required
          aria-label="项目需求"
          rows={3}
          maxLength={6000}
          value={text}
          readOnly={work.busy || syncing}
          placeholder="例如，在订单页展示退款进度，手机上也要看得清"
          onChange={(e) => {
            edit(e.target.value)
            show('edit')
            work.clear()
          }}
        />
        {conflict && (
          <div className="stack tight">
            <Warning text="需求已在另一处更新，请核对后再继续。当前输入仍在上方。" />
            <p className="description">{s.initialRequest || '已转入工单或计划'}</p>
            <button
              type="button"
              className="link"
              onClick={() => {
                setBase(s.initialRequest)
                edit(s.initialRequest ?? '')
                show('edit')
                work.clear()
              }}
            >
              载入最新需求
            </button>
          </div>
        )}
        <div className="brief-actions">
          <button type="button" className="link" disabled={blocked || saved} onClick={() => save(false)}>
            {saved ? (
              <>
                <CheckIcon />
                需求已保存
              </>
            ) : (
              '保存需求'
            )}
          </button>
          <button className="primary" disabled={blocked}>
            预览分工
            <ArrowRightIcon />
          </button>
        </div>
        <small role="status">
          {syncing
            ? '正在同步已保存的需求…'
            : saved
              ? '已保存在本项目中，可随时回来继续。'
              : '预览时会先保存需求。'}{' '}
          本地预览不调用模型。
        </small>
        {direct && (!request || saved || request === initialText.trim()) && (
          <button type="button" className="link" disabled={work.busy} onClick={direct}>
            另建工单
          </button>
        )}
        {network !== 'online' && <Warning text="等待重新同步后再保存需求。" />}
        <Warning text={work.error} />
      </form>
    </Modal>
  )
}

function Proposal({
  s,
  lobby,
  close,
  request,
  back,
  proceed,
  open,
}: Context &
  Pick<PlanningLinks, 'open'> & {
    request: string
    back: () => void
    proceed: (route: 'text' | 'mixed') => void
  }) {
  const { network } = useStudio()
  const { act, busy, error } = useAction()
  const [{ steps, planning, ...suggested }] = useState(() => suggestTeam(request, s.staff ?? s.employees))
  const [version] = useState(s.workspace.version)
  const [members, update] = useState(suggested.members)
  const [employeeId, select] = useState(suggested.employeeId ?? '')
  const repo = s.roots.some((root) => root.available && !root.sample)
  const canPlan = lobby.planningEnabled && request.length <= 1600
  const [route, choose] = useState<Route>(!canPlan ? 'draft' : planning ? 'text' : repo ? 'draft' : 'mixed')
  const names = [...s.employees, ...members].map((m) => m.name.trim())
  const provided = names.filter(Boolean)
  const duplicate = new Set(provided).size < provided.length
  const invalid = (!employeeId && !members.length) || members.some((m) => !m.name.trim() || !m.role.trim())
  const stale = version !== s.workspace.version || request !== s.initialRequest
  const blocked = stale || invalid || duplicate || busy || network !== 'online'
  const assignee = s.staff?.find((p) => p.id === employeeId)
  const provider = assignee?.provider ?? 'codex'
  const available = lobby.providers?.includes(provider)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const change = (index: number, patch: Partial<Member>) =>
    update(members.map((m, i) => (i === index ? { ...m, ...patch } : m)))
  const confirm = () =>
    act(async () => {
      if (blocked) return
      const id = await client.command('/assemble', {
        expectedVersion: version,
        request,
        members: members.map((m) => ({ name: m.name.trim(), role: m.role.trim() })),
        employeeId: employeeId || undefined,
        planning: route !== 'draft',
      })
      if (!mounted.current) return
      if (route === 'draft') open(id)
      else proceed(route)
    })
  return (
    <Modal title="预览分工" close={close}>
      <form
        className="pad stack request-team"
        onSubmit={(e) => {
          e.preventDefault()
          void confirm()
        }}
      >
        <div className="stack tight">
          <button type="button" className="link" disabled={busy} onClick={back}>
            <ArrowLeftIcon />
            返回编辑需求
          </button>
          <p className="description">{request}</p>
          <ol className="request-steps">
            {steps.map((step, i) => (
              <li key={i}>
                <strong>{step.work}</strong>
                <small>
                  {step.capability} · {step.after ? '待第 ' + step.after + ' 步完成再安排' : '本轮'}
                </small>
              </li>
            ))}
          </ol>
        </div>
        <fieldset className="stack tight" disabled={busy || stale}>
          <legend>本轮新增 {members.length} 人</legend>
          {!!s.employees.length && (
            <label>
              {route === 'draft' ? '工单负责人' : '可复用成员'}
              <select value={employeeId} onChange={(e) => select(e.target.value)}>
                {s.employees.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name} · {p.role}
                  </option>
                ))}
                <option value="" disabled={!members.length}>
                  首位新增成员
                </option>
              </select>
            </label>
          )}
          {members.map((m, i) => (
            <div className="request-member" key={i}>
              <label>
                姓名
                <input
                  required
                  value={m.name}
                  maxLength={12}
                  onChange={(e) => change(i, { name: e.target.value })}
                />
              </label>
              <label>
                岗位
                <input
                  required
                  value={m.role}
                  maxLength={18}
                  onChange={(e) => change(i, { role: e.target.value })}
                />
              </label>
              <button
                type="button"
                aria-label={'移除人选 ' + (i + 1)}
                className="icon"
                onClick={() => {
                  update(members.filter((_, k) => k !== i))
                  if (members.length === 1 && !employeeId) select(s.employees[0]?.id ?? '')
                }}
              >
                <XIcon />
              </button>
            </div>
          ))}
          {duplicate && <Warning text="项目内成员姓名不能重复。" />}
          {names.length < teamLimit && (
            <button
              type="button"
              className="link"
              onClick={() => update([...members, { name: '', role: generalMember }])}
            >
              <PlusIcon />
              添加成员
            </button>
          )}
          {!members.length && !employeeId && <small>本轮还缺一位成员。</small>}
          <label>
            确认组队后
            <select value={route} onChange={(e) => choose(e.target.value as Route)}>
              {canPlan && <option value="text">规划文字任务</option>}
              {canPlan && <option value="mixed">先出方案，再研发</option>}
              <option value="draft">保存研发工单草稿</option>
            </select>
          </label>
          {!canPlan && request.length > 1600 && (
            <small>文字规划支持最多 1600 字，请精简需求或保存研发草稿。</small>
          )}
        </fieldset>
        <div className="hint">
          <strong>本次仅确认团队{route === 'draft' && '并保存草稿'}，不访问仓库，不调用模型。</strong>
          <p>{!!members.length && '新成员默认使用 Codex。'}派发前另行核对权限和用量。</p>
          {!available && <p>{providerLabel[provider]} 执行器不可用，可在员工档案中调整。</p>}
          {!repo && route !== 'text' && <p>尚未连接仓库，可在开始研发前补充。</p>}
        </div>
        {stale && !busy && <Warning text="项目已更新，请返回重新预览。" />}
        {network !== 'online' && <Warning text="等待重新同步后再确认组队。" />}
        <Warning text={error} />
        <button className="primary" disabled={blocked}>
          确认组队
          <ArrowRightIcon />
        </button>
      </form>
    </Modal>
  )
}
