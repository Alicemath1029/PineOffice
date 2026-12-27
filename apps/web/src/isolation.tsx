import { useEffect, useState } from 'react'
import { CheckIcon, ArrowClockwiseIcon, ShieldCheckIcon } from '@phosphor-icons/react'
import type { Snapshot } from '../../../packages/shared/index.js'
import {
  isolationPolicy,
  defaultIsolation,
  type IsolationPolicy,
} from '../../../packages/shared/isolation.js'
import { projectNodeImage } from '../../../packages/shared/project.js'
import { client, useAction, useStudio } from './client.js'
import { Modal, Warning, live } from './ui.js'

const dimensions = [
  { key: 'memoryMB', label: '内存上限 (MiB)', min: 384, max: 4096 },
  { key: 'cpus', label: 'CPU 核数', min: 1, max: 4 },
  { key: 'workMB', label: '工作区上限 (MiB)', min: 64, max: 2048 },
  { key: 'timeoutSec', label: '超时 (秒)', min: 15, max: 300 },
] as const

export function Isolation({ s, close }: { s: Snapshot; close: () => void }) {
  const { network, lobby } = useStudio()
  const { act, error, busy, clear } = useAction()
  const [current, store] = useState<IsolationPolicy>()
  const [draft, edit] = useState<IsolationPolicy>()
  const [loadError, warn] = useState('')
  const [message, status] = useState('')
  const [attempt, reload] = useState(0)
  const w = s.workspace.id
  useEffect(() => {
    let mounted = true
    warn('')
    void client.get<IsolationPolicy>('/isolation').then(
      (policy) => {
        if (mounted) {
          store(policy)
          edit((value) => value ?? policy)
        }
      },
      (e) => {
        if (mounted) warn(e instanceof Error ? e.message : '读取隔离策略失败。')
      },
    )
    return () => {
      mounted = false
    }
  }, [w, s.cursor, attempt, network])
  const stale = draft && current && draft.version !== current.version
  const running = s.runs.some(live)
  const writable =
    network === 'online' && !lobby?.readOnly && s.workspace.status !== 'archived' && !busy && !loadError
  const changed = JSON.stringify(current) !== JSON.stringify(draft)
  const valid = isolationPolicy.safeParse(draft)
  function change(diff: Partial<IsolationPolicy>) {
    if (!draft) return
    clear()
    status('')
    edit({ ...draft, ...diff })
  }
  function retry() {
    clear()
    status('')
    edit(undefined)
    reload(attempt + 1)
  }
  const check = () =>
    void act(async () => {
      status('正在检查本机 Docker 和固定镜像…')
      try {
        const { ready } = await client.post<{ ready: boolean }>('/isolation/probe', {}, 30000)
        status(
          ready
            ? '容器自检通过，已核对普通用户、工作区和断网状态。'
            : '未通过自检，请启动 Docker 并准备下方指定的 Node 镜像。',
        )
      } catch (e) {
        status('')
        throw e
      }
    })
  const save = () =>
    void act(async () => {
      if (!valid.success || stale || running || !writable) return
      await client.command('/isolation', { policy: valid.data })
      const latest = await client.get<IsolationPolicy>('/isolation')
      store(latest)
      edit(latest)
      status('已保存本项目的隔离设置 · 第 ' + latest.version + ' 版')
    })
  return (
    <Modal title="项目隔离" close={close}>
      <div className="pad stack">
        <div>
          <h2>{s.workspace.name}</h2>
          <p className="sub">
            每个容器独立运行，断开网络，不挂载本机目录，结束后释放临时工作区。仓库构建和测试始终在容器内执行。
          </p>
        </div>
        {loadError || stale ? (
          <div className="stack tight">
            <Warning text={loadError || '设置已在其他窗口中更新，请重新载入后核对。'} />
            <button className="link" onClick={retry}>
              <ArrowClockwiseIcon />
              重新载入
            </button>
          </div>
        ) : !draft ? (
          <p>正在读取设置…</p>
        ) : (
          <>
            <fieldset className="stack" disabled={!writable}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={draft.requireContainer}
                  onChange={(e) =>
                    change({
                      requireContainer: e.target.checked,
                      ...(e.target.checked ? { ai: 'container' as const } : {}),
                    })
                  }
                />
                强制容器处理静态资源和 AI 任务
              </label>
              <label>
                AI 工作区
                <select
                  disabled={draft.requireContainer}
                  value={draft.ai}
                  onChange={(e) => change({ ai: e.target.value as IsolationPolicy['ai'] })}
                >
                  <option value="local">本地独立副本</option>
                  <option value="container">容器快照与提议试写</option>
                </select>
              </label>
              <p className="hint">
                {draft.ai === 'container'
                  ? '容器准备受限文本快照并试写修改建议。模型在服务器的空目录中调用，不提供终端或仓库操作工具。人工批准后才写入独立副本。容器失败时停止。'
                  : '按员工权限使用本地模型执行器，每次任务使用独立副本。'}
              </p>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,minmax(0,1fr))', gap: 12 }}>
                {dimensions.map(({ key, label, min, max }) => (
                  <label key={key}>
                    {label}
                    <input
                      type="number"
                      inputMode="numeric"
                      min={min}
                      max={max}
                      step={1}
                      required
                      value={draft[key] || ''}
                      onChange={(e) => change({ [key]: Number(e.target.value) })}
                    />
                    <small>
                      {min} – {max}
                    </small>
                  </label>
                ))}
              </div>
              <small>
                上限按单个容器计算。工作区使用内存盘，另留 128 MiB 临时目录，请至少预留 256 MiB
                用于临时目录和进程。超时不包含模型响应、人工审批和浏览器截图。
              </small>
            </fieldset>
            {draft.requireContainer && (
              <small>
                静态文件经容器提取后由本机离线浏览器截图，页面脚本默认关闭，可在项目预览中授权。内置演练仍按原流程执行。
              </small>
            )}
            {!valid.success && (
              <Warning
                text={
                  draft.workMB > draft.memoryMB - 256
                    ? '请为运行时和临时目录预留至少 256 MiB 内存。'
                    : '请输入范围内的整数。'
                }
              />
            )}
            {running && <Warning text="请先等待当前任务结束，再修改隔离设置。" />}
            <div className="stack tight">
              <button className="secondary" disabled={!writable} onClick={check}>
                <ShieldCheckIcon />
                检测本地容器
              </button>
              <details>
                <summary>固定镜像</summary>
                <pre>{projectNodeImage}</pre>
                <p className="sub">仅使用已准备好的镜像，不会自动下载。</p>
              </details>
            </div>
            {message && (
              <p className="hint" role="status">
                {message}
              </p>
            )}
            <Warning text={error} />
            <div className="actions">
              <button
                className="secondary"
                disabled={!writable}
                onClick={() => change({ ...defaultIsolation(), version: draft.version })}
              >
                恢复默认
              </button>
              <button
                className="primary"
                disabled={!writable || !changed || !valid.success || running}
                onClick={save}
              >
                <CheckIcon />
                保存隔离设置
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
