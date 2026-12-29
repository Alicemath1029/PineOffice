import { resolve, dirname } from 'node:path'
import { patchLimit } from './io.js'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const exec = promisify(execFile)
export const gitBinary = process.platform === 'darwin' ? '/usr/bin/git' : 'git'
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
