import { files, seedSample, writeSample } from './storefront.js'
import { dirname, join } from 'node:path'
import { lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { git, privateDir } from './git-cli.js'
import { directory, fixedFile, freshFile } from './io.js'

const signature = 'pine-storefront-v1'
export async function createSample(root: string): Promise<void> {
  const cwd = await directory(root)
  const marker = join(cwd, '.git', 'pine-storefront')
  if ((await readdir(cwd)).length) {
    if (
      !(await lstat(join(cwd, '.git')).catch(() => undefined))?.isDirectory() ||
      (await fixedFile(marker, 128).catch(() => undefined))?.toString('utf8') !== signature
    ) {
      throw new Error('示例目录已包含其他文件，已保留原内容')
    }
    const { inspectRepo } = await import('./git.js')
    await inspectRepo(cwd)
    return
  }
  // Keep the visible sample empty until the commit is complete. A failed
  // first launch can safely be retried without deleting any existing project.
  const staged = await mkdtemp(join(dirname(cwd), '.pine-install-'))
  try {
    await git(staged, ['init', '--quiet', '--template=', '--initial-branch=main'])
    await seedSample(staged)
    await git(staged, ['add', '--', ...files])
    await git(staged, ['commit', '--quiet', '--no-verify', '-m', '松林周末徒步路线指南 · 商品页基线'], {
      GIT_AUTHOR_NAME: 'Pine Office',
      GIT_AUTHOR_EMAIL: 'studio@pine.invalid',
      GIT_COMMITTER_NAME: 'Pine Office',
      GIT_COMMITTER_EMAIL: 'studio@pine.invalid',
    })
    await freshFile(join(staged, '.git', 'pine-storefront'), signature)
    await rename(staged, cwd)
  } catch (error) {
    await rm(staged, { recursive: true, force: true })
    throw error
  }
}

export async function applySample(cwd: string, fix: boolean): Promise<void> {
  const { managed } = await import('./git.js')
  const copy = await managed(cwd)
  const marker = join(copy.root, '.git', 'pine-storefront')
  if ((await fixedFile(marker, 128)).toString('utf8') !== signature)
    throw new Error('练习仅可在内置项目中执行')
  return writeSample(copy.cwd, fix, privateDir(copy.cwd))
}
