import { join } from 'node:path'
import { readdir, lstat } from 'node:fs/promises'
import { MiB, validateName } from './io.js'
const maxFiles = 30_000
const maxSize = 256 * MiB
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
