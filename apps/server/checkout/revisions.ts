import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { rm } from 'node:fs/promises'
import { git, lines, privateDir } from './git-cli.js'
import { outside, fixedFile, freshFile, patchLimit, validateName } from './io.js'
import { type Copy, inspectFiles, inspectTree, managed, rebuild } from './git.js'

export async function baselineDigest(cwd: string, base: string): Promise<string> {
  const copy = await managed(cwd, base)
  return inspectTree(copy.repo, copy.base)
}

function forbidden(name: string) {
  const lower = name.toLowerCase()
  return (
    /(^|\/)(?:\.env(?:\.(?!example$|sample$).*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|\.codex|\.gnupg|id_rsa|id_ed25519|credentials\.json)(?:\/|$)/.test(
      lower,
    ) || /\.(?:pem|p12|key|pfx|sqlite|sqlite3|db)$/.test(lower)
  )
}

async function snapshot(copy: Copy) {
  await inspectFiles(copy.cwd)
  const index = join(privateDir(copy.cwd), randomUUID() + '.index')
  const env = { GIT_INDEX_FILE: index }
  const run = (...args: string[]) =>
    git(copy.cwd, ['--git-dir=' + copy.repo, '--work-tree=' + copy.cwd, ...args], env)
  try {
    // Always derive the candidate from the pinned commit and actual filesystem.
    // The agent's staging area, branch and potential intermediate commits are irrelevant.
    await run('read-tree', copy.base)
    await run('add', '--all', '--', '.')
    const tree = (await run('write-tree')).toString('utf8').trim()
    const files = lines(
      await run(
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '--name-only',
        '-z',
        copy.base,
        tree,
        '--',
      ),
    )
    if (files.length > 1000) throw new Error('单次交付最多支持一千个变更文件')
    for (const path of files) {
      validateName(path)
      if (forbidden(path)) throw new Error('变更包含凭据、密钥或本地数据库，请移除后再交付')
    }
    const digest = await inspectTree(copy.repo, tree)
    return { files, tree, digest }
  } finally {
    await rm(index, { force: true })
  }
}

/**
 * Restore onto a separately created, clean copy only. git apply validates paths
 * and expected base objects. The tree digest, not just git's return code,
 * determines whether this is the candidate we intend to verify.
 */
export async function restore(cwd: string, base: string, patch: string, digest: string): Promise<void> {
  const copy = await managed(cwd, base)
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('候选摘要无效')
  if ((await snapshot(copy)).files.length) throw new Error('还原补丁需要独立干净的工作副本')
  const bytes = await fixedFile(patch, patchLimit)
  if (!bytes.length) throw new Error('补丁内容为空')
  // An exclusive copy closes the window between validation and the Git call.
  const checked = join(privateDir(copy.cwd), randomUUID() + '.patch')
  await freshFile(checked, bytes)
  try {
    await git(copy.cwd, ['apply', '--index', '--binary', '--whitespace=nowarn', '--', checked])
    const result = await snapshot(copy)
    if (!result.files.length || result.digest !== digest)
      throw new Error('重建内容和冻结版本摘要不一致，无法继续验证')
  } finally {
    await rm(checked, { force: true })
  }
}

export async function freeze(cwd: string, base: string, artifactDir: string) {
  const copy = await managed(cwd, base)
  const { tree, digest, files } = await snapshot(copy)
  if (!files.length) throw new Error('本轮未产生可交付的文件变更')
  const bytes = await git(copy.repo, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--binary',
    '--no-color',
    '--full-index',
    base,
    tree,
    '--',
  ])
  if (!bytes.length) throw new Error('未生成有效补丁')
  const dir = await outside(artifactDir, copy.root, copy.cwd, privateDir(copy.cwd))
  const patch = join(dir, 'changes.patch')
  await freshFile(patch, bytes)
  const clean = await rebuild(copy, join(dirname(copy.cwd), 'verify-' + randomUUID()))
  await restore(clean.cwd, base, patch, digest)
  return { digest, files, patch, verifiedDir: clean.cwd }
}
