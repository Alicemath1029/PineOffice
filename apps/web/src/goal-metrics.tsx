import type { Goal, GoalGeneration } from '../../../packages/shared/goals.js'

type Metrics = NonNullable<GoalGeneration['metrics']>
type Totals = Omit<Metrics, 'members'> & { plans: number; tokens: number; unknown: number }

function totals(): Totals {
  return {
    plans: 0,
    writes: 0,
    firstPass: 0,
    reworks: 0,
    recovered: 0,
    tokens: 0,
    unknown: 0,
    approvals: 0,
    elapsedMs: 0,
  }
}

function add(sum: Totals, m: Metrics, usage: GoalGeneration['usage']) {
  sum.plans++
  sum.writes += m.writes
  sum.firstPass += m.firstPass
  sum.reworks += m.reworks
  sum.recovered += m.recovered
  sum.approvals += m.approvals
  sum.elapsedMs += m.elapsedMs
  sum.tokens += usage.tokens
  sum.unknown += usage.unknown
}

function duration(ms: number) {
  if (ms < 1000) return ms > 0 ? '< 1 秒' : '0 秒'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + ' 秒'
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return minutes + ' 分 ' + (seconds % 60) + ' 秒'
  return Math.floor(minutes / 60) + ' 小时 ' + (minutes % 60) + ' 分'
}

const rows: [string, (t: Totals) => string][] = [
  ['首轮通过', ({ firstPass, writes }) => (writes ? firstPass + ' / ' + writes + ' 步' : '—')],
  ['返工次数', ({ reworks }) => reworks + ' 次'],
  ['返工后通过', ({ recovered }) => recovered + ' 步'],
  ['已报 Token', ({ tokens, unknown }) => tokens.toLocaleString('zh-CN') + (unknown ? '（部分）' : '')],
  ['人工审批请求', ({ approvals }) => approvals + ' 次'],
  ['耗时', ({ elapsedMs, plans }) => duration(elapsedMs / plans)],
]

export function GoalMetrics({ g }: { g: GoalGeneration }) {
  const m = g.metrics
  if (!m || !g.approvedAt || !m.members || !g.engineering) return null
  const total = totals()
  add(total, m, g.usage)
  return (
    <section className="goal-step" aria-label="本版执行效率">
      <div className="goal-heading">
        <h3 className="grow">本版执行效率</h3>
        <span className="goal-status">{m.members === 1 ? '单人' : '多人 · ' + m.members + ' 人'}</span>
      </div>
      <div className="goal-usage">
        {rows.map(([label, value]) => (
          <div key={label}>
            <small>{label}</small>
            <strong>{value(total)}</strong>
          </div>
        ))}
      </div>
    </section>
  )
}

export function GoalComparison({ goals }: { goals: Goal[] }) {
  const single = totals(),
    team = totals()
  for (const goal of goals) {
    for (const g of [goal, ...goal.history]) {
      const m = g.metrics
      if (!m?.members || !g.approvedAt || !g.engineering || !g.nodes.some((n) => n.mode === 'write'))
        continue
      add(m.members === 1 ? single : team, m, g.usage)
    }
  }
  if (!single.plans && !team.plans) return null
  return (
    <details className="goal-comparison goal-budget">
      <summary>
        工程执行效率 · 单人 {single.plans} 版 / 多人 {team.plans} 版
      </summary>
      <table aria-label="单人和多人执行效率">
        <thead>
          <tr>
            <th scope="col">指标</th>
            <th scope="col">单人</th>
            <th scope="col">多人</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, value]) => (
            <tr key={label}>
              <th scope="row">{label === '耗时' ? '平均耗时' : label}</th>
              <td>{single.plans ? value(single) : '—'}</td>
              <td>{team.plans ? value(team) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="sub">
        本办公室已派发的工程计划按版本统计，包含执行中和历史版本。按实际派发的写入人数分组，审查用量和耗时计入总数。
        首轮通过按已派发写入步骤计算，精准返工从旧版本接续时计一次返工。
      </p>
      <p className="sub">
        耗时按每版授权到最后一条目标记录计算，执行中统计至本次刷新。其他各项为合计。
        {single.unknown + team.unknown > 0 && '有模型调用的用量待核对。'}
      </p>
    </details>
  )
}
