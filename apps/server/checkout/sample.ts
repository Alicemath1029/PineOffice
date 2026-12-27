import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { lstat, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { MiB, directory, fixedFile, freshFile, git, isMissing, privateDir } from './io.js'
import { inspectRepo, managed } from './git.js'

const files = ['index.html', 'style.css', 'trail.woff2', 'latin.woff2', 'README.md', 'OFL.txt']
const signature = 'pine-storefront-v1'
const bundle = [
  fileURLToPath(new URL('../../../fixtures/storefront/', import.meta.url)),
  fileURLToPath(new URL('../../../../fixtures/storefront/', import.meta.url)),
]

async function bundled(name: string) {
  for (const base of bundle) {
    const file = join(base, name)
    try {
      return await fixedFile(file, 2 * MiB)
    } catch (error) {
      if (!isMissing(error)) throw error
    }
  }
  throw new Error('找不到内置商品页资源，请重新安装完整项目')
}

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
    await inspectRepo(cwd)
    return
  }
  // Keep the visible sample empty until the commit is complete. A failed
  // first launch can safely be retried without deleting any existing project.
  const staged = await mkdtemp(join(dirname(cwd), '.pine-install-'))
  try {
    await git(staged, ['init', '--quiet', '--template=', '--initial-branch=main'])
    for (const file of files) await freshFile(join(staged, file), await bundled(file))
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

// This replay is only available in the explicitly labelled local exercise.
// Real model requests never pass through this routine.
const partial = '@media (max-width: 900px) {\n  h1 { font-size: 37px; }\n}\n'
const correct =
  '@media (max-width: 900px) {\n  h1 {\n    white-space: normal;\n    overflow: visible;\n    text-overflow: clip;\n    max-width: 6.1em;\n  }\n}\n'

export async function applySample(cwd: string, fix: boolean): Promise<void> {
  const copy = await managed(cwd)
  const marker = join(copy.root, '.git', 'pine-storefront')
  if ((await fixedFile(marker, 128)).toString('utf8') !== signature)
    throw new Error('练习仅可在内置项目中执行')
  const path = join(copy.cwd, 'style.css')
  const css = (await fixedFile(path, MiB)).toString('utf8')
  const original = (await bundled('style.css')).toString('utf8')
  if (![original, original + partial, original + correct].includes(css)) {
    throw new Error('样例样式已自定义，练习不会覆盖已有改动')
  }
  const replacement = join(privateDir(copy.cwd), randomUUID() + '.css')
  await freshFile(replacement, original + (fix ? correct : partial))
  await rename(replacement, path)
}
