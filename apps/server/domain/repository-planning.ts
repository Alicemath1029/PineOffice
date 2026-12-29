import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { PlanningQuery } from '../../../packages/shared/planning.js'
import type { RepositoryIndex } from '../../../packages/shared/repository.js'
import { inspectRepository } from '../checkout/repository.js'
import { ensure, Problem } from '../store/index.js'
import { requireRunning } from './emergency.js'
import type { Offices } from './offices.js'

export type RepositorySnapshot = { index: RepositoryIndex; base: string }

// Read an immutable export under the office's root lock. The authorized host
// directory can contain unrelated work, local settings and pending edits.
export async function repositoryFor(
  offices: Offices,
  remote: boolean,
  w: string,
  q: PlanningQuery,
): Promise<RepositorySnapshot | undefined> {
  if (!q.inspectRepository) return
  const { rootId, request } = q.brief
  const s = offices.store
  const generation = requireRunning(s)
  ensure(!remote && offices.backend.versions && s.version >= 15, '仓库分析仅限本机 LayerFS 所有者。', 403)
  ensure(rootId && !offices.root(w, rootId).sample, '请选择已授权的普通项目。')
  ensure(s.office(w).status === 'active', '请先恢复办公室。')
  return offices.withRoots(w, [rootId], async () => {
    const { root, info } = await offices.inspect(w, rootId, false)
    const stage = await mkdtemp(join(s.data, 'inspect-'))
    try {
      requireRunning(s, generation)
      const path = join(stage, 'snapshot')
      await offices.backend.materialize(root.rootPath, path, info.base)
      requireRunning(s, generation)
      const index = await inspectRepository(path, request)
      const after = await offices.inspect(w, rootId, false)
      requireRunning(s, generation)
      ensure(
        root.identity === after.root.identity && info.base === after.info.base,
        '仓库版本已变化，请重新读取。',
      )
      return { index, base: info.base }
    } catch (e) {
      if (e instanceof Problem) throw e
      throw new Problem('无法分析固定版本，请核对仓库及文件范围。')
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  })
}
