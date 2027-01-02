import { requireRunning, emergencySignal } from '../domain/emergency.js'
import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { join } from 'node:path'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type { Offices } from '../domain/offices.js'
import { command, identifier, versionId } from '../../../packages/shared/index.js'
import {
  type PreviewRun,
  type PreviewResult,
  projectSchema,
  type ProjectConfig,
  projectRequirements,
} from '../../../packages/shared/project.js'

import { MiB, fixedFile } from '../checkout/io.js'
import { ensure, sha, uid, redact, Problem } from '../store/index.js'
import { NpmCacheError } from '../checkout/project-npm.js'
import { evaluate } from '../domain/evaluation.js'
import { projectEvaluator } from '../checkout/evaluators.js'
import { projectConfig } from '../checkout/project.js'
import { getIsolation } from '../domain/isolation.js'

const path = '/api/workspaces/:workspaceId/roots/:id/preview'
const params = z.object({ workspaceId: identifier, id: identifier })
const expectedBase = versionId
const configure = z.strictObject({
  ...command,
  config: projectSchema,
  confirmContainer: z.boolean(),
  confirmNpmCache: z.boolean().optional(),
  expectedBase: expectedBase.optional(),
})
const launch = configure.extend({ expectedBase })
const shot = params.extend({
  run: z.uuid(),
  name: z.string().regex(/^(?:(?:page[2-4]|engineering\.web)\.)?(?:desktop|mobile)$/),
})

type Stored = PreviewResult & { digest?: string }
type Row = Omit<PreviewRun, 'results' | 'config'> & { results: string; config: string }

function publicRun(row: Row): PreviewRun {
  const results: Stored[] = JSON.parse(row.results)
  return {
    ...row,
    config: projectSchema.parse(JSON.parse(row.config)),
    results: results.map(({ name, status, message, screenshot }) => ({
      name,
      status,
      message,
      screenshot,
    })),
  }
}

function confirm(config: ProjectConfig, confirmed: boolean) {
  ensure(
    !config.enabled ||
      !(config.build || config.test || config.renderScripts || config.engineering) ||
      confirmed,
    '运行项目脚本前，请确认信任仓库和所选执行范围。',
  )
}

async function lockedPackages(offices: Offices, root: string, base: string) {
  try {
    return await offices.backend.lock(root, base)
  } catch (e) {
    throw new Problem(e instanceof NpmCacheError ? e.message : '无法读取仓库锁文件。')
  }
}

async function confirmCache(offices: Offices, root: string, base: string, body: z.infer<typeof configure>) {
  if (!body.config.npmLockDigest) return
  ensure(
    body.confirmNpmCache && body.expectedBase === base,
    '请核对仓库基线并确认允许按锁文件读取 npm 缓存。',
  )
  const lock = await lockedPackages(offices, root, base)
  ensure(body.config.npmLockDigest === lock.digest, '依赖锁文件已变更，请核对后重新授权缓存。')
}

async function secureSubdir(base: string, component: string) {
  const full = join(base, component)
  await mkdir(full, { mode: 0o700, recursive: true })
  ensure((await realpath(full)) === full, '预览目录无效。')
  return full
}

