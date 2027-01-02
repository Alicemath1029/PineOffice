import { useEffect, useState } from 'react'
import { ArrowLeftIcon, PlusIcon, TrashIcon, XIcon } from '@phosphor-icons/react'
import { sampleTitle, sampleDetails, type Snapshot } from '../../../packages/shared/index.js'
import {
  defaultLimits,
  stepPaths,
  type Goal,
  type GoalLimits,
  type GoalPlan,
  type GoalStep,
} from '../../../packages/shared/goals.js'
import { client, useAction } from './client.js'
import { Warning } from './ui.js'
import { RoundSummary } from './goal-continuation.js'
import type { ProjectConfig } from '../../../packages/shared/project.js'
import { RepositoryDetails, ScopeNote, writeScopeLabel } from './engineering.js'

function newStep(s: Snapshot, sample: boolean, nodes: GoalStep[] = []): GoalStep {
  let n = 1
  while (nodes.some((item) => item.key === 'n' + n)) n++
  return {
    key: 'n' + n,
    title: '',
    employeeId: s.employees[nodes.length % s.employees.length]?.id ?? '',
    mode: sample ? 'sample' : 'read',
    sampleFix: sample ? true : undefined,
    dependsOn: [],
  }
}

function emptyPlan(s: Snapshot, example: boolean): GoalPlan {
  const roots = s.roots.filter((r) => r.available)
  const root = roots.find((r) => (example ? r.sample : r.isPrimary)) ?? roots[0]
  const step = newStep(s, !!root?.sample)
  return {
    title: example ? sampleTitle : '',
    requirement: example ? sampleDetails : '',
    criteria: example ? '桌面和手机端均显示完整标题，购买按钮可见，页面无横向溢出。' : '',
    constraints: example ? '仅修改演练副本，保留商品页文案。' : '',
    rootId: root?.id ?? '',
    limits: defaultLimits(),
    nodes: [example ? { ...step, title: sampleTitle, sampleFix: false } : step],
  }
}

const limits: [keyof GoalLimits, string, number, number][] = [
  ['attempts', '总尝试次数', 1, 24],
  ['reworks', '单步返工上限', 0, 3],
  ['parallel', '并行步骤数', 1, 3],
  ['minutes', '总时长（分钟）', 1, 120],
  ['tokens', 'Token 上限', 1, 2_000_000],
  ['dollars', '费用上限（美元）', 0, 1000],
]

function finalWrite(nodes: GoalStep[], step: GoalStep) {
  return step.mode === 'write' && !nodes.some((n) => n.mode === 'write' && n.dependsOn.includes(step.key))
}

function reviewProblem(nodes: GoalStep[]) {
  for (const step of nodes) {
    if (!step.review) continue
    if (nodes.some((n) => n.mode === 'write' && n.employeeId === step.employeeId))
      return '独立审查人不能参与本版的任何写入，请另选负责人。'
    if (nodes.some((n) => n.dependsOn.includes(step.key)))
      return '独立审查必须是最后一环，请先移除其他步骤对它的依赖。'
    if (
      step.dependsOn.length !== 1 ||
      !nodes.some((n) => n.key === step.dependsOn[0] && finalWrite(nodes, n))
    )
      return '每项独立审查应只依赖一个最终交付的写入步骤。'
  }
  return ''
}

function dependencyChoices(nodes: GoalStep[], step: GoalStep) {
  const excluded = new Set([step.key])
  // Do not offer descendants, even if the plan was entered out of order.
  for (let i = 0; i < nodes.length; i++) {
    for (const n of nodes) if (n.dependsOn.some((k) => excluded.has(k))) excluded.add(n.key)
  }
  const hasSource =
    step.mode === 'read' && nodes.some((n) => n.mode === 'write' && step.dependsOn.includes(n.key))
  return nodes.filter(
    (n) =>
      !n.review &&
      !excluded.has(n.key) &&
      !step.dependsOn.includes(n.key) &&
      (!hasSource || n.mode !== 'write') &&
      (!step.review || (!step.dependsOn.length && finalWrite(nodes, n))),
  )
}

