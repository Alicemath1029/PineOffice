import { gunzipSync } from 'node:zlib'
import {
  engineeringConfig,
  projectNodeImage,
  type EngineeringConfig,
} from '../../../packages/shared/project.js'
import { isolationPolicy, type IsolationPolicy } from '../../../packages/shared/isolation.js'
import type { Result } from '../domain/evidence.js'
import type { CheckProgress } from './verify.js'
import { withDocker, withContainer, type Docker } from './engineering-docker.js'
import {
  engineeringFiles,
  encodeFiles,
  checkEngineeringFiles,
  digest,
  label,
  version,
  type EngineeringProfile,
} from './engineering-snapshot.js'

// Every check starts from the same pristine snapshot and frozen Linux dependencies.
// The host accepts only container exit status. Project stdout is never a command or a receipt.
const bootstrap = String.raw`
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process')
const {files,program,args}=JSON.parse(fs.readFileSync(0,'utf8'))
try{
  fs.cpSync('/home/node/deps','/work',{recursive:true,verbatimSymlinks:true})
  for(const [name,body] of files){
    fs.mkdirSync(path.dirname(name),{recursive:true})
    fs.writeFileSync(name, Buffer.from(body,'base64'),{flag:'wx'})
  }
}catch{process.exit(2)}
const r=spawnSync(program,args,{
  stdio:['ignore','pipe','pipe'],maxBuffer:4*1024*1024,
  env:{HOME:'/tmp',PATH:'/home/node/pm/node_modules/.bin:/usr/local/bin:/usr/bin:/bin',CI:'true',
      pnpm_config_verify_deps_before_run:'false',pnpm_config_pm_on_fail:'ignore',pnpm_config_offline:'true',
      npm_config_offline:'true',npm_config_audit:'false',npm_config_fund:'false',FORCE_COLOR:'0'}
})
if(r.error||r.signal||r.status===137)process.exit(2)
if(r.status!==0){
  fs.writeSync(2,Buffer.concat([r.stdout,r.stderr]).subarray(0,64000))
  process.exit(1)
}
`

