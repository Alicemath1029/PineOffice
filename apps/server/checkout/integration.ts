import { requireRunning } from '../domain/emergency.js'
export { integrationSql } from '../store/git-schema.js'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  actionText,
  gitBranch,
  type GitApproval,
  type GitBranch,
  type GitConflict,
  type GitEntry,
  type GitIntent,
  type GitPlan,
  type GitResolution,
  type GitSide,
  type GitState,
} from '../../../packages/shared/integration.js'
import { Vault } from '../domain/evidence.js'
import type { Offices } from '../domain/offices.js'
import { ensure, Problem, redact, sha, uid } from '../store/index.js'
import { inspectTree, type Repository } from './git.js'
import { assertHash, git, gitBinary, lines } from './git-cli.js'
import { freshFile, isMissing, MiB, validateName } from './io.js'

type Pull = Extract<GitIntent, { kind: 'pull' }>
type Preview = Omit<GitPlan, 'ticket' | 'expires'>
type Pending = {
  generation: number
  w: string
  id: string
  intent: GitIntent
  digest: string
  expires: number
}
type Context = {
  dir: string
  repo: string
  env: Record<string, string>
  root: string
  info: Repository
  branches: GitBranch[]
  remote: string | null
  gh: string | null
  version: number
}
type BlobRef = { mode: string; oid: string }
type Stage = { ours?: BlobRef; theirs?: BlobRef }
type Prepared = {
  preview: Preview
  checks: Map<string, string>
  stages: Map<string, Stage>
  tree: string | null
  revisionId: string | null
}
const owner = {
  GIT_AUTHOR_NAME: 'Pine Office',
  GIT_AUTHOR_EMAIL: 'studio@pine.invalid',
  GIT_COMMITTER_NAME: 'Pine Office',
  GIT_COMMITTER_EMAIL: 'studio@pine.invalid',
}
const changed = '分支、基线或项目授权已改变，请刷新并重新预检。'
const secret =
  /-----BEGIN [^-\n]*PRIVATE KEY-----|github_pat_[\w-]{8,}|\bAKIA[A-Z\d]{16}|https?:\/\/[^/\s]+@|(?:authorization|private[-_]key|passwd)\s*[:=]/i
const canShow = (v: string) => !secret.test(v) && redact(v) === v
const sensitivePath =
  /(^|\/)(?:\.env[^/]*|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|\.codex|\.gnupg|id_rsa|id_ed25519|credentials\.json)(?:\/|$)|\.(?:pem|p12|key|pfx|sqlite3?|db)$/i
