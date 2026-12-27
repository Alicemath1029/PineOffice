import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import {
  MiB,
  assertHash,
  outside,
  fileDigest,
  fixedFile,
  freshFile,
  git,
  inside,
  isMissing,
  lines,
  privateDir,
  realDir,
  validateName,
} from './io.js'

export type Repository = {
  base: string
  dirty: boolean
  fingerprint: string
  /** Common Git directory, for server-side identity checks only. */
  identity: string
}

export type Copy = { cwd: string; repo: string; root: string; base: string }
const maxFiles = 30_000
const maxSize = 256 * MiB

function alternates(source: string) {
  if (source.includes(':') || /[\n\r"]/.test(source)) throw new Error('Git 存储目录名含不受支持的字符')
  return { GIT_ALTERNATE_OBJECT_DIRECTORIES: join(source, 'objects') }
}

async function initialize(target: string, base: string) {
  assertHash(base)
  await git(dirname(target), [
    'init',
    '--quiet',
    '--bare',
    '--template=',
    '--initial-branch=pine',
    '--object-format=' + (base.length === 40 ? 'sha1' : 'sha256'),
    target,
  ])
  // Only the chosen revision, never the original branch history or remotes.
  await freshFile(join(target, 'shallow'), base + '\n')
}

/**
 * Git status with the source tree read-only. The source's hooks, smudge/clean
 * filters, aliases and index updates are deliberately outside of this process.
 */
export async function inspectRepo(root: string): Promise<Repository> {
  const source = await realDir(root)
  const marker = await lstat(join(source, '.git')).catch(() => undefined)
  if (!marker?.isFile() && !marker?.isDirectory()) throw new Error('请选择已提交过的 Git 仓库根目录')
  const result = await git(source, [
    'rev-parse',
    '--show-toplevel',
    '--git-common-dir',
    '--git-path',
    'index',
    'HEAD',
  ])
  const entries = result.toString('utf8').replace(/\n$/, '').split('\n')
  if (entries.length !== 4 || (await realpath(entries[0])) !== source)
    throw new Error('请登记完整 Git 根目录')
  const identity = await realDir(resolve(source, entries[1]))
  const base = entries[3]
  assertHash(base)
  const scratch = await mkdtemp(join(tmpdir(), 'pine-status-'))
  try {
    const repo = join(scratch, 'meta')
    const env = alternates(identity)
    await initialize(repo, base)
    await git(repo, ['update-ref', 'HEAD', base], env)
    const fingerprint = createHash('sha256').update(base)
    const sourceIndex = await fixedFile(resolve(source, entries[2]), 32 * MiB).catch((error: unknown) => {
      if (!isMissing(error)) throw error
      return undefined
    })
    if (sourceIndex) await freshFile(join(repo, 'index'), sourceIndex)
    const changes = await git(
      source,
      [
        '--git-dir=' + repo,
        '--work-tree=' + source,
        'status',
        '--porcelain=v1',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--ignore-submodules=all',
      ],
      env,
    )
    fingerprint.update(changes)
    // Include tracked, staged and untracked content in the conflict check. Git
    // may change timestamps in its own index when the user only views status.
    const stagedTree = await git(repo, ['ls-files', '-s', '-z'], env)
    fingerprint.update(stagedTree)
    const paths = lines(changes)
    if (paths.length > maxFiles) throw new Error('原仓库改动过多，请先提交或整理')
    let size = 0
    for (const line of paths) {
      const name = line.slice(3)
      validateName(name)
      if (line[1] === 'D' || line.startsWith('D ')) continue
      const file = join(source, name)
      const stat = await lstat(file)
      if (!stat.isFile() || stat.nlink !== 1) throw new Error('请先处理仓库中的非常规文件或链接')
      size += stat.size
      if (size > maxSize) throw new Error('未提交文件过大，请先整理仓库')
      fingerprint.update(JSON.stringify([name, stat.mode])).update(await fileDigest(file, stat.size))
    }
    return { identity, base, dirty: changes.length > 0, fingerprint: fingerprint.digest('hex') }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

function authorized(mode: string) {
  return mode === '100644' || mode === '100755'
}

/** Bound both the number and expanded size of files before ever checking them out. */
export async function inspectTree(repo: string, tree: string, env: Record<string, string> = {}) {
  assertHash(tree)
  const bytes = await git(repo, ['ls-tree', '-l', '-r', '-z', tree], env)
  const records = lines(bytes)
  if (records.length > maxFiles) throw new Error('项目超出三万文件上限')
  let size = 0
  for (const record of records) {
    const [mode, type, , length] = record.slice(0, record.indexOf('\t')).split(/ +/)
    const path = record.slice(record.indexOf('\t') + 1)
    validateName(path)
    if (!authorized(mode) || type !== 'blob' || !/^\d+$/.test(length))
      throw new Error('该项目包含不支持的链接、子模块或未知文件类型')
    size += Number(length)
    if (size > maxSize) throw new Error('项目展开后超过 256 MiB 上限')
  }
  return createHash('sha256').update(bytes).digest('hex')
}

/** Preflight every candidate before staging. Includes ignored paths to prevent link escapes. */
export async function inspectFiles(cwd: string) {
  let count = 0,
    size = 0
  const visit = async (sub: string) => {
    for (const entry of await readdir(join(cwd, sub), { withFileTypes: true })) {
      if (!sub && entry.name === '.git') continue
      const name = sub ? sub + '/' + entry.name : entry.name
      validateName(name)
      if (++count > 2 * maxFiles) throw new Error('候选文件过多')
      if (entry.isDirectory()) {
        await visit(name)
        continue
      }
      if (!entry.isFile()) throw new Error('交付中包含链接或不受支持的文件类型')
      const stat = await lstat(join(cwd, name))
      size += stat.size
      if (!stat.isFile() || stat.nlink !== 1 || size > maxSize)
        throw new Error('文件存在链接或总大小超过 256 MiB')
    }
  }
  await visit('')
}

async function detached(root: string, source: string, base: string, dest: string): Promise<Copy> {
  const parent = await outside(dirname(resolve(dest)), root, source)
  const cwd = join(parent, basename(resolve(dest)))
  const metadata = privateDir(cwd)
  if (
    [cwd, metadata].some(
      (path) => inside(root, path) || inside(path, root) || inside(source, path) || inside(path, source),
    )
  ) {
    throw new Error('执行副本与仓库目录不得重叠')
  }
  const existing = await lstat(cwd).catch((error: unknown) => {
    if (!isMissing(error)) throw error
    return undefined
  })
  if (existing && (!existing.isDirectory() || (await readdir(cwd)).length))
    throw new Error('执行副本需要独立空目录')
  await mkdir(metadata, { mode: 0o700 })
  const repo = join(metadata, 'objects.git')
  const env = alternates(source)
  await initialize(repo, base)
  await inspectTree(repo, base, env)
  await git(repo, ['update-ref', 'HEAD', base], env)
  // A one-time local object copy. No alternates, hardlinks, source Git config,
  // remotes, hooks or writable parent repository survive into the execution tree.
  await git(repo, ['repack', '-a', '-q'], env)
  await git(repo, ['worktree', 'add', '--quiet', '--detach', cwd, base])
  const marker = (await fixedFile(join(cwd, '.git'), 4096)).toString('utf8')
  await freshFile(join(metadata, 'owner.json'), JSON.stringify({ cwd, root, base, marker }))
  return { cwd, repo, root, base }
}

export async function checkout(root: string, dest: string, expectedBase?: string) {
  const info = await inspectRepo(root)
  if (expectedBase !== undefined && expectedBase !== info.base)
    throw new Error('基线提交已改变，请刷新后重新确认')
  await detached(await realpath(root), info.identity, info.base, dest)
  return { base: info.base, dirty: info.dirty, fingerprint: info.fingerprint }
}

export function rebuild(copy: Copy, dest: string) {
  return detached(copy.root, copy.repo, copy.base, dest)
}

export async function managed(path: string, base?: string): Promise<Copy> {
  const cwd = await realDir(path)
  const metadata = await realDir(privateDir(cwd))
  const repo = await realDir(join(metadata, 'objects.git'))
  const data = JSON.parse((await fixedFile(join(metadata, 'owner.json'), 16 * 1024)).toString('utf8'))
  const marker = (await fixedFile(join(cwd, '.git'), 4096)).toString('utf8')
  if (
    data.cwd !== cwd ||
    data.marker !== marker ||
    typeof data.root !== 'string' ||
    inside(data.root, cwd) ||
    !marker.startsWith('gitdir: ' + join(repo, 'worktrees') + '/') ||
    (base !== undefined && data.base !== base)
  ) {
    throw new Error('副本身份或基线不匹配，已保留现场')
  }
  assertHash(data.base)
  return { cwd, repo, root: data.root, base: data.base }
}

// Only invoke after a confirmed terminal outcome and persisted delivery. This
// function can never clean a path merely because its basename looks familiar.
export async function cleanup(root: string, dest: string): Promise<void> {
  const copy = await managed(dest)
  if (copy.root !== (await realDir(root)) || inside(copy.cwd, copy.root))
    throw new Error('禁止清理其他仓库的副本')
  await rm(copy.cwd, { recursive: true })
  await rm(privateDir(copy.cwd), { recursive: true })
}
