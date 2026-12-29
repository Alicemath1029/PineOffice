import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { homedir } from 'node:os'
import { join, isAbsolute } from 'node:path'
import { z } from 'zod'
import { ensure, Problem } from '../store/index.js'
import { VersionConflict, type VersionStore, type Checkpoint } from './backend.js'

export type Call = (...args: string[]) => Promise<unknown>
const exec = promisify(execFile)
export const layerId = z.string().regex(/^[0-9a-f]{66}$/)
const commitResult = z.object({ commit: layerId })
const name = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/)
const runBranch = z.string().regex(/^r[0-9a-f]{32}$/)
export const projectName = z.string().regex(/^pine\/p[0-9a-f]{32}$/)
const conflict = 'LayerFS 版本已变化，请基于最新版本重新验证。'

// No shell, user-supplied flags, inherited API credentials or global LayerFS home.
export function layerCLI(root: string, binary = process.env.PINE_LAYERFS_BIN): Call {
  ensure(!binary || isAbsolute(binary), 'PINE_LAYERFS_BIN 必须是绝对路径。')
  const home = homedir()
  return async (...args) => {
    let stdout: string
    try {
      const result = await exec(binary || 'layerfs', [...args, '--json'], {
        cwd: root,
        timeout: 120000,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        env: {
          HOME: home,
          PATH: [
            '/usr/bin',
            '/bin',
            '/usr/sbin',
            '/sbin',
            '/opt/homebrew/bin',
            '/usr/local/bin',
            join(home, '.local/bin'),
          ].join(':'),
          LANG: 'en_US.UTF-8',
          LAYERFS_ROOT: root,
          LAYERFS_CALLER: 'pine_office',
        },
      })
      stdout = result.stdout
    } catch (e) {
      const cause = e as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
      if (cause.code === 'ENOENT')
        throw new Problem('未找到 LayerFS 2.0.1。请安装官方 CLI 和 daemon，或设置 PINE_LAYERFS_BIN。', 503)
      for (const raw of [cause.stdout, cause.stderr]) {
        if (!raw) continue
        let result: { error?: unknown; message?: unknown }
        try {
          result = JSON.parse(raw)
        } catch {
          continue
        }
        if (result?.error === 'Conflict') throw new VersionConflict()
        if (
          args[0] === 'workspace' &&
          args[1] === 'mount' &&
          (result?.error === 'Failed' || result?.error === 'Unknown') &&
          typeof result.message === 'string' &&
          /daemon .*did not start.*Operation not permitted/.test(result.message)
        )
          throw new Problem(
            'LayerFS 挂载守护进程启动受限（EPERM），挂载状态未确认。请检查主机权限和本地套接字，核对工作区后再试。',
            503,
          )
      }
      throw new Problem(
        'LayerFS ' + args.slice(0, 2).join(' ') + ' 未确认完成。请核对挂载、存储与本机权限。',
        503,
      )
    }
    try {
      return JSON.parse(stdout)
    } catch {
      throw new Problem('LayerFS 响应不完整，已停止操作。', 503)
    }
  }
}
export class LayerStore implements VersionStore {
  constructor(private call: Call) {}
  async init(existing: boolean) {
    const result = z.object({ version: z.string() }).parse(await this.call('home', 'init', '--detail'))
    ensure(/^v?2\.0\.1(?:\+.*)?$/.test(result.version), '请使用经适配的 LayerFS 2.0.1。')
    const { items } = z
      .object({ items: z.array(z.object({ store: z.string(), engine: z.string() })) })
      .parse(await this.call('store', 'list'))
    const store = items.find((item) => item.store === 'pine')
    if (!store) {
      ensure(!existing, 'LayerFS 存储缺失，禁止创建空库覆盖历史。请恢复完整备份。')
      await this.call('store', 'create', 'pine')
    } else ensure(store.engine === 'sqlite', '请使用独立的本地 SQLite Store。')
  }
  async import(project: string, folder: string) {
    return commitResult.parse(await this.call('project', 'init', projectName.parse(project), folder)).commit
  }
  async hasProject(project: string) {
    projectName.parse(project)
    const page = z.object({
      items: z.array(
        z.object({
          project: z.string().min(1),
          store: z.literal('pine'),
          state: z.literal('ready'),
          op: z.null(),
        }),
      ),
      next_cursor: z.string().min(1).nullable(),
    })
    const seen = new Set<string>()
    let cursor: string | null = null
    do {
      const result: z.infer<typeof page> = page.parse(
        await this.call(
          'project',
          'list',
          '--store',
          'pine',
          '--detail',
          ...(cursor ? ['--cursor', cursor] : []),
        ),
      )
      if (result.items.some((item) => item.project === project)) return true
      cursor = result.next_cursor
      if (cursor) {
        ensure(!seen.has(cursor) && seen.size < 10000, '项目列表不完整，请重新核对。')
        seen.add(cursor)
      }
    } while (cursor)
    return false
  }
  async head(project: string) {
    return commitResult.parse(await this.call('branch', 'get', projectName.parse(project), 'main')).commit
  }
  async detachedBranch(ref: Checkpoint) {
    const project = projectName.parse(ref.project),
      branch = runBranch.parse(ref.branch),
      expected = layerId.parse(ref.commit)
    // Fail closed on partial results, unknown sandboxes, or any live mount.
    const mounts = z
      .object({
        items: z.array(z.unknown()),
        not_listed: z.array(z.unknown()),
        next_cursor: z.null(),
      })
      .parse(await this.call('workspace', 'list', '--project', project, '--detail'))
    ensure(!mounts.items.length && !mounts.not_listed.length, '项目存在挂载或挂载状态未确认。')
    const { items } = z
      .object({
        items: z
          .array(
            z.object({
              branch: z.literal(branch),
              id: z.string().regex(/^[a-f0-9]{34}$/),
              commit: layerId,
              forked_from: layerId,
            }),
          )
          .max(1),
        next_cursor: z.null(),
      })
      .parse(await this.call('branch', 'list', project, '--prefix', branch, '--detail'))
    if (!items.length) return null
    ensure(items[0].forked_from === expected, '分支起点与记录不符。')
    return { id: items[0].id, commit: items[0].commit }
  }
  async unusedBranch(ref: Checkpoint) {
    const branch = await this.detachedBranch(ref)
    if (!branch) return null
    ensure(branch.commit === ref.commit, '分支版本已变化，不能清理。')
    return branch.id
  }
  async removeBranch(ref: Checkpoint, branchId: string, guard?: () => void) {
    // LayerFS 2.0.1 has no --expected for branch remove. Only call under
    // Pine's single-writer project lock, rechecking both ID and head here.
    const id = await this.unusedBranch(ref)
    ensure(id && id === branchId, '分支身份已改变，不能清理。')
    guard?.()
    z.object({ ok: z.literal(true), outcome: z.literal('removed'), branch: z.literal(ref.branch) }).parse(
      await this.call(
        'branch',
        'remove',
        projectName.parse(ref.project),
        runBranch.parse(ref.branch),
        '--detail',
      ),
    )
  }
  async fork(ref: Checkpoint, branch: string) {
    const out = commitResult.parse(
      await this.call(
        'branch',
        'fork',
        projectName.parse(ref.project),
        name.parse(branch),
        name.parse(ref.branch),
        '--at',
        layerId.parse(ref.commit),
      ),
    )
    ensure(out.commit === ref.commit, conflict)
  }
  async mount(project: string, branch: string, cwd: string, base: string) {
    const out = z
      .object({ workspace: z.string(), path: z.string(), commit: layerId })
      .parse(
        await this.call(
          'workspace',
          'mount',
          projectName.parse(project),
          name.parse(branch),
          '--host',
          '--path',
          cwd,
          '--detail',
        ),
      )
    ensure(
      out.path === cwd && out.workspace === 'host:' + branch && out.commit === base,
      '挂载身份或版本不匹配，已保留现场。',
    )
  }
  async save(branch: string, expected: string) {
    const out = commitResult.parse(
      await this.call(
        'workspace',
        'commit',
        'host:' + name.parse(branch),
        '--expected',
        layerId.parse(expected),
        '-m',
        'Pine Office ' + branch,
      ),
    )
    return out.commit
  }
  async unmount(branch: string) {
    z.object({ ok: z.literal(true) }).parse(
      await this.call('workspace', 'unmount', 'host:' + name.parse(branch)),
    )
  }
  async export(ref: Checkpoint, destination: string) {
    const out = commitResult.parse(
      await this.call(
        'project',
        'export',
        projectName.parse(ref.project),
        destination,
        '--branch',
        name.parse(ref.branch),
        '--at',
        layerId.parse(ref.commit),
        '--detail',
      ),
    )
    ensure(out.commit === ref.commit, conflict)
  }
  async publish(ref: Checkpoint, base: string) {
    const out = commitResult.parse(
      await this.call(
        'branch',
        'publish',
        projectName.parse(ref.project),
        name.parse(ref.branch),
        '--at',
        layerId.parse(ref.commit),
        '--expected',
        layerId.parse(base),
      ),
    )
    return out.commit
  }
}