const ref = (name: string) => 'refs/heads/' + gitBranch.parse(name)
const cleanEnv = {
  PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
  LANG: 'C',
  LC_ALL: 'C',
  HOME: '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ATTR_NOSYSTEM: '1',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
}
const exec = promisify(execFile)
// A small companion to io.git for commands with binary stdin and merge-tree's
// non-fatal exit code 1. Never pass a shell command, inherited environment or stderr.
async function pipe(
  cwd: string,
  args: string[],
  env: Record<string, string>,
  input: Buffer | string = '',
  limit = 8 * MiB,
): Promise<Buffer> {
  const child = exec(
    gitBinary,
    [
      '--no-pager',
      '--no-replace-objects',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'protocol.allow=never',
      '-c',
      'gc.auto=0',
      '-c',
      'core.protectHFS=true',
      ...args,
    ],
    {
      cwd,
      env: { ...cleanEnv, ...env },
      encoding: 'buffer',
      timeout: 45000,
      maxBuffer: limit,
      killSignal: 'SIGKILL',
      windowsHide: true,
    },
  )
  child.child.stdin?.on('error', () => {}).end(input)
  try {
    return (await child).stdout
  } catch (e) {
    const err = e as { code?: number; stdout?: Buffer }
    if (args[0] === 'merge-tree' && err.code === 1 && err.stdout?.length) return err.stdout
    throw new Problem(
      args[0] === 'merge-tree'
        ? '合并预检失败，请检查共同祖先与 Git 版本（需 2.38 或更高版本）。'
        : 'Git 写入未完成，请刷新后核对分支和本地仓库权限。',
    )
  }
}
const run = (ctx: Context, ...args: string[]) => git(ctx.repo, args, ctx.env)
async function objectId(ctx: Context, ...args: string[]) {
  const value = (await run(ctx, ...args)).toString().trim()
  assertHash(value)
  return value
}
async function origin(root: string) {
  const config = await git(root, [
    'config',
    '--local',
    '--no-includes',
    '-z',
    '--get-regexp',
    '^remote\\.origin\\.(url|pushurl)$',
  ]).catch(() => null)
  if (!config) return null
  const values = lines(config)
  if (values.length !== 1 || !canShow(values[0])) return null
  return (
    /^remote\.origin\.url\n(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z\d][a-z\d-]{0,38}\/[a-z\d_-][a-z\d._-]{0,99}?)(?:\.git)?\/?$/i.exec(
      values[0],
    )?.[1] ?? null
  )
}
async function cli() {
  for (const bin of ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']) {
    if (
      await access(bin, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return bin
  }
  return null
}
async function heads(root: string): Promise<GitBranch[]> {
  const bytes = await git(root, [
    'for-each-ref',
    '--format=%(refname:strip=2)%00%(objectname)%00%(HEAD)%00%(worktreepath)%00%(symref)%00',
    'refs/heads/',
  ])
  const rows = bytes.toString().trimEnd().split('\n').filter(Boolean)
  ensure(rows.length <= 3000, '本地分支过多，请先整理仓库。')
  return rows.flatMap((row) => {
    const fields = row.split('\0')
    ensure(fields.length === 6, '仓库含不支持的分支或工作树路径。')
    const [name, oid, head, worktree, symref] = fields
    assertHash(oid)
    if (!gitBranch.safeParse(name).success || symref || !canShow(name)) return []
    return [{ name, oid, checkedOut: !!worktree || head === '*', current: head === '*', delivery: false }]
  })
}
async function checkDestination(ctx: Context, name: string) {
  await run(ctx, 'check-ref-format', ref(name))
  // Reject symlinked metadata, including nested namespace and reflog parents.
  for (const route of ['objects', 'refs/heads/' + name, 'logs/refs/heads/' + name]) {
    let current = ctx.info.identity
    for (const part of route.split('/')) {
      current = join(current, part)
      const stat = await lstat(current).catch((error) => {
        if (!isMissing(error)) throw error
      })
      if (!stat) break
      ensure(
        !stat.isSymbolicLink() && (await realpath(current)) === current,
        'Git 元数据路径含链接或名称冲突。',
      )
    }
  }
}
function choose(branches: GitBranch[], name: string) {
  const branch = branches.find((x) => x.name === name)
  ensure(branch, '分支已不存在或无法安全使用，请刷新。')
  return branch
}
async function mergeFiles(ctx: Context, target: string, source: string, stages: Map<string, Stage>) {
  const [tree, ...rows] = lines(
    await pipe(ctx.repo, ['merge-tree', '--write-tree', '-z', '--no-messages', target, source], ctx.env),
  )
  assertHash(tree)
  for (const row of rows) {
    const match = /^(100644|100755) ([a-f\d]{40,64}) ([123])\t(.+)$/.exec(row)
    ensure(match, '无法解析此类冲突，请使用本机 Git 处理。')
    const [, mode, oid, side, path] = match
    assertHash(oid)
    validateName(path)
    const file = stages.get(path) ?? {}
    if (side !== '1') file[side === '2' ? 'ours' : 'theirs'] = { mode, oid }
    stages.set(path, file)
  }
  ensure(stages.size <= 64, '冲突文件超过 64 个，请分批合并。')
  return tree
}
async function conflicts(ctx: Context, stages: Map<string, Stage>) {
  const result: GitConflict[] = []
  let remaining = MiB
  for (const [path, file] of stages) {
    const read = async (blob?: BlobRef): Promise<GitSide> => {
      if (!blob) return { deleted: true, text: null }
      const hidden = { deleted: false, text: null }
      if (sensitivePath.test(path) || remaining <= 0) return hidden
      const data = await git(
        ctx.repo,
        ['cat-file', 'blob', blob.oid],
        ctx.env,
        Math.min(262144, remaining),
      ).catch(() => null)
      if (!data || data.includes(0)) return hidden
      const text = data.toString('utf8')
      if (!Buffer.from(text).equals(data) || !canShow(text)) return hidden
      remaining -= data.length
      return { deleted: false, text }
    }
    const ours = await read(file.ours),
      theirs = await read(file.theirs)
    ensure(!ours.deleted || !theirs.deleted, '复杂重命名冲突需要在本机处理。')
    result.push({ path, ours, theirs, editable: [ours, theirs].every((x) => x.text !== null || x.deleted) })
  }
  return result
}
async function resolvedTree(ctx: Context, p: Prepared, resolutions: GitResolution[]) {
  const { tree, stages, preview } = p
  ensure(tree, '未找到合并结果。')
  const picks = new Map(resolutions.map((choice) => [choice.index, choice]))
  ensure(resolutions.length === stages.size && picks.size === stages.size, '请逐一处理所有冲突。')
  if (!stages.size) return tree
  await run(ctx, 'read-tree', tree)
  const updates = []
  for (const [index, conflict] of preview.conflicts.entries()) {
    const pick = picks.get(index),
      file = stages.get(conflict.path)!
    ensure(pick, '缺少文件冲突选择。')
    let keep: BlobRef | undefined
    if (pick.use === 'text') {
      ensure(
        conflict.editable && canShow(pick.text) && !/^([<=>|])\1{6}/m.test(pick.text),
        '合并文本包含冲突标记、敏感内容或超出长度限制。',
      )
      const patch = join(ctx.dir, 'resolution-' + index)
      await freshFile(patch, pick.text)
      keep = {
        mode: (file.ours ?? file.theirs)!.mode,
        oid: await objectId(ctx, 'hash-object', '-w', '--no-filters', patch),
      }
    } else keep = file[pick.use]
    updates.push(
      (keep ? keep.mode + ' ' + keep.oid : '0 ' + '0'.repeat(tree.length)) + '\t' + conflict.path + '\0',
    )
  }
  await pipe(ctx.repo, ['update-index', '-z', '--index-info'], ctx.env, updates.join(''))
  const result = await objectId(ctx, 'write-tree')
  await inspectTree(ctx.repo, result, ctx.env)
  return result
}

type Transport = {
  refs: () => Promise<string>
  push: () => Promise<void>
  find: () => Promise<string>
  create: () => Promise<string>
}
// Check the remote a second time after publication. If a previous request
// already pushed exactly this commit, recover without a second push.
export async function publishPull(input: Pull, preview: Preview, remote: Transport) {
  const lookup = async () => {
    const refs = new Map(
      (await remote.refs())
        .trim()
        .split('\n')
        .map((line) => {
          const [hash, name] = line.split('\t')
          return [name, hash]
        }),
    )
    ensure(refs.get(ref(input.target)) === preview.onto, 'GitHub 目标分支和本机不一致，请同步后重试。')
    const existing = refs.get(ref(input.source))
    ensure(!existing || existing === preview.from, 'GitHub 已存在同名分支且内容不同，未覆盖。')
    return existing
  }
  if (!(await lookup())) {
    await remote.push()
    ensure(await lookup(), '请在 GitHub 核对推送结果。')
  }
  const link = ((await remote.find()) || (await remote.create())).trim()
  const prefix = 'https://github.com/' + preview.remote + '/pull/'
  ensure(
    link.toLowerCase().startsWith(prefix.toLowerCase()) && /^\d+$/.test(link.slice(prefix.length)),
    '请在 GitHub 核对创建结果。',
  )
  return link
}
async function sendPull(ctx: Context, input: Pull, preview: Preview, guard: () => void) {
  const { gh, remote } = ctx
  ensure(gh && remote, '请先配置 GitHub origin 并安装、登录 gh。')
  const env = {
    HOME: homedir(),
    GH_HOST: 'github.com',
    GH_PROMPT_DISABLED: '1',
    GH_NO_UPDATE_NOTIFIER: '1',
    GH_PAGER: 'cat',
  }
  const url = 'https://github.com/' + remote + '.git'
  const github = async (...args: string[]) => {
    guard()
    return (
      await exec(gh, args, {
        cwd: ctx.dir,
        timeout: 30000,
        killSignal: 'SIGKILL',
        maxBuffer: 8192,
        env: { ...cleanEnv, ...env },
      })
    ).stdout.trim()
  }
  // Both commands operate on a clean, server-owned bare repo. Never honor
  // .git/config URL rewrites, proxy settings, helpers or push hooks from the project.
  const network = async (...args: string[]) => {
    guard()
    return (
      await git(
        ctx.repo,
        [
          '-c',
          'protocol.https.allow=always',
          '-c',
          'http.followRedirects=false',
          '-c',
          'credential.helper=' + gh + ' auth git-credential',
          ...args,
        ],
        { ...ctx.env, ...env },
      )
    ).toString()
  }
  const source = ref(input.source)
  try {
    await github('auth', 'status', '--hostname', 'github.com')
    return await publishPull(input, preview, {
      refs: () => network('ls-remote', '--refs', url, ref(input.target), source),
      push: async () => {
        // Empty lease only permits creation. Never overwrite an existing remote ref.
        await network(
          'push',
          '--no-verify',
          '--force-with-lease=' + source + ':',
          url,
          preview.from + ':' + source,
        )
      },
      find: () =>
        github(
          'pr',
          'list',
          '--repo',
          remote,
          '--base',
          input.target,
          '--head',
          input.source,
          '--state',
          'open',
          '--json',
          'url',
          '--limit',
          '1',
          '--jq',
          '.[0].url // empty',
        ),
      create: () =>
        github(
          'api',
          '--method',
          'POST',
          'repos/' + remote + '/pulls',
          '-f',
          'base=' + input.target,
          '-f',
          'head=' + input.source,
          '-f',
          'title=' + input.title,
          '-f',
          'body=' + input.body,
          '--jq',
          '.html_url',
        ),
    })
  } catch (error) {
    if (error instanceof Problem) throw error
    throw new Problem('GitHub 暂未确认结果。请检查 gh 登录、仓库权限和网络，核对远端分支与 PR 后重试。')
  }
}
async function updateBranch(
  ctx: Context,
  input: Exclude<GitIntent, Pull>,
  p: Prepared,
  choices: GitResolution[],
  verify: () => Promise<void>,
) {
  let next = p.preview.from
  if (input.kind === 'commit' || input.kind === 'merge') {
    const tree = await resolvedTree(ctx, p, choices)
    const parents = p.preview.onto ? [p.preview.onto, next] : [next]
    next = await objectId(
      ctx,
      'commit-tree',
      tree,
      ...parents.flatMap((parent) => ['-p', parent]),
      '-m',
      input.title,
    )
    // Copy only newly reachable objects. Neither the scratch index nor a
    // conflicted intermediate result is written to the user's repository.
    const pack = await pipe(
      ctx.repo,
      ['pack-objects', '--stdout', '--window=0', '--revs'],
      ctx.env,
      [next, ...parents.map((x) => '^' + x), ''].join('\n'),
      32 * MiB,
    )
    await verify()
    await pipe(
      ctx.repo,
      ['unpack-objects', '-q'],
      { GIT_OBJECT_DIRECTORY: join(ctx.info.identity, 'objects') },
      pack,
    )
  }
  await checkDestination(ctx, input.branch)
  await verify()
  const dest = ref(input.branch)
  const changes = ['start']
  for (const [name, oid] of p.checks) if (name !== dest) changes.push('verify ' + name + ' ' + oid)
  changes.push(
    input.kind === 'delete'
      ? 'delete ' + dest + ' ' + p.preview.from
      : 'update ' + dest + ' ' + next + ' ' + (p.checks.get(dest) ?? '0'.repeat(next.length)),
  )
  await pipe(
    ctx.root,
    ['update-ref', '--no-deref', '--stdin'],
    owner,
    [...changes, 'prepare', 'commit', ''].join('\n'),
  )
  return next
}
const cols = 'id,kind,branch,target,object_id,url,state,created_at'
export class GitIntegration {
  private tickets = new Map<string, Pending>()
  constructor(private readonly offices: Offices) {}
  private get store() {
    return this.offices.store
  }
  async state(w: string, id: string): Promise<GitState> {
    const { root, info } = await this.offices.inspect(w, id, true)
    const [branches, remote, gh] = await Promise.all([heads(root.rootPath), origin(root.rootPath), cli()])
    const s = this.store
    ensure(s.version >= 4, '请完成数据库升级后使用 Git 管理。')
    const deliveries = s.all<{ branch: string; objectId: string }>(
      "SELECT branch,object_id FROM git_operations WHERE workspace_id=? AND root_id=? AND kind='commit' AND state='completed'",
      w,
      id,
    )
    const known = new Set(deliveries.map((x) => x.branch + ' ' + x.objectId))
    for (const branch of branches) branch.delivery = known.has(branch.name + ' ' + branch.oid)
    const entries = s.all<GitEntry>(
      'SELECT ' +
        cols +
        ' FROM git_operations WHERE workspace_id=? AND root_id=? ORDER BY created_at DESC,rowid DESC LIMIT 24',
      w,
      id,
    )
    return { branches, base: info.base, dirty: info.dirty, remote, github: !!gh, entries }
  }
  private evidence(w: string, id: string, taskId: string, revisionId: string) {
    const s = this.store,
      vault = new Vault(s),
      task = s.task(w, taskId)
    ensure(
      task.status === 'accepted' &&
        task.currentRevisionId === revisionId &&
        task.acceptedBy === 'local-owner',
      '仅可使用本机拥有者已验收的最新交付。',
    )
    const v = s.revision(taskId, revisionId)
    ensure(v.sourceRunId && v.patchRef, '缺少本版交付证据。')
    const source = s.job(w, v.sourceRunId)
    ensure(
      source.taskId === taskId &&
        source.rootId === id &&
        source.kind === 'implementation' &&
        source.status === 'completed' &&
        source.base === v.baseCommit,
      '此交付与所选仓库或基线不匹配。',
    )
    const { suite, checks } = vault.latest(task, revisionId)
    const required = JSON.parse(task.acceptanceJson) as string[]
    ensure(
      required.length &&
        required.every((name) => checks.some((c) => c.caseId === name && c.status === 'passed')),
      '最新一轮验收检查不完整。',
    )
    const proof = (kind: string, runId: string | null, fileId?: string) => {
      const row = s.need<{ id: string }>(
        'SELECT id FROM artifacts WHERE revision_id=? AND kind=? AND run_id IS ? AND (? IS NULL OR id=?)',
        revisionId,
        kind,
        runId,
        fileId ?? null,
        fileId ?? null,
      )
      return vault.get(w, row.id).bytes
    }
    const report = s.need<{ artifactId: string; runId: string }>(
      'SELECT r.artifact_id,a.run_id FROM reports r JOIN artifacts a ON a.id=r.artifact_id WHERE r.suite_id=?',
      suite.id,
    )
    const writer = s.job(w, report.runId)
    ensure(
      writer.taskId === taskId &&
        writer.revisionId === revisionId &&
        writer.mode === 'report' &&
        writer.status === 'completed',
      '验收报告与当前版本不匹配。',
    )
    proof('report', writer.id, report.artifactId)
    for (const name of required)
      if (/^(?:page[2-4]\.)?(?:desktop|mobile)$/.test(name)) proof('screenshot.' + name, suite.id)
    return { v, patch: proof('patch', null, v.patchRef) }
  }
  private async prepare(w: string, id: string, ctx: Context, input: GitIntent): Promise<Prepared> {
    const dest = input.kind === 'pull' ? input.source : input.branch
    ensure(
      canShow(dest) &&
        (!('title' in input) || canShow(input.title)) &&
        (input.kind !== 'pull' || canShow(input.body)),
      '分支、标题或正文含有疑似敏感信息。',
    )
    await checkDestination(ctx, dest)
    const checks = new Map<string, string>(),
      stages = new Map<string, Stage>()
    const get = (name: string) => {
      const found = choose(ctx.branches, name)
      checks.set(ref(name), found.oid)
      return found
    }
    const existing = ctx.branches.find((x) => x.name.toLowerCase() === dest.toLowerCase())
    if (input.kind !== 'pull') {
      if (input.kind === 'delete' || (input.kind === 'merge' && dest === input.target)) {
        ensure(
          existing?.name === dest && !existing.checkedOut,
          '目标正在工作树中使用，或已不存在。请改用新分支保存结果。',
        )
      } else ensure(!existing, '已存在同名分支，请使用新名称。')
    }
    let tree: string | null = null,
      revisionId: string | null = null
    const preview: Preview = {
      branch: dest,
      from: ctx.info.base,
      onto: null,
      changed: [],
      conflicts: [],
      remote: null,
    }
    if (input.kind === 'commit') {
      const { v, patch } = this.evidence(w, id, input.taskId, input.revisionId)
      revisionId = v.id
      ensure(v.baseCommit === ctx.info.base, '交付基线与当前 HEAD 不同，请在原基线上操作或重新派单。')
      const path = join(ctx.dir, 'delivery.patch')
      await freshFile(path, patch)
      await run(ctx, 'read-tree', v.baseCommit)
      await run(ctx, 'apply', '--cached', '--binary', '--whitespace=nowarn', '--', path)
      tree = await objectId(ctx, 'write-tree')
      ensure((await inspectTree(ctx.repo, tree, ctx.env)) === v.treeHash, '重建内容和验收版本不符。')
    } else if (input.kind === 'delete') {
      preview.from = get(dest).oid
      const current = ctx.branches.find((x) => x.current)
      ensure(
        current &&
          get(current.name).oid === ctx.info.base &&
          (await objectId(ctx, 'merge-base', ctx.info.base, preview.from)) === preview.from,
        '仅允许删除已合并到当前分支的空闲分支。',
      )
      preview.onto = ctx.info.base
    } else {
      preview.from = get(input.source).oid
      if (input.kind === 'merge' || input.kind === 'pull') {
        const target = (preview.onto = get(input.target).oid)
        const ancestor = await objectId(ctx, 'merge-base', target, preview.from)
        ensure(ancestor !== preview.from, '来源分支已包含在目标中，无需合并。')
        if (input.kind === 'pull') {
          ensure(ctx.remote, '请先配置唯一的 GitHub origin，移除额外的推送地址。')
          ensure(ctx.gh, '未找到 GitHub CLI。请安装 gh 并在终端执行 gh auth login，或手动发起 PR。')
          preview.remote = ctx.remote
          const row = this.store.need<{ taskId: string; revisionId: string }>(
            "SELECT v.task_id,g.revision_id FROM git_operations g JOIN revisions v ON g.revision_id=v.id WHERE g.workspace_id=? AND g.root_id=? AND g.kind='commit' AND g.state='completed' AND g.branch=? AND g.object_id=? ORDER BY g.created_at DESC LIMIT 1",
            w,
            id,
            dest,
            preview.from,
          )
          const { v } = this.evidence(w, id, row.taskId, row.revisionId)
          revisionId = v.id
          const parents = (await run(ctx, 'show', '--no-patch', '--format=%P', preview.from))
            .toString()
            .trim()
          ensure(
            parents === v.baseCommit &&
              ancestor === v.baseCommit &&
              (await inspectTree(ctx.repo, preview.from, ctx.env)) === v.treeHash,
            '仅可推送从目标分支派生、已验收的单次本地交付。',
          )
          preview.changed = JSON.parse(v.filesJson)
        } else {
          await inspectTree(ctx.repo, target, ctx.env)
          await inspectTree(ctx.repo, preview.from, ctx.env)
          tree = await mergeFiles(ctx, target, preview.from, stages)
          await inspectTree(ctx.repo, tree, ctx.env)
          preview.conflicts = await conflicts(ctx, stages)
        }
      }
    }
    if (tree) {
      preview.changed = lines(
        await run(
          ctx,
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-renames',
          '--name-only',
          '-z',
          preview.onto ?? preview.from,
          tree,
          '--',
        ),
      )
      ensure(preview.changed.length <= 1000, '一次最多支持 1000 个变更文件。')
      if (input.kind === 'commit')
        ensure(
          preview.changed.length &&
            JSON.stringify(preview.changed) ===
              this.store.revision(input.taskId, input.revisionId).filesJson,
          '交付文件列表不一致。',
        )
    }
    for (const path of [...preview.changed, ...stages.keys()]) {
      validateName(path)
      ensure(canShow(path), '文件路径含敏感信息。')
    }
    return { tree, preview, stages, checks, revisionId }
  }

  private async inspect(w: string, id: string) {
    const { root, info } = await this.offices.inspect(w, id, true)
    ensure(!info.dirty, '工作区或暂存区有未提交改动，请先在本机整理后刷新。')
    const [branches, remote, gh] = await Promise.all([heads(root.rootPath), origin(root.rootPath), cli()])
    return { root: root.rootPath, info, branches, remote, gh, version: this.store.office(w).version }
  }
  private async scratch<T>(
    w: string,
    id: string,
    input: GitIntent,
    fn: (ctx: Context, p: Prepared, digest: string) => Promise<T>,
  ) {
    return this.offices.withRoots(w, [id], async () => {
      const dir = await mkdtemp(join(tmpdir(), 'pine-integration-'))
      try {
        const view = await this.inspect(w, id)
        const repo = join(dir, 'meta')
        await git(dir, [
          'init',
          '--quiet',
          '--bare',
          '--template=',
          '--object-format=' + (view.info.base.length === 40 ? 'sha1' : 'sha256'),
          repo,
        ])
        const ctx = {
          ...view,
          dir,
          repo,
          env: { ...owner, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(view.info.identity, 'objects') },
        }
        const prepared = await this.prepare(w, id, ctx, input)
        const digest = sha(
          JSON.stringify([view, input, prepared.preview, prepared.tree, [...prepared.stages]]),
        )
        return await fn(ctx, prepared, digest)
      } catch (error) {
        if (error instanceof Problem) throw error
        throw new Problem('Git 未完成操作，请刷新并检查仓库、文件权限、分支名称及共同祖先。')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    })
  }
  plan(w: string, id: string, input: GitIntent) {
    const generation = requireRunning(this.store)
    return this.scratch(w, id, input, async (_, p, digest): Promise<GitPlan> => {
      const ticket = uid(),
        expires = Date.now() + 5 * 60_000
      for (const [key, item] of this.tickets)
        if (item.expires < Date.now() || this.tickets.size >= 64) this.tickets.delete(key)
      requireRunning(this.store, generation)
      this.tickets.set(ticket, { w, id, intent: input, expires, digest, generation })
      return { ...p.preview, ticket, expires }
    })
  }
  async apply(w: string, id: string, body: GitApproval) {
    const s = this.store,
      op = 'git:' + id
    this.offices.root(w, id, true)
    const entry = () =>
      s.need<GitEntry>(
        'SELECT ' + cols + ' FROM git_operations WHERE workspace_id=? AND root_id=? AND id=?',
        w,
        id,
        body.commandId,
      )
    if (s.replay(w, op, body)) return entry()
    const pending = this.tickets.get(body.ticket)
    ensure(
      pending && pending.id === id && pending.w === w && pending.expires > Date.now(),
      '预检已失效或已使用，请重新预检。',
    )
    const guard = () => requireRunning(s, pending.generation)
    guard()
    this.tickets.delete(body.ticket)
    const input = pending.intent
    return this.scratch(w, id, input, async (ctx, p, digest) => {
      ensure(digest === pending.digest && body.branch === p.preview.branch, changed)
      ensure(body.resolutions.length === p.stages.size, '确认的冲突文件数和预检不一致。')
      const { dir: _, repo: __, env: ___, ...view } = ctx
      const verify = async () => {
        ensure(JSON.stringify(view) === JSON.stringify(await this.inspect(w, id)), changed)
        guard()
        ensure(pending.expires > Date.now(), '预检已过期，请重新确认。')
      }
      await verify()
      // Persist the one-use command receipt before performing a non-transactional
      // Git/GitHub side effect. A crash leaves an explicit unknown result.
      const cmd = s.command(w, op, body, () => {
        s.run(
          "INSERT INTO git_operations(id,workspace_id,root_id,revision_id,kind,branch,target,object_id,state,created_at) VALUES(?,?,?,?,?,?,?,?,'unconfirmed',?)",
          body.commandId,
          w,
          id,
          p.revisionId,
          input.kind,
          body.branch,
          'target' in input ? input.target : null,
          p.preview.from,
          Date.now(),
        )
        return { id: body.commandId }
      })
      if (cmd.replay) return entry()
      const finish = (state: GitEntry['state'], oid: string, url: string | null) => {
        s.transaction(() => {
          s.run(
            'UPDATE git_operations SET state=?,object_id=?,url=? WHERE id=? AND workspace_id=? AND root_id=?',
            state,
            oid,
            url,
            body.commandId,
            w,
            id,
          )
          s.event(
            w,
            'git.' + state,
            actionText[input.kind] + (state === 'completed' ? '完成' : '待核对') + ' · ' + body.branch,
            input.kind === 'commit' ? input.taskId : undefined,
          )
        })
      }
      let oid = p.preview.from,
        url: string | null = null
      try {
        if (input.kind === 'pull') url = await sendPull(ctx, input, p.preview, guard)
        else oid = await updateBranch(ctx, input, p, body.resolutions, verify)
      } catch (error) {
        finish(input.kind === 'pull' ? 'unconfirmed' : 'failed', oid, null)
        throw error
      }
      finish('completed', oid, url)
      return entry()
    })
  }
}
