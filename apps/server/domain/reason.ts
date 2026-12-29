import type { Reason } from '../../../packages/shared/collab.js'
import { requireRunning } from './emergency.js'
import type { Offices } from './offices.js'
import type { Scheduler } from './scheduler.js'
import { ensure, sha, Problem } from '../store/index.js'
import type { OfficeEvent } from '../../../packages/shared/index.js'

// All discussion calls are ordinary interruptible, metered read tasks with their
// own working directory. A repeated HTTP request observes the original turn.
export function analyst(offices: Offices, queue: Scheduler, signal: AbortSignal): Reason {
  const s = offices.store
  return async (w, input, onRun) => {
    const cmd = { ...input, commandId: sha('discussion:' + input.commandId) }
    const previous = s.replay<{ id: string }>(w, 'discussion', cmd)
    let id = previous?.id
    if (!id) {
      const generation = requireRunning(s)
      const anchor = s.task(w, input.taskId)
      ensure(input.prompt.trim() && input.prompt.length <= 16_000, '讨论上下文过长，请缩短材料。')
      const root =
        input.rootId ??
        s.one<{ id: string }>('SELECT id FROM workspace_roots WHERE workspace_id=? AND is_primary=1', w)?.id
      ensure(root, '请先选择讨论使用的只读仓库。')
      const { info } = await offices.inspect(w, root, false)
      const revision = input.reviewRevisionId
      id = s.command(w, 'discussion', cmd, () => {
        requireRunning(s, generation)
        ensure(!signal.aborted, '服务正在关闭。')
        const task = s.task(w, input.taskId)
        ensure(
          task.version === anchor.version && (!revision || task.currentRevisionId === revision),
          '原工单已更新，请核对后重新发起。',
        )
        const ticket = offices.newTask(w, {
          title: ('讨论 · ' + anchor.title).slice(0, 80),
          employeeId: input.employeeId,
          details: input.prompt,
        })
        return queue.dispatch(w, ticket.id, {
          expectedVersion: 0,
          commandId: cmd.commandId,
          employeeId: input.employeeId,
          mode: 'read',
          rootId: root,
          expectedBase: revision ? s.revision(task.id, revision).baseCommit : info.base,
          inputRevisionIds: revision ? [revision] : undefined,
          confirmWrite: false,
          confirmModel: true,
          profileVersion: input.profileVersion,
        })
      }).data.id
      queue.kick()
    }
    const runId = id
    onRun?.(runId)
    return new Promise<string>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer)
        s.listeners.delete(onEvent)
        signal.removeEventListener('abort', stop)
      }
      const stop = () => {
        done()
        reject(new Problem('等待已结束，请在工单中核对模型运行状态。'))
      }
      function check() {
        const r = s.job(w, runId)
        if (['completed', 'failed', 'interrupted', 'unknown'].includes(r.status)) {
          done()
          if (r.status === 'completed') resolve(r.result)
          else reject(new Problem('本轮讨论未完成，请核对只读分析工单。'))
        }
      }
      function onEvent(e: OfficeEvent) {
        if (e.workspaceId === w && (e.runId === runId || e.type.startsWith('run.'))) check()
      }
      const timer = setTimeout(stop, 30 * 60_000)
      signal.addEventListener('abort', stop, { once: true })
      s.listeners.add(onEvent)
      if (signal.aborted) stop()
      else check()
    })
  }
}
