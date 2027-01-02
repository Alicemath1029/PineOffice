import { verifyWeb, webSkipped } from './web-checks.js'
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
  addedTestFile,
  literalTestPath,
  newNodeTests,
  newTestsVersion,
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
  const log=Buffer.concat([r.stdout,Buffer.from('\n'),r.stderr])
  // Type errors typically start the log, while Node prints test failures near the end.
  fs.writeSync(2,log.length<=64000?log:Buffer.concat([log.subarray(0,32000),Buffer.from('\n'),log.subarray(-32000)]))
  process.exit(1)
}
`

// Present only recognized diagnostic codes and candidate locations. Never reflect arbitrary
// output, environment fragments, credentials or test-generated instructions into a rework prompt.
const hints = new Map([
  ['TS2305', '模块缺少导出'],
  ['TS2307', '无法解析模块'],
  ['TS2322', '赋值类型不匹配'],
  ['TS2339', '属性不存在'],
  ['TS2345', '参数类型不匹配'],
  ['TS2393', '重复的函数实现'],
  ['TS2554', '参数个数不匹配'],
  ['TS6133', '未使用的声明'],
  ['ERR_ASSERTION', '断言失败'],
  ['ERR_MODULE_NOT_FOUND', '模块未找到'],
  ['MODULE_NOT_FOUND', '模块未找到'],
  ['SyntaxError', '语法错误'],
  ['TypeError', '类型错误'],
])

export function engineeringDiagnostic(log: string, files: Map<string, Buffer>, tests: string[] = []) {
  const points = new Map<string, string>()
  const reasons = new Set<string>()
  const precise = new Set<string>()
  const visible = (path: string) =>
    files.has(path) &&
    /^[\p{L}\p{N}_@./-]{1,160}$/u.test(path) &&
    !/(?:token|secret|password|credential|api[_-]?key|\bsk-|gh[pousr]_|[a-z\d_-]{48})/i.test(path)
  const lines = log.replace(/\x1b\[[\d;]*m/g, '').split('\n')
  for (const line of lines) {
    const type = line.match(/\berror (TS\d{3,6})\b/)?.[1]
    const code =
      type ??
      line.match(/\b(ERR_ASSERTION|ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|SyntaxError|TypeError)\b/)?.[1]
    if (code && reasons.size < 2) reasons.add(hints.get(code) ?? code)
    const location = line.match(
      /(?:^|[\s('"])(?:file:\/\/)?(?:\/work\/|\.\/)?([\p{L}\p{N}_@./-]{1,160}\.[cm]?[jt]sx?)(?:\((\d{1,8}),(\d{1,8})\)|:(\d{1,8})(?::(\d{1,8}))?)(?!\d)/u,
    )
    if (!location || !visible(location[1])) continue
    const [, path, row, col, stackRow, stackCol] = location
    const point = path + ':' + (row ?? stackRow) + ':' + (col ?? stackCol ?? '1')
    // Prefer an assertion stack over the test declaration printed first by the runner.
    const exact = type || /^\s*(?:#\s*)?at\s/.test(line)
    if (!points.has(path) || (exact && !precise.has(path)))
      points.set(path, (type ? type + ' ' : '') + point)
    if (exact) precise.add(path)
    if (points.size >= 4) break
  }
  if (tests.length === 1 && visible(tests[0]) && !points.has(tests[0])) reasons.add('测试入口 ' + tests[0])
  return [...points.values(), ...reasons].join('，').slice(0, 380)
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
    p.includeNewTests !== config.includeNewTests ||
    (!(p.version === version && p.includeNewTests === undefined) &&
      !(p.version === newTestsVersion && p.includeNewTests === true && p.tests.length > 0))
  )
    throw new Error('工程验收版本或新增测试策略不匹配。')
  if (p.image !== projectNodeImage || JSON.stringify(p.checks) !== JSON.stringify(config.checks))
    throw new Error('工程检查不匹配。')
  return p
}

// The PineOffice browser fixture must be able to open a new store. Exercise
// SQLite separately so an invalid migration is distinguishable from a Docker
// outage. Candidate modules run only in the same bounded, networkless sandbox.
const schemaCheck = {
  program: '/usr/local/bin/node',
  args: [
    '--import',
    'tsx',
    '--input-type=module',
    '-e',
    `
  import { DatabaseSync } from 'node:sqlite'
  import { migrations } from './apps/server/store/migrations.ts'
  const db=new DatabaseSync(':memory:')
  try{
    db.exec('PRAGMA trusted_schema=OFF;PRAGMA foreign_keys=ON;BEGIN IMMEDIATE')
    for(const sql of migrations)db.exec(sql)
    if(db.prepare('PRAGMA foreign_key_check').get())throw Error('foreign key mismatch')
    db.exec('COMMIT')
  } catch(error){
    console.error(/foreign key mismatch/i.test(error.message)?'SCHEMA_FOREIGN_KEY':'SCHEMA_MIGRATION')
    process.exitCode=1
  } finally {db.close()}`,
  ],
}

function nodeTests(tests: string[], tsx = true) {
  return {
    program: '/usr/local/bin/node',
    args: [
      ...(tsx && tests.some((t) => /\.[cm]?ts$/.test(t)) ? ['--import', 'tsx'] : []),
      '--test',
      '--',
      ...tests,
    ],
  }
}

function command(profile: EngineeringProfile, check: string) {
  if (check === 'test' && profile.tests.length) return nodeTests(profile.tests)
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
  output?: string,
): Promise<Result[]> {
  const policy = isolationPolicy.parse(isolation),
    c = engineeringConfig.parse(config)
  const fail = (message: string, cause: Result['cause'] = 'environment') => [
    ...c.checks.map((check): Result => ({ name: 'engineering.' + check, status: 'error', message, cause })),
    ...(c.web ? webSkipped(message, 'error', cause) : []),
  ]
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
      const added = newNodeTests(files, profile)
      const execute = (files: typeof input, cmd: ReturnType<typeof command>, timeout = policy.timeoutSec) =>
        withContainer(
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
            String(timeout),
            '/usr/local/bin/node',
            '--input-type=commonjs',
            '-e',
            bootstrap,
          ],
          async (container) => {
            const run = await docker(['start', '-ai', container], {
              input: JSON.stringify({ files, ...cmd }),
              ms: Math.ceil((timeout + 7) * 1000),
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
      const results: Result[] = []
      for (const check of c.checks) {
        signal?.throwIfAborted()
        const name = 'engineering.' + check
        progress?.(name)
        const started = Date.now()
        const split = check === 'test' && profile.includeNewTests
        // The trusted selection runs first and never sees candidate test files. Only the
        // controller can start the second container, with a new copy and the remaining budget.
        const fixed = split ? input.filter(([path]) => !addedTestFile(profile, path)) : input
        let run = await execute(fixed, command(profile, check))
        const fixedExit = run.code
        let stage = split ? '固定测试' : check
        let invalid = false
        if (split && fixedExit === 0 && added.length) {
          signal?.throwIfAborted()
          stage = '新增测试'
          invalid = added.length > 80 || !added.every(literalTestPath)
          if (!invalid) {
            const pkg = JSON.parse(files.get('package.json')!.toString())
            const tsx = Boolean(pkg.devDependencies?.tsx || pkg.dependencies?.tsx)
            const remaining = policy.timeoutSec - (Date.now() - started) / 1000
            run =
              remaining > 0
                ? await execute(input, nodeTests(added, tsx), remaining)
                : { code: 124, err: '', out: '' }
          }
        }
        const addedExit = fixedExit === 0 && added.length && !invalid ? run.code : null
        const schema = check === 'test' && c.web?.app === 'pineoffice' && !invalid && run.code === 0
        if (schema) {
          signal?.throwIfAborted()
          stage = '工作室数据库迁移'
          const remaining = policy.timeoutSec - (Date.now() - started) / 1000
          run =
            remaining > 0 ? await execute(fixed, schemaCheck, remaining) : { code: 124, err: '', out: '' }
        }
        signal?.throwIfAborted()
        const metrics = {
          ...(schema ? { schemaExit: run.code } : {}),
          ms: Date.now() - started,
          exit: invalid ? null : run.code,
          digest: c.digest,
          image: c.image,
          ...(split
            ? {
                fixedFiles: profile.tests.length,
                fixedExit,
                addedFiles: added.length,
                addedExit,
              }
            : {}),
        }
        const message = split
          ? '固定测试通过 ' +
            profile.tests.length +
            ' 个文件，' +
            (added.length ? '新增测试通过 ' + added.length + ' 个文件' : '无新增 Node 测试')
          : check + ' · 独立断网容器通过'
        const result: Result = {
          name,
          metrics,
          status: 'passed',
          message: message + (schema ? ' · 新库迁移与外键检查通过' : ''),
        }
        if (invalid) {
          result.status = 'failed'
          result.message = '新增测试超过 80 个文件或路径含选项、通配符等特殊字符，请拆分或改名。'
        } else if (schema && run.code === 1 && /^(?:SCHEMA_FOREIGN_KEY|SCHEMA_MIGRATION)$/m.test(run.err)) {
          result.status = 'failed'
          result.message =
            'apps/server/store/migrations.ts · ' +
            (/^(?:SCHEMA_FOREIGN_KEY)$/m.test(run.err)
              ? 'SQLite 外键不匹配，请核对引用列与被引用表的主键或唯一索引。'
              : '创建新库时迁移失败，请核对迁移顺序和约束。')
        } else if (run.code === 1 && !schema) {
          const entries = check === 'test' ? (split && fixedExit === 0 ? added : profile.tests) : []
          const note = engineeringDiagnostic(run.err, files, entries)
          result.status = 'failed'
          result.message = stage + ' · 检查未通过' + (note ? '，' + note : '')
        } else if (run.code !== 0) {
          result.status = 'error'
          result.cause = run.code === 124 ? 'timeout' : 'environment'
          result.message =
            stage +
            ' · ' +
            (run.code === 124 ? '工程验收超时。' : '工程容器异常，请核对依赖、内存和工作区容量。')
        }
        progress?.(name, result.status)
        results.push(result)
        if (result.status === 'error') {
          return results.concat(fail('前序工程检查异常，后续未运行。', result.cause).slice(results.length))
        }
      }
      if (c.web) {
        if (!output) return [...results, ...webSkipped('浏览器验收缺少独立证据目录。')]
        if (results.some((r) => r.status !== 'passed'))
          return [...results, ...webSkipped('工程检查未通过，浏览器未运行。', 'failed')]
        return [...results, ...(await verifyWeb(docker, c, files, policy, output, progress, signal))]
      }
      return results
    })
  } catch {
    signal?.throwIfAborted()
    return fail('本机 Docker 或受信镜像不可用，请核对工程摘要和检查清单。未在宿主机执行。', 'unavailable')
  }
}