// Present only recognized diagnostic codes and candidate locations. Never reflect arbitrary
// output, environment fragments, credentials or test-generated instructions into a rework prompt.
function diagnostic(log: string, files: Map<string, Buffer>) {
  const items = new Set<string>()
  const lines = log.replace(/\x1b\[[\d;]*m/g, '').split('\n')
  for (const line of lines) {
    const type = line.match(/\berror (TS\d{3,6})\b/)?.[1]
    const location = line.match(
      /(?:^|\s|\()(?:file:\/\/)?(?:\/work\/)?([\p{L}\p{N}_@./-]+\.[cm]?[jt]sx?)(?:\((\d+),(\d+)\)|:(\d+)(?::(\d+))?)/u,
    )
    if (
      location &&
      files.has(location[1]) &&
      !/(?:token|secret|password|api[_-]?key|\bsk-|gh[pousr]_)/i.test(location[1])
    )
      items.add(
        (type ? type + ' ' : '') +
          location[1] +
          ':' +
          (location[2] ?? location[4]) +
          ':' +
          (location[3] ?? location[5] ?? '1'),
      )
    else if (type) items.add(type)
    else if (/\bERR_ASSERTION\b/.test(line)) items.add('断言失败')
    if (items.size >= 4) break
  }
  return Array.from(items).join('，').slice(0, 380)
}

async function pinned(docker: Docker, config: EngineeringConfig, signal?: AbortSignal) {
  const fmt =
    '{{json .RootFS.Layers}} {{if .Config.Volumes}}V{{else}}-{{end}} {{index .Config.Labels "' +
    label +
    '"}}'
  const read = await docker(['image', 'inspect', '--format', fmt, projectNodeImage, config.image], {
    signal,
  })
  if (read.code !== 0) throw new Error('无法核对镜像。')
  const [base, built] = read.out.trim().split('\n')
  const [layers, volume, contract] = built.split(' ')
  const origin: string[] = JSON.parse(base.split(' ')[0])
  const derived: string[] = JSON.parse(layers)
  if (
    volume !== '-' ||
    !origin.length ||
    derived.length !== origin.length + 1 ||
    origin.some((item, i) => derived[i] !== item)
  )
    throw new Error('依赖镜像并非由固定 Node 基线生成。')
  const bytes = gunzipSync(Buffer.from(contract, 'base64url'), { maxOutputLength: 1024 * 1024 })
  if (digest(bytes) !== config.digest) throw new Error('工程指纹已变化。')
  const p: EngineeringProfile = JSON.parse(bytes.toString())
  if (
    p.version !== version ||
    p.image !== projectNodeImage ||
    JSON.stringify(p.checks) !== JSON.stringify(config.checks)
  )
    throw new Error('工程检查不匹配。')
  return p
}

function command(profile: EngineeringProfile, check: string) {
  if (check === 'test' && profile.tests.length)
    return {
      program: '/usr/local/bin/node',
      args: [
        ...(profile.tests.some((t) => /\.[cm]?ts$/.test(t)) ? ['--import', 'tsx'] : []),
        '--test',
        ...profile.tests,
      ],
    }
  return {
    program: profile.manager === 'npm' ? '/usr/local/bin/npm' : '/home/node/pm/node_modules/.bin/pnpm',
    args: ['run', check],
  }
}

export async function verifyEngineering(
  cwd: string,
  config: EngineeringConfig,
  isolation: IsolationPolicy,
  progress?: CheckProgress,
  signal?: AbortSignal,
): Promise<Result[]> {
  const policy = isolationPolicy.parse(isolation),
    c = engineeringConfig.parse(config)
  const fail = (message: string, cause: Result['cause'] = 'environment') =>
    c.checks.map((check): Result => ({ name: 'engineering.' + check, status: 'error', message, cause }))
  signal?.throwIfAborted()
  const files = await engineeringFiles(cwd, signal).catch(() => undefined)
  signal?.throwIfAborted()
  if (!files) return fail('读取工程副本失败，请检查链接、文件数量与大小。')
  try {
    return await withDocker(async (docker) => {
      const profile = await pinned(docker, c, signal)
      if (!checkEngineeringFiles(files, profile))
        return fail('基线清单、依赖锁、验收配置、脚本或已有测试已改变。请核对并重新准备。')
      const input = encodeFiles(files, false)
      const results: Result[] = []
      for (const check of c.checks) {
        signal?.throwIfAborted()
        const name = 'engineering.' + check
        progress?.(name)
        const started = Date.now()
        const run = await withContainer(
          docker,
          [
            '--network=none',
            '--read-only',
            '--memory=' + policy.memoryMB + 'm',
            '--memory-swap=' + policy.memoryMB + 'm',
            '--cpus=' + policy.cpus,
            '--tmpfs=/work:rw,nodev,nosuid,exec,size=' + policy.workMB + 'm,uid=1000,gid=1000,mode=0700',
            '--workdir=/work',
            c.image,
            '-k',
            '1',
            String(policy.timeoutSec),
            '/usr/local/bin/node',
            '--input-type=commonjs',
            '-e',
            bootstrap,
          ],
          async (container) => {
            const run = await docker(['start', '-ai', container], {
              input: JSON.stringify({ files: input, ...command(profile, check) }),
              ms: (policy.timeoutSec + 7) * 1000,
              signal,
            })
            // A Docker client/daemon error must not be classified as a project failure eligible for rework.
            if (run.code !== 124) {
              const state = await docker(
                [
                  'inspect',
                  '--format',
                  '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}',
                  container,
                ],
                { signal },
              )
              if (state.code !== 0 || state.out.trim() !== 'exited ' + run.code + ' false')
                throw new Error('工程容器终态无法核对。')
            }
            return run
          },
          signal,
        )
        signal?.throwIfAborted()
        const metrics = { ms: Date.now() - started, exit: run.code, digest: c.digest, image: c.image }
        const result: Result = { name, metrics, status: 'passed', message: check + ' · 独立断网容器通过' }
        if (run.code === 1) {
          const note = diagnostic(run.err, files)
          result.status = 'failed'
          result.message = check + ' · 检查未通过' + (note ? '，' + note : '')
        } else if (run.code !== 0) {
          result.status = 'error'
          result.cause = run.code === 124 ? 'timeout' : 'environment'
          result.message =
            run.code === 124 ? '工程验收超时。' : '工程容器异常，请核对依赖、内存和工作区容量。'
        }
        progress?.(name, result.status)
        results.push(result)
        if (result.status === 'error') {
          return results.concat(fail('前序工程检查异常，后续未运行。', result.cause).slice(results.length))
        }
      }
      return results
    })
  } catch {
    signal?.throwIfAborted()
    return fail('本机 Docker 或受信镜像不可用，请核对工程摘要和检查清单。未在宿主机执行。', 'unavailable')
  }
}