export function registerProject(api: FastifyInstance, offices: Offices, remote = false) {
  const s = offices.store
  const running = new Set<Promise<void>>()
  let closing = false
  if (!s.readOnly && s.version >= 4) {
    s.run(
      "UPDATE project_preview SET status='failed',message='上次预览未完成，请重新运行。' WHERE status='running'",
    )
  }
  api.addHook('preClose', async () => {
    closing = true
    await Promise.allSettled([...running])
  })
  function available(w: string, id: string) {
    const root = offices.root(w, id)
    ensure(!root.sample, '内置样例使用独立的固定验证。')
    return root
  }
  function confirmEngineering(w: string, id: string, body: z.infer<typeof configure>) {
    if (!body.config.engineering && !projectConfig(s, w, id).engineering) return
    ensure(
      !remote && offices.backend.versions && s.version >= 15,
      '工程验收配置仅限本机 LayerFS 工作室。',
      403,
    )
    ensure(body.confirmContainer && body.expectedBase, '请先核对基线并确认工程验收范围。')
  }
  api.post(path + '/npm-lock', async (req) => {
    const { workspaceId: w, id } = params.parse(req.params)
    const body = z.strictObject({ expectedBase }).parse(req.body)
    available(w, id)
    const { root, info } = await offices.inspect(w, id, false)
    ensure(info.base === body.expectedBase, '基线已改变，请重新打开预览。')
    return lockedPackages(offices, root.rootPath, info.base)
  })
  api.get(path, async (req) => {
    const { workspaceId: w, id } = params.parse(req.params)
    available(w, id)
    const row =
      s.version >= 4
        ? s.one<Row>(
            'SELECT * FROM project_preview WHERE workspace_id=? AND root_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',
            w,
            id,
          )
        : undefined
    return { config: projectConfig(s, w, id), run: row ? publicRun(row) : null }
  })
  api.post(path, async (req) => {
    const { workspaceId: w, id } = params.parse(req.params),
      body = configure.parse(req.body)
    confirmEngineering(w, id, body)
    const name = 'project.configure/' + id
    const prior = s.replay<{ id: string }>(w, name, body)
    if (prior) return prior
    return offices.withRoots(w, [id], async () => {
      const engineering = !!(body.config.engineering || projectConfig(s, w, id).engineering)
      if (body.config.npmLockDigest || engineering) {
        const { root, info } = await offices.inspect(w, id, false)
        if (engineering) ensure(info.base === body.expectedBase, '项目基线已变化，请重新核对工程方案。')
        await confirmCache(offices, root.rootPath, info.base, body)
      }
      return s.command(w, name, body, () => {
        available(w, id)
        confirm(body.config, body.confirmContainer)
        const version = projectConfig(s, w, id).version
        ensure(version === body.config.version, '预览方案已更新，请重新打开后确认。')
        const next = { ...body.config, version: version + 1 }
        s.run(
          `INSERT INTO project_config(workspace_id,root_id,version,settings) VALUES(?,?,?,?)
        ON CONFLICT(workspace_id,root_id) DO UPDATE SET version=excluded.version,settings=excluded.settings`,
          w,
          id,
          next.version,
          JSON.stringify(next),
        )
        s.event(
          w,
          'project.saved',
          next.enabled ? '已启用项目验收方案 v' + next.version : '已保存预览方案，自动验收已关闭。',
        )
        return { id }
      }).data
    })
  })

  async function perform(
    w: string,
    id: string,
    run: string,
    base: string,
    config: ProjectConfig,
    rootPath: string,
  ) {
    let stage = ''
    try {
      const generation = requireRunning(s)
      const parent = await secureSubdir(await secureSubdir(s.data, 'previews'), w)
      stage = await mkdtemp(join(parent, 'scratch-'))
      const cwd = join(stage, 'source')
      requireRunning(s, generation)
      await offices.backend.materialize(rootPath, cwd, base)
      const output = await secureSubdir(parent, run)
      requireRunning(s, generation)
      const results = await evaluate(
        projectEvaluator,
        { cwd, output, isolation: getIsolation(s, w), signal: emergencySignal(s) },
        config,
      )
      const records: Stored[] = []
      for (const result of results) {
        const image = result.screenshot
        const digest = image ? sha(await fixedFile(image, 5 * MiB)) : undefined
        records.push({
          name: result.name,
          status: result.status,
          message: redact(result.message),
          screenshot: !!image,
          digest,
        })
      }
      await rm(stage, { recursive: true, force: true })
      stage = ''
      requireRunning(s, generation)
      const passed = records.filter((r) => r.status === 'passed').length
      const message = '预览完成，' + passed + ' / ' + records.length + ' 项通过。'
      s.transaction(() => {
        s.run(
          "UPDATE project_preview SET status='completed',results=?,message=? WHERE id=? AND workspace_id=?",
          JSON.stringify(records),
          message,
          run,
          w,
        )
        s.event(w, 'project.checked', message)
      })
      // Manual previews are distinct from task evidence. Bound their footprint per repository.
      const expired = s.all<{ id: string }>(
        'SELECT id FROM project_preview WHERE workspace_id=? AND root_id=? ORDER BY created_at DESC,rowid DESC LIMIT -1 OFFSET 3',
        w,
        id,
      )
      for (const item of expired) {
        if (!z.uuid().safeParse(item.id).success || item.id === run) continue
        await rm(join(parent, item.id), { recursive: true, force: true })
        s.run('DELETE FROM project_preview WHERE workspace_id=? AND root_id=? AND id=?', w, id, item.id)
      }
    } catch {
      s.transaction(() => {
        const message = '预览未完成。请核对仓库基线及本机目录后重试。'
        const change = s.run(
          "UPDATE project_preview SET status='failed',message=? WHERE id=? AND workspace_id=? AND status='running'",
          message,
          run,
          w,
        )
        if (change.changes) s.event(w, 'project.failed', message)
      })
    } finally {
      if (stage) await rm(stage, { recursive: true, force: true }).catch(() => {})
    }
  }
  api.post(path + '/run', async (req, res) => {
    const { workspaceId: w, id } = params.parse(req.params),
      body = launch.parse(req.body)
    confirmEngineering(w, id, body)
    const name = 'project.preview/' + id
    const prior = s.replay<{ id: string }>(w, name, body)
    if (prior) return prior
    const generation = requireRunning(s)
    ensure(!closing && running.size < 2, '已有预览在执行，请稍后重试。')
    // Acknowledge only once the ID is durable. The lock stays held until the isolated copy is retired.
    return new Promise<{ id: string }>((resolve, reject) => {
      const job = offices.withRoots(w, [id], async () => {
        const { root, info } = await offices.inspect(w, id, false)
        ensure(info.base === body.expectedBase, '基线已改变，请重新打开预览后再试。')
        await confirmCache(offices, root.rootPath, info.base, body)
        const next = s.command(w, name, body, () => {
          requireRunning(s, generation)
          available(w, id)
          ensure(s.office(w).status === 'active', '请先恢复派单。')
          const config = { ...body.config, enabled: true }
          ensure(projectConfig(s, w, id).version === config.version, '预览方案已更新，请重新打开后确认。')
          ensure(projectRequirements(config).length, '请至少选择一项检查。')
          confirm(config, body.confirmContainer)
          const run = uid()
          s.run(
            `INSERT INTO project_preview(id,workspace_id,root_id,base,config,status,created_at)
            VALUES(?,?,?,?,?,'running',?)`,
            run,
            w,
            id,
            body.expectedBase,
            JSON.stringify(config),
            Date.now(),
          )
          s.event(w, 'project.started', '正在预览仓库的已提交版本。')
          return { id: run }
        })
        res.code(202)
        resolve(next.data)
        if (!next.replay)
          await perform(
            w,
            id,
            next.data.id,
            body.expectedBase,
            { ...body.config, enabled: true },
            root.rootPath,
          )
      })
      running.add(job)
      void job.catch(reject).finally(() => running.delete(job))
    })
  })
  api.get(path + '/:run/:name', async (req, res) => {
    const { workspaceId: w, id, run, name } = shot.parse(req.params)
    available(w, id)
    ensure(s.version >= 4, '未找到预览。', 404)
    const row = s.need<Row>(
      "SELECT * FROM project_preview WHERE id=? AND workspace_id=? AND root_id=? AND status='completed'",
      run,
      w,
      id,
    )
    const results: Stored[] = JSON.parse(row.results)
    const digest = results.find((item) => item.name === name)?.digest
    ensure(digest, '没有可用的预览截图。', 404)
    const file = join(s.data, 'previews', w, run, name + '.png')
    ensure((await realpath(file).catch(() => '')) === file, '预览截图不可用。', 404)
    const bytes = await fixedFile(file, 5 * MiB).catch(() => undefined)
    ensure(bytes && sha(bytes) === digest, '预览截图已变化，请重新运行。')
    return res
      .type('image/png')
      .header('Content-Security-Policy', "default-src 'none'; sandbox")
      .send(bytes)
  })
}
