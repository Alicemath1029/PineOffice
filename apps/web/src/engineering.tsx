import { projectCaseLabel, type EngineeringConfig } from '../../../packages/shared/project.js'
import type { GoalPlan, GoalStep } from '../../../packages/shared/goals.js'
import { repositorySummary, type RepositoryIndex } from '../../../packages/shared/repository.js'
import './engineering.css'

export function writeScopeLabel(scope: GoalStep['writeScope']) {
  if (scope === 'source') return '仅非测试文件'
  if (scope === 'tests') return '仅新增测试文件'
  return '非测试文件与新增测试'
}

export function ScopeNote() {
  return (
    <p className="sub">
      测试范围包括 test、tests、__tests__ 目录和 *.test.*、*.spec.*
      文件。已有测试、依赖清单和验收脚本受保护。
    </p>
  )
}

export function EngineeringSummary({
  config,
  showChecks = true,
}: {
  config: EngineeringConfig
  showChecks?: boolean
}) {
  return (
    <div className="stack tight engineering-summary">
      {showChecks && (
        <strong>{config.checks.map((name) => projectCaseLabel('engineering.' + name)).join(' → ')}</strong>
      )}
      {config.web && (
        <details className="sub">
          <summary>
            桌面与手机浏览器 · {config.web.steps.length} 步 ·{' '}
            {config.web.app === 'pineoffice' ? '隔离工作室' : '隔离应用'}
          </summary>
          <ol>
            {config.web.steps.map((step, i) => (
              <li key={i}>
                {step.action === 'reload'
                  ? '重新加载'
                  : {
                      visible: '可见',
                      hidden: '隐藏',
                      fill: '填写',
                      click: '点击',
                      select: '选择',
                      value: '核对值',
                    }[step.action] +
                    ' · ' +
                    step.name +
                    ('value' in step ? ' · ' + step.value : '')}
              </li>
            ))}
          </ol>
          {config.web.probe && (
            <p>
              定位验证 · {config.web.probe.path} · {config.web.probe.template.slice(0, 12)}
            </p>
          )}
        </details>
      )}
      {config.includeNewTests && <p className="sub">固定测试通过后，独立运行新增的 Node.js 测试。</p>}
      <details className="sub">
        <summary>
          镜像 {config.image.slice(7, 19)} · 工程摘要 {config.digest.slice(0, 12)}
        </summary>
        <p>镜像 ID</p>
        <code>{config.image}</code>
        <p>工程摘要</p>
        <code>{config.digest}</code>
        <ScopeNote />
      </details>
    </div>
  )
}

export function RepositoryDetails({
  repository,
}: {
  repository: Pick<NonNullable<GoalPlan['repository']>, 'base' | 'digest' | 'summary'>
}) {
  return (
    <details className="sub engineering-summary">
      <summary>仓库索引与基线 · {repository.base.slice(0, 12)}</summary>
      <p>基线版本</p>
      <code>{repository.base}</code>
      <p>索引摘要</p>
      <code>{repository.digest}</code>
      <p className="repository-context">{repository.summary}</p>
    </details>
  )
}

export function RepositoryOverview({ index, base }: { index: RepositoryIndex; base: string }) {
  const stack = [index.manager === 'unknown' ? '' : index.manager, ...index.stack]
    .filter(Boolean)
    .join(' · ')
  return (
    <section className="stack tight engineering-summary">
      <h3>仓库分析</h3>
      <p className="sub">
        已扫描 {index.files.toLocaleString()} 个文件{stack && ' · ' + stack}
      </p>
      {index.truncated && <p className="notice">已达到扫描上限，影响范围可能不完整。</p>}
      {index.impact.length ? (
        <>
          <strong>可能影响的文件</strong>
          {index.impact.map((item) => (
            <details key={item.path} className="sub">
              <summary>
                <code>{item.path}</code>
              </summary>
              <p>引用 · {item.imports.join('、') || '未识别'}</p>
              <p>被引用 · {item.dependents.join('、') || '未识别'}</p>
            </details>
          ))}
        </>
      ) : (
        <p className="sub">未定位到相关文件，请在执行前核对范围。</p>
      )}
      {!!index.tests.length && <p className="sub">相关测试 · {index.tests.join('、')}</p>}
      <RepositoryDetails repository={{ base, digest: index.digest, summary: repositorySummary(index) }} />
    </section>
  )
}
