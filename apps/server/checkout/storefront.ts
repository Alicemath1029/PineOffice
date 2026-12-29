import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { rename } from 'node:fs/promises'
import { MiB, fixedFile, freshFile, isMissing } from './io.js'
export const files = ['index.html', 'style.css', 'trail.woff2', 'latin.woff2', 'README.md', 'OFL.txt']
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

export async function seedSample(dir: string) {
  for (const file of files) await freshFile(join(dir, file), await bundled(file))
}

// This replay is only available in the explicitly labelled local exercise.
// Real model requests never pass through this routine.
const partial = '@media (max-width: 900px) {\n  h1 { font-size: 37px; }\n}\n'
const correct =
  '@media (max-width: 900px) {\n  h1 {\n    white-space: normal;\n    overflow: visible;\n    text-overflow: clip;\n    max-width: 6.1em;\n  }\n}\n'

export async function writeSample(cwd: string, fix: boolean, tempDir = cwd) {
  const path = join(cwd, 'style.css')
  const css = (await fixedFile(path, MiB)).toString('utf8')
  const original = (await bundled('style.css')).toString('utf8')
  if (![original, original + partial, original + correct].includes(css)) {
    throw new Error('样例样式已自定义，练习不会覆盖已有改动')
  }
  const replacement = join(tempDir, randomUUID() + '.css')
  await freshFile(replacement, original + (fix ? correct : partial))
  await rename(replacement, path)
}
