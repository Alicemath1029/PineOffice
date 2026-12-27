import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, mkdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const MiB = 1024 * 1024
export const patchLimit = 8 * MiB
export const gitBinary = process.platform === 'darwin' ? '/usr/bin/git' : 'git'
export const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

export function inside(root: string, candidate: string): boolean {
  const sub = relative(root, candidate)
  return !isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep)
}

export async function realDir(dir: string): Promise<string> {
  if (!(await lstat(dir)).isDirectory()) throw new Error('工作目录不可用或含符号链接')
  return realpath(dir)
}

export async function directory(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return realDir(dir)
}

// Project destinations through their nearest existing parent before mkdir.
// Even a rejected request must not create an empty directory in a user tree.
export async function outside(dir: string, ...blocked: string[]): Promise<string> {
  let cursor = resolve(dir)
  const suffix: string[] = []
  for (;;) {
    try {
      cursor = await realDir(cursor)
      break
    } catch (error) {
      if (!isMissing(error) || cursor === dirname(cursor)) throw error
      suffix.unshift(basename(cursor))
      cursor = dirname(cursor)
    }
  }
  const target = join(cursor, ...suffix)
  if (blocked.some((path) => inside(path, target))) throw new Error('目录与受保护的仓库或工作副本重叠')
  const actual = await directory(target)
  if (actual !== target) throw new Error('执行目录已改变')
  return actual
}

// Service-owned destinations only. A pre-existing link must never redirect a write.
export async function freshFile(path: string, bytes: string | Uint8Array): Promise<void> {
  const fd = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  try {
    await fd.writeFile(bytes)
    await fd.sync()
  } finally {
    await fd.close()
  }
}

async function readRegular<T>(
  path: string,
  limit: number,
  read: (handle: Awaited<ReturnType<typeof open>>, size: number) => Promise<T>,
): Promise<T> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await fd.stat({ bigint: true })
    if (!info.isFile() || info.nlink !== 1n || info.size > limit)
      throw new Error('文件格式、链接数或大小超出许可范围')
    const result = await read(fd, Number(info.size))
    const after = await fd.stat({ bigint: true })
    if (after.size !== info.size || after.ctimeNs !== info.ctimeNs) throw new Error('读取过程中内容已改变')
    return result
  } finally {
    await fd.close()
  }
}

export async function fixedFile(path: string, limit: number): Promise<Buffer> {
  return readRegular(path, limit, async (fd, size) => {
    const bytes = Buffer.alloc(size)
    let total = 0
    while (total < bytes.length) {
      const { bytesRead } = await fd.read(bytes, total, bytes.length - total, total)
      if (!bytesRead) break
      total += bytesRead
    }
    if (total !== size) throw new Error('读取过程中内容已改变')
    return bytes
  })
}

// Local edits are deliberately excluded from the execution snapshot. Hash in
// bounded chunks to detect a conflict without retaining these files in memory.
export async function fileDigest(path: string, limit: number): Promise<Buffer> {
  return readRegular(path, limit, async (fd, size) => {
    const hash = createHash('sha256')
    const chunk = Buffer.alloc(Math.min(size, 64 * 1024))
    let position = 0
    while (position < size) {
      const { bytesRead } = await fd.read(chunk, 0, Math.min(chunk.length, size - position), position)
      if (!bytesRead) throw new Error('读取过程中内容已改变')
      hash.update(chunk.subarray(0, bytesRead))
      position += bytesRead
    }
    return hash.digest()
  })
}

export function validateName(path: string) {
  if (
    !path ||
    path.length > 1024 ||
    /[\x00-\x1f\x7f\\:\u202a-\u202e\u2066-\u2069\ufffd]/u.test(path) ||
    path.split('/').some((part) => !part || part === '.' || part === '..' || /^\.git[. ]*$/i.test(part))
  ) {
    throw new Error('仓库含不可安全处理的文件名')
  }
}

export function assertHash(value: string) {
  if (!/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) throw new Error('缺少可用的基线提交')
}

export async function git(
  cwd: string,
  args: string[],
  extra: Record<string, string> = {},
  limit = patchLimit,
): Promise<Buffer> {
  try {
    const result = await exec(
      gitBinary,
      [
        '--no-replace-objects',
        '--no-pager',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.untrackedCache=false',
        '-c',
        'core.autocrlf=false',
        '-c',
        'protocol.allow=never',
        '-c',
        'submodule.recurse=false',
        '-c',
        'gc.auto=0',
        '-c',
        'maintenance.auto=false',
        '-c',
        'commit.gpgSign=false',
        '-c',
        'core.protectHFS=true',
        ...args,
      ],
      {
        cwd,
        encoding: 'buffer',
        maxBuffer: limit,
        timeout: 45_000,
        killSignal: 'SIGKILL',
        windowsHide: true,
        env: {
          PATH: '/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin',
          LANG: 'C',
          LC_ALL: 'C',
          HOME: '/dev/null',
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          GIT_NO_LAZY_FETCH: '1',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_ATTR_NOSYSTEM: '1',
          ...extra,
        },
      },
    )
    return result.stdout
  } catch (error) {
    // Never return repository paths, local configuration or embedded patch content to the client.
    const cause = error as NodeJS.ErrnoException & { killed?: boolean }
    if (cause.code === 'ENOENT') throw new Error('请安装 Git 并确认项目目录存在')
    if (cause.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('Git 输出过大，请缩小本次交付')
    if (cause.killed) throw new Error('Git 操作超时，请检查磁盘与项目大小')
    const operation = args.find((arg) => !arg.startsWith('-'))
    throw new Error('Git ' + (operation || '操作') + ' 失败，请检查仓库、基线提交和文件状态')
  }
}

export function lines(bytes: Buffer): string[] {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\0').filter(Boolean)
}

export function privateDir(cwd: string) {
  const path = resolve(cwd)
  if (path === dirname(path)) throw new Error('禁止在根目录创建执行副本')
  return path + '.pine'
}
