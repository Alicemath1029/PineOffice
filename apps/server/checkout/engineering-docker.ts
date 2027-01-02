import { execFile, spawn } from 'node:child_process'
import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

type Process = { code: number; out: string; err: string }
type Execute = (
  args: string[],
  opts?: { input?: string; signal?: AbortSignal; ms?: number },
) => Promise<Process>
export type Docker = Execute & { stream: (args: string[]) => ReturnType<typeof stream> }

function stream(args: string[], env: NodeJS.ProcessEnv) {
  return spawn('docker', args, { env, cwd: env.HOME, stdio: ['pipe', 'pipe', 'ignore'] })
}

async function endpoint() {
  for (const path of ['/var/run/docker.sock', join(homedir(), '.docker/run/docker.sock')]) {
    const actual = await realpath(path).catch(() => '')
    if (actual && (await lstat(actual)).isSocket()) return 'unix://' + actual
  }
  throw new Error('未找到本机 Docker 套接字。')
}

// Only local Docker. No registry login, remote context, user flags or host bind mounts.
export async function withDocker<T>(action: (docker: Docker) => Promise<T>) {
  const socket = await endpoint()
  const home = await mkdtemp(join(tmpdir(), 'pine-engine-'))
  const env = { HOME: home, DOCKER_HOST: socket, PATH: '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin' }
  const execute: Execute = (args, opts = {}) =>
    new Promise((resolve, reject) => {
      opts.signal?.throwIfAborted()
      const child = execFile(
        'docker',
        args,
        {
          env,
          cwd: home,
          timeout: opts.ms ?? 8000,
          signal: opts.signal,
          killSignal: 'SIGKILL',
          maxBuffer: 512 * 1024,
        },
        (error, out, err) => {
          if (error && typeof error.code !== 'number') {
            if (error.killed && !opts.signal?.aborted) resolve({ code: 124, out: '', err: '' })
            else reject(new Error('本机 Docker 未完成操作。'))
          } else resolve({ code: Number(error?.code ?? 0), out, err })
        },
      )
      child.stdin?.on('error', () => {})
      child.stdin?.end(opts.input)
    })
  try {
    return await action(Object.assign(execute, { stream: (args: string[]) => stream(args, env) }))
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

export async function withContainer<T>(
  docker: Docker,
  flags: string[],
  run: (name: string) => Promise<T>,
  signal?: AbortSignal,
) {
  const name = 'pine-engine-' + randomUUID()
  signal?.throwIfAborted()
  const created = await docker([
    'create',
    '--name',
    name,
    '--pull=never',
    '--no-healthcheck',
    '--log-driver=none',
    '--ipc=none',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user=1000:1000',
    '--pids-limit=128',
    '--ulimit=nofile=1024:1024',
    '--env=HOME=/tmp',
    '--tmpfs=/tmp:rw,nodev,nosuid,noexec,size=256m,uid=1000,gid=1000,mode=0700',
    '-i',
    '--entrypoint=/usr/bin/timeout',
    ...flags,
  ])
  const id = created.out.trim()
  if (created.code !== 0 || !/^[0-9a-f]{64}$/.test(id))
    throw new Error('无法创建工程容器，请确认 Docker 与本机镜像。')
  try {
    signal?.throwIfAborted()
    return await run(id)
  } finally {
    // Wait until the exact container is removed before returning a completion receipt.
    const stopped = await docker(['rm', '-f', id])
    if (stopped.code !== 0) throw new Error('工程容器未确认清理，请核对。')
  }
}