export function GoalEditor({
  s,
  original,
  example,
  back,
  saved,
}: {
  s: Snapshot
  original?: Goal
  example: boolean
  back: () => void
  saved: (id: string) => void
}) {
  const [plan, setPlan] = useState(() => original?.plan ?? emptyPlan(s, example))
  const { act, busy, error } = useAction()
  const root = s.roots.find((r) => r.id === plan.rootId)
  const sample = !!root?.sample
  const { nodes } = plan
  const patch = (data: Partial<GoalPlan>) => setPlan((prev) => ({ ...prev, ...data }))
  const change = (key: string, data: Partial<GoalStep>) =>
    patch({ nodes: nodes.map((n) => (n.key === key ? { ...n, ...data } : n)) })
  const remove = (key: string) =>
    patch({
      nodes: nodes
        .filter((n) => n.key !== key)
        .map((n) => ({ ...n, dependsOn: n.dependsOn.filter((k) => k !== key) })),
    })
  const label = (n: GoalStep) => '第 ' + (nodes.indexOf(n) + 1) + ' 步' + (n.title ? ' · ' + n.title : '')
  const invalidRead = nodes.some(
    (n) =>
      n.mode === 'read' &&
      nodes.filter((item) => item.mode === 'write' && n.dependsOn.includes(item.key)).length > 1,
  )
  const needWrite = nodes.some((n) => n.mode !== 'read')
  const writableId =
    !plan.continuation && !sample && needWrite && root?.available && root.accessMode === 'write'
      ? root.id
      : undefined
  const [profile, setProfile] = useState<{ id: string; engineering?: boolean }>()
  useEffect(() => {
    if (!writableId) return
    let active = true
    client
      .get<{ config: ProjectConfig }>('/roots/' + encodeURIComponent(writableId) + '/preview')
      .then(({ config }) => {
        if (active) setProfile({ id: writableId, engineering: !!config.engineering })
      })
      .catch(() => {
        if (active) setProfile({ id: writableId })
      })
    return () => {
      active = false
    }
  }, [writableId])
  const engineering =
    writableId &&
    (profile?.id === writableId
      ? profile.engineering
      : original?.plan.rootId === writableId && !!original.engineering)
  const issue =
    reviewProblem(nodes) ||
    (nodes.some((n) => n.writePaths && !stepPaths.safeParse(n.writePaths).success)
      ? '每步最多 8 个相对文件路径，每行一个，不能含空行、重复路径、隐藏目录或通配符。'
      : '')
  const unavailable =
    !root?.available ||
    (needWrite && root.accessMode !== 'write') ||
    nodes.some((n) => !s.employees.some((p) => p.id === n.employeeId))
  const budget = (
    <fieldset>
      <legend>本版执行上限</legend>
      <div className="goal-limits">
        {limits
          .filter(([key]) => !sample || !['tokens', 'dollars'].includes(key))
          .map(([key, name, min, max]) => (
            <label key={key}>
              {name}
              <input
                required
                type="number"
                min={min}
                max={max}
                step={key === 'dollars' ? 'any' : 1}
                value={Number.isNaN(plan.limits[key]) ? '' : plan.limits[key]}
                onChange={(e) =>
                  patch({ limits: { ...plan.limits, [key]: e.currentTarget.valueAsNumber } })
                }
              />
            </label>
          ))}
      </div>
      <p className="sub goal-note">
        返工也计入总尝试次数，达到上限后转人工。
        {!sample && '费用填 0 时沿用项目预算。模型自动返工需要费用上限和项目重试额度。'}
      </p>
      {plan.limits.attempts < nodes.length - (plan.continuation?.retained.length ?? 0) && (
        <Warning text="总尝试次数少于步骤数，本版无法自动执行全部步骤。" />
      )}
    </fieldset>
  )
  const complete =
    plan.title.trim() &&
    plan.requirement.trim() &&
    plan.criteria.trim() &&
    nodes.every((n) => n.title.trim())
  function fields() {
    if (plan.continuation)
      return (
        <div className="goal-grid">
          <div className="stack">
            <h3>{plan.title}</h3>
            <RoundSummary plan={plan} />
            <p className="sub">仅调整本版预算。项目、来源、成员和步骤均保持不变。</p>
          </div>
          {budget}
        </div>
      )
    return (
      <div className="goal-grid">
        <fieldset className="stack">
          <label>
            目标名称
            <input
              maxLength={100}
              required
              value={plan.title}
              placeholder="要交付什么？"
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <label>
            项目仓库
            <select
              required
              value={plan.rootId}
              onChange={(e) => {
                const id = e.target.value
                const next = !!s.roots.find((r) => r.id === id)?.sample
                patch({
                  rootId: id,
                  repository: undefined,
                  nodes: nodes.map((n) =>
                    next === sample
                      ? { ...n, writeScope: undefined, writePaths: undefined }
                      : {
                          ...n,
                          mode: next ? 'sample' : 'read',
                          writeScope: undefined,
                          writePaths: undefined,
                          review: undefined,
                          sampleFix: next ? true : undefined,
                        },
                  ),
                })
              }}
            >
              {!root && <option value="">请选择已连接的项目</option>}
              {s.roots.map((r) => (
                <option key={r.id} value={r.id} disabled={!r.available}>
                  {r.name} ·{' '}
                  {!r.available
                    ? '未连接'
                    : r.sample
                      ? '本地演练'
                      : r.accessMode === 'write'
                        ? '可写副本'
                        : '只读'}
                </option>
              ))}
            </select>
          </label>
          {plan.repository && (
            <>
              <RepositoryDetails repository={plan.repository} />
              <p className="sub">沿用当前基线的仓库索引。切换项目或修改原始需求会移除索引。</p>
            </>
          )}
          {nodes.some((n) => n.writeScope) && (
            <p className="sub">切换项目会清除所有步骤的写入范围。更改执行方式会清除该步范围。</p>
          )}
          <label>
            原始需求
            <textarea
              maxLength={2400}
              required
              rows={3}
              value={plan.requirement}
              placeholder="说明需求背景、范围与预期结果"
              onChange={(e) => patch({ requirement: e.target.value, repository: undefined })}
            />
          </label>
          <label>
            完成标准
            <textarea
              maxLength={1200}
              required
              rows={2}
              value={plan.criteria}
              placeholder="写下你要复核的具体结果"
              onChange={(e) => patch({ criteria: e.target.value })}
            />
          </label>
          <label>
            约束条件（选填）
            <textarea
              maxLength={800}
              rows={2}
              value={plan.constraints}
              onChange={(e) => patch({ constraints: e.target.value })}
            />
          </label>
          {budget}
        </fieldset>
        <fieldset className="stack tight">
          <legend>执行步骤 · {nodes.length} / 12</legend>
          <p className="sub">
            没有前置步骤时可并行开始。
            {sample
              ? '演练按依赖顺序执行，不调用模型。'
              : '只读步骤提供分析摘要。写入步骤传递独立检查点，多份输入须先通过集成。'}
          </p>
          {engineering && <ScopeNote />}
          {writableId && profile?.id === writableId && profile.engineering === undefined && (
            <Warning text="未能读取项目验收配置，请重新打开目标核对写入范围。" />
          )}
          {nodes.map((step, i) => {
            const candidates = dependencyChoices(nodes, step)
            return (
              <fieldset key={step.key} className="goal-step stack tight">
                <div className="row">
                  <span className="goal-index">{i + 1}</span>
                  <input
                    className="grow"
                    maxLength={140}
                    required
                    aria-label={'第 ' + (i + 1) + ' 步任务'}
                    value={step.title}
                    placeholder="这一步需要完成什么？"
                    onChange={(e) => change(step.key, { title: e.target.value })}
                  />
                  <button
                    type="button"
                    className="icon"
                    aria-label={'删除第 ' + (i + 1) + ' 步'}
                    disabled={nodes.length === 1}
                    onClick={() => remove(step.key)}
                  >
                    <TrashIcon />
                  </button>
                </div>
                <div className="goal-fields">
                  <label>
                    负责人
                    <select
                      value={step.employeeId}
                      required
                      onChange={(e) => change(step.key, { employeeId: e.target.value })}
                    >
                      {!s.employees.some((p) => p.id === step.employeeId) && (
                        <option value={step.employeeId} disabled>
                          请选择在职成员
                        </option>
                      )}
                      {s.employees.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.role}
                        </option>
                      ))}
                    </select>
                  </label>
                  {!sample && (
                    <label>
                      执行方式
                      <select
                        value={step.review ? 'review' : step.mode}
                        onChange={(e) =>
                          change(step.key, {
                            mode: e.target.value === 'write' ? 'write' : 'read',
                            review: e.target.value === 'review' ? true : undefined,
                            writeScope: undefined,
                            writePaths: undefined,
                          })
                        }
                      >
                        <option value="read">只读分析</option>
                        <option value="write" disabled={root?.accessMode !== 'write'}>
                          修改副本
                        </option>
                        <option value="review" disabled={root?.accessMode !== 'write'}>
                          独立审查
                        </option>
                      </select>
                    </label>
                  )}
                </div>
                {step.mode === 'write' && (engineering || step.writeScope) && (
                  <label>
                    写入范围
                    <select
                      value={step.writeScope ?? ''}
                      onChange={(e) =>
                        change(step.key, {
                          writeScope:
                            e.target.value === 'source' || e.target.value === 'tests'
                              ? e.target.value
                              : undefined,
                        })
                      }
                    >
                      <option value="">{writeScopeLabel(undefined)}</option>
                      <option value="source">{writeScopeLabel('source')}</option>
                      <option value="tests">{writeScopeLabel('tests')}</option>
                    </select>
                  </label>
                )}
                {step.mode === 'write' && (engineering || step.writePaths) && (
                  <label>
                    限定写入路径（可选）
                    <textarea
                      rows={2}
                      spellCheck={false}
                      placeholder="每行一个相对文件路径，留空沿用上方范围"
                      value={step.writePaths?.join('\n') ?? ''}
                      onChange={(e) =>
                        change(step.key, {
                          writePaths: e.target.value ? e.target.value.split('\n') : undefined,
                        })
                      }
                    />
                  </label>
                )}
                {sample && (
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={step.sampleFix === false}
                      onChange={(e) => change(step.key, { sampleFix: !e.target.checked })}
                    />
                    首轮使用不完整修复，演练验收失败后返工
                  </label>
                )}
                {step.review && (
                  <p className="sub">
                    请由未参与写入的成员只读审查一个最终交付版本。审查结束后仍须由你验收。
                  </p>
                )}
                {nodes.length > 1 && (
                  <>
                    {!!step.dependsOn.length && (
                      <div className="goal-chips">
                        {step.dependsOn.map((key) => {
                          const dep = nodes.find((n) => n.key === key)!
                          return (
                            <button
                              type="button"
                              key={key}
                              aria-label={'移除前置步骤 ' + label(dep)}
                              onClick={() =>
                                change(step.key, { dependsOn: step.dependsOn.filter((k) => k !== key) })
                              }
                            >
                              {label(dep)}
                              <XIcon />
                            </button>
                          )
                        })}
                      </div>
                    )}
                    <select
                      value=""
                      aria-label={'第 ' + (i + 1) + ' 步的前置步骤'}
                      disabled={!candidates.length || step.dependsOn.length >= 4}
                      onChange={(e) => change(step.key, { dependsOn: [...step.dependsOn, e.target.value] })}
                    >
                      <option value="" disabled>
                        {step.review
                          ? step.dependsOn.length
                            ? '已选择审查对象'
                            : '选择待审查的交付步骤'
                          : step.dependsOn.length
                            ? '添加前置步骤 · ' + step.dependsOn.length + ' / 4'
                            : '无前置步骤 · 可独立开始'}
                      </option>
                      {candidates.map((c) => (
                        <option key={c.key} value={c.key}>
                          {label(c)}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </fieldset>
            )
          })}
          <button
            type="button"
            className="secondary"
            disabled={nodes.length >= 12}
            onClick={() => patch({ nodes: [...nodes, newStep(s, sample, nodes)] })}
          >
            <PlusIcon />
            添加步骤
          </button>
          {!sample && needWrite && (
            <p className="hint">
              工程写入须在「项目预览」启用工程验收，在「项目隔离」选择容器快照与提议试写，并为最终交付安排独立审查。静态项目须启用页面检查并关闭构建、测试和页面脚本。
            </p>
          )}
        </fieldset>
      </div>
    )
  }

  return (
    <form
      className="pad stack goal-view"
      onSubmit={(e) => {
        e.preventDefault()
        if (!complete || unavailable || invalidRead || issue || busy) return
        void act(async () => {
          const id = original
            ? await client.command('/goals/' + original.id + '/replan', {
                expectedVersion: original.version,
                plan,
              })
            : await client.command('/goals', { plan })
          saved(id)
        })
      }}
    >
      <div className="goal-heading">
        <button type="button" className="link" onClick={back} disabled={busy}>
          <ArrowLeftIcon />
          返回
        </button>
        <h2>
          {original
            ? (plan.continuation ? '调整预算' : '重新规划') + ' · 第 ' + (original.generation + 1) + ' 版'
            : '新建目标'}
        </h2>
      </div>
      {original && (
        <Warning text="保存新版将停止旧计划并取消尚未开始的步骤。旧记录和交付物保留，新计划需重新授权。" />
      )}
      {fields()}
      <Warning
        text={
          error ||
          issue ||
          (invalidRead
            ? '一个只读步骤最多接收一份写入结果。'
            : unavailable
              ? '请检查项目连接、写入权限和成员状态。'
              : '')
        }
      />
      <div className="goal-footer">
        <span className="sub">保存后核对计划和预算，授权后才会派发。</span>
        <button className="primary" disabled={busy || !complete || unavailable || invalidRead || !!issue}>
          {original ? '保存新版草稿' : '保存草稿'}
        </button>
      </div>
    </form>
  )
}
