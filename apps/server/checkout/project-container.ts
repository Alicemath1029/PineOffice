import { spawn, execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, readdir, realpath, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { projectNodeImage, type ProjectConfig } from '../../../packages/shared/project.js'
import {
  defaultIsolation,
  isolationPolicy,
  type IsolationPolicy,
} from '../../../packages/shared/isolation.js'
import type { Result } from '../domain/evidence.js'
import { fixedFile, MiB, realDir, validateName } from './io.js'
import { readNpmCache, NpmCacheError } from './project-npm.js'

// Pinned multi-architecture manifest. Do not fetch mutable tags or login to registries at run time.
const nodeImage = projectNodeImage
const mime = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.avif': 'image/avif',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.woff': 'font/woff',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
  }),
)
export type Assets = Map<string, { type: string; bytes: Buffer }>
const excluded =
  /^(?:\.git|\.env(?:\..*)?|\.npmrc|\.yarnrc.*|node_modules|\.ssh|\.aws|\.docker|\.kube|\.gnupg|\.config|\.netrc|\.pypirc|credentials.*|secrets?\..*|id_(?:dsa|ecdsa|rsa|ed25519)|.+\.(?:pem|key|pfx|p12|sqlite|sqlite3|db))$/i

type File = [string, string]
function checkPath(path: string) {
  validateName(path)
  if (path.split('/').some((part) => excluded.test(part))) throw new Error()
}
const allowedAsset = (ext: string, scripts = false) =>
  mime.has(ext) && (scripts || (ext !== '.js' && ext !== '.mjs'))

async function collect(base: string, staticOnly: boolean, renderScripts = false) {
  const files: File[] = []
  let size = 0,
    entries = 0
  async function walk(directory: string, prefix: string, depth: number) {
    if (depth > 32 || (await realpath(directory)) !== directory) throw new Error()
    for (const item of await readdir(directory, { withFileTypes: true })) {
      if (++entries > 30000) throw new Error()
      if (excluded.test(item.name) || (staticOnly && item.name.startsWith('.'))) continue
      const path = prefix + item.name
      checkPath(path)
      const filename = join(directory, item.name)
      if (item.isDirectory()) await walk(filename, path + '/', depth + 1)
      else {
        if (!item.isFile()) throw new Error()
        if (staticOnly && !allowedAsset(extname(path).toLowerCase(), renderScripts)) continue
        if ((await realpath(filename)) !== filename) throw new Error()
        const bytes = await fixedFile(filename, 8 * MiB)
        if ((size += bytes.length) > (staticOnly ? 32 : 64) * MiB) throw new Error()
        files.push([path, bytes.toString('base64')])
      }
    }
  }
  await walk(base, '', 0)
  return files
}

function assetsFrom(files: unknown, renderScripts = false): Assets {
  const result: Assets = new Map()
  if (!Array.isArray(files) || files.length > 30000) throw new Error()
  let total = 0
  for (const file of files) {
    if (!Array.isArray(file) || file.length !== 2) throw new Error()
    const [path, content] = file
    if (typeof path !== 'string' || typeof content !== 'string') throw new Error()
    checkPath(path)
    const ext = extname(path).toLowerCase()
    const type = allowedAsset(ext, renderScripts) && mime.get(ext)
    if (!type || path.split('/').some((p) => p.startsWith('.')) || result.has(path)) throw new Error()
    const bytes = Buffer.from(content, 'base64')
    if ((total += bytes.length) > 32 * MiB || bytes.length > 8 * MiB) throw new Error()
    result.set(path, { type, bytes })
  }
  return result
}
export async function projectAssets(root: string, dir: string, renderScripts = false): Promise<Assets> {
  let path = await realDir(root)
  if (dir !== '.') {
    checkPath(dir)
    for (const part of dir.split('/')) {
      path = join(path, part)
      if ((await realDir(path)) !== path) throw new Error()
    }
  }
  return assetsFrom(await collect(path, true, renderScripts), renderScripts)
}

// Only the trusted bootstrap reads stdin. No host mounts, Docker socket, inherited Node
// or npm options or network. All project writes (including dependencies) live in tmpfs.
// We don't interpret project stdout as check results, HTML or browser commands.
const bootstrap = String.raw`
const fs=require('node:fs'), path=require('node:path'),{spawnSync}=require('node:child_process')
const input=JSON.parse(fs.readFileSync(0,'utf8'))
const results={}, assets=[]
for(const [file,base64] of input.files){
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,Buffer.from(base64,'base64'),{flag:'wx'})
}
function npm(args){
 const p=spawnSync('/usr/local/bin/npm',args,{stdio:'ignore',timeout:input.timeout,killSignal:'SIGKILL',
   env:{HOME:'/tmp',PATH:process.env.PATH,CI:'1',NODE_ENV:'test',npm_config_cache:'/tmp/.npm',npm_config_offline:'true',npm_config_ignore_scripts:'true',npm_config_audit:'false',npm_config_fund:'false',npm_config_update_notifier:'false'}})
 return p.status===0?'passed':p.error?.code==='ETIMEDOUT'?'timeout':p.signal||p.error?'error':'failed'
}
// Offline lockfile installs support vendored file: dependencies without running install hooks.
if(input.cache){
 for(const [digest,base64] of input.cache){
   if(!/^[a-f0-9]{128}$/.test(digest))throw Error()
   const folder=path.join('/tmp/.npm/_cacache/content-v2/sha512',digest.slice(0,2),digest.slice(2,4))
   fs.mkdirSync(folder,{recursive:true})
   fs.writeFileSync(path.join(folder,digest.slice(4)),Buffer.from(base64,'base64'),{flag:'wx'})
 }
 const install=npm(['ci','--ignore-scripts','--offline'])
 if(install!=='passed')results.dependencies=install
 fs.rmSync('/tmp/.npm',{recursive:true,force:true})
}else if((input.build||input.test)&&fs.existsSync('package-lock.json')){
 const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'))
 const entries=Object.values(lock.packages||{}).filter(item=>item.resolved)
 if(entries.length && entries.every(item=>item.resolved.startsWith('file:')||item.link)){
   const install=npm(['ci','--ignore-scripts','--offline'])
 if(install!=='passed')results.dependencies=install
 }
}
if(!results.dependencies && input.build)results.build=npm(['run','build'])
if(!results.dependencies && input.capture && (!input.build || results.build==='passed')){
 try{
 const base=path.resolve(input.directory)
 if((base!=='/work'&&!base.startsWith('/work/')) || fs.realpathSync(base)!==base)throw Error()
 let count=0,size=0
 function load(folder,prefix,depth){
   if(depth>32)throw Error()
   for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
    if(++count>30000)throw Error()
    if(entry.name.startsWith('.')||entry.name.toLowerCase()==='node_modules')continue
    const name=prefix+entry.name, file=path.join(folder,entry.name)
    if(fs.realpathSync(file)!==file)throw Error()
    if(entry.isDirectory())load(file,name+'/',depth+1)
    else if(entry.isFile()&&input.extensions.includes(path.extname(file).toLowerCase())){
      const st=fs.lstatSync(file)
      if(st.nlink!==1 || st.size>8388608 || (size+=st.size)>33554432)throw Error()
      assets.push([name,fs.readFileSync(file).toString('base64')])
    }
   }
 }
 load(base,'',0)
 }catch{results.assets='error';assets.length=0}
}
if(!results.dependencies && input.test)results.test=npm(['test'])
process.stdout.write(JSON.stringify({results,assets}))
`

async function socket() {
  const endpoints = ['/var/run/docker.sock', join(homedir(), '.docker/run/docker.sock')]
  for (const name of endpoints) {
    const path = await realpath(name).catch(() => '')
    if (path && (await lstat(path)).isSocket()) return 'unix://' + path
  }
  throw new Error()
}

class ContainerTimeout extends Error {}
async function docker(
  input: string,
  settings: IsolationPolicy,
  mode: 'project' | 'ai' | 'probe' = 'project',
  signal?: AbortSignal,
) {
  const policy = isolationPolicy.parse(settings)
  signal?.throwIfAborted()
  const home = await mkdtemp(join(tmpdir(), 'pine-sandbox-'))
  const name = 'pine-' + mode + '-' + randomUUID()
  try {
    const env = {
      HOME: home,
      PATH: '/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin',
      DOCKER_HOST: await socket(),
    }
    const command = 'docker'
    signal?.throwIfAborted()
    return await new Promise<string>((resolve, reject) => {
      const child = spawn(
        command,
        [
          'run',
          '--rm',
          '--name',
          name,
          '--pull=never',
          '--log-driver=none',
          '--network=none',
          '--ipc=none',
          '--read-only',
          '--cap-drop=ALL',
          '--security-opt=no-new-privileges',
          '--user=1000:1000',
          '--memory=' + policy.memoryMB + 'm',
          '--memory-swap=' + policy.memoryMB + 'm',
          '--cpus=' + policy.cpus,
          '--pids-limit=96',
          '--ulimit=nofile=512:512',
          '--env=HOME=/tmp',
          '--tmpfs=/work:rw,nodev,nosuid,' +
            (mode === 'project' ? 'exec' : 'noexec') +
            ',size=' +
            policy.workMB +
            'm,uid=1000,gid=1000,mode=0700',
          '--tmpfs=/tmp:rw,nodev,nosuid,noexec,size=128m,uid=1000,gid=1000,mode=0700',
          '--workdir=/work',
          '-i',
          '--entrypoint=/usr/bin/timeout',
          nodeImage,
          '-k',
          '1',
          String(policy.timeoutSec),
          '/usr/local/bin/node',
          '--input-type=commonjs',
          '-e',
          mode === 'project' ? bootstrap : mode === 'ai' ? snapshotWorker : probeWorker,
        ],
        { env, cwd: home, stdio: ['pipe', 'pipe', 'ignore'] },
      )
      let bytes = 0,
        stopped = false,
        expired = false
      const parts: Buffer[] = []
      function stop() {
        if (stopped) return
        stopped = true
        child.kill('SIGKILL')
        execFile(command, ['rm', '-f', name], { env, cwd: home, timeout: 6000 }, () => {})
      }
      const timer = setTimeout(
        () => {
          expired = true
          stop()
        },
        (policy.timeoutSec + 7) * 1000,
      )
      signal?.addEventListener('abort', stop, { once: true })
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length
        if (bytes > (mode === 'project' ? 46 : 2) * MiB) stop()
        else parts.push(chunk)
      })
      child.stdin.on('error', () => {})
      child.on('error', () => {
        signal?.removeEventListener('abort', stop)
        clearTimeout(timer)
        reject(new Error())
      })
      child.on('close', (code) => {
        signal?.removeEventListener('abort', stop)
        clearTimeout(timer)
        if (expired || code === 124) reject(new ContainerTimeout())
        else if (stopped || code !== 0) reject(new Error())
        else resolve(Buffer.concat(parts).toString('utf8'))
      })
      child.stdin.end(input)
    })
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {})
  }
}

export async function buildInContainer(
  root: string,
  c: ProjectConfig,
  policy: IsolationPolicy = defaultIsolation(),
  npmCacheRoot?: string,
  signal?: AbortSignal,
): Promise<{ results: Result[]; assets: Assets; assetError?: string }> {
  const names = (['build', 'test'] as const).filter((key) => c[key])
  const fail = (message: string, cause: Result['cause'] = 'environment') => ({
    results: names.map((name) => ({ name, status: 'error' as const, message, cause })),
    assets: new Map(),
    assetError: message,
  })
  let files: File[]
  try {
    files = await collect(root, false)
  } catch {
    return fail('副本含链接、特殊文件或过大。单文件限 8 MiB，合计限 64 MiB。')
  }
  if (names.length && !files.some(([path]) => path === 'package.json'))
    return fail('请在仓库根目录提供 package.json。')
  let cache: File[] | undefined
  if (c.npmLockDigest) {
    const lock = files.find(([name]) => name === 'package-lock.json')
    if (!names.length || !lock || files.some(([name]) => name === 'npm-shrinkwrap.json'))
      return fail('使用离线缓存须保留根目录的 package-lock.json，不能同时使用 npm-shrinkwrap.json。')
    try {
      cache = await readNpmCache(Buffer.from(lock[1], 'base64'), c.npmLockDigest, npmCacheRoot)
    } catch (e) {
      return fail(e instanceof NpmCacheError ? e.message : '无法读取 npm 缓存，未运行项目脚本。')
    }
  }
  try {
    const result = JSON.parse(
      await docker(
        JSON.stringify({
          files,
          cache,
          timeout: (policy.version === 0 ? 45 : policy.timeoutSec) * 1000,
          directory: c.directory,
          build: c.build,
          test: c.test,
          capture: !!c.pages.length,
          extensions: [...mime.keys()].filter((ext) => allowedAsset(ext, c.renderScripts)),
        }),
        policy,
        'project',
        signal,
      ),
    )
    if (result.results?.dependencies === 'timeout') return fail('离线依赖安装超时。', 'timeout')
    if (result.results?.dependencies) return fail('离线依赖安装失败，请检查锁文件和仓库内的依赖。')
    const assets = assetsFrom(result.assets, c.renderScripts)
    const results = names.map((name): Result => {
      if (result.results[name] === 'timeout')
        return { name, status: 'error', cause: 'timeout', message: '容器内项目命令超时。' }
      const status = result.results[name]
      if (!['passed', 'failed', 'error'].includes(status)) throw new Error()
      const cmd = name === 'build' ? 'npm run build' : 'npm test'
      return {
        name,
        status,
        message:
          cmd +
          (status === 'passed'
            ? ' · 隔离容器执行通过' + (cache ? '，离线安装已验证的 ' + cache.length + ' 个包' : '')
            : status === 'failed'
              ? ' · 执行失败，请检查脚本、离线依赖和输出目录。'
              : ' · 运行环境异常。'),
      }
    })
    return {
      results,
      assets,
      assetError:
        result.results.assets === 'error'
          ? '无法读取页面目录或构建资源，请检查目录和文件大小。'
          : undefined,
    }
  } catch (error) {
    if (error instanceof ContainerTimeout) return fail('隔离容器执行超时，验收已中止。', 'timeout')
    return fail(
      '隔离容器不可用或未返回有效结果。请检查本机 Docker 和指定 Node 镜像。未在主机运行项目命令。',
      'unavailable',
    )
  }
}

// These fixed workers never execute repository or model-supplied instructions. Only bounded,
// server-filtered text crosses stdin. A second independent container rehearses proposed files.
const snapshotWorker = String.raw`
const fs=require('node:fs'),path=require('node:path')
const input=JSON.parse(fs.readFileSync(0,'utf8'))
if(process.cwd()!=='/work'||process.getuid()!==1000)throw Error()
function put(file,replace){
  const dest=path.resolve(file.path)
  if(!dest.startsWith('/work/')||file.path.split('/').some(x=>!x||x.startsWith('.'))||Buffer.byteLength(file.content)>49152)throw Error()
  fs.mkdirSync(path.dirname(dest),{recursive:true})
  fs.writeFileSync(dest,file.content,{flag:replace?'w':'wx'})
  return {path:file.path,content:fs.readFileSync(dest,'utf8')}
}
const contents=input.files.map(f=>put(f,false))
if(input.changes){
  const output=input.changes.map(f=>put(f,true))
  process.stdout.write(JSON.stringify(output))
}else{
  const selected=[]
  let length=0
  for(const f of contents){
    const size=JSON.stringify(f).replaceAll('@','\\u0040').length+1
    if(length+size>input.limit)continue
    selected.push(f)
    length+=size
  }
  process.stdout.write(JSON.stringify(selected))
}
`
const probeWorker = String.raw`
const os=require('node:os'),fs=require('node:fs')
if(process.getuid()!==1000 || process.cwd()!=='/work' || fs.existsSync('/var/run/docker.sock') || Object.keys(os.networkInterfaces()).some(key=>key!=='lo'))throw Error()
fs.writeFileSync('probe','pine')
process.stdout.write(fs.readFileSync('probe'))
`

export function containerSnapshot(
  policy: IsolationPolicy,
  files: Map<string, string>,
  limit: number,
  signal: AbortSignal,
  changes?: { path: string; content: string }[],
) {
  const payload = { files: [...files].map(([path, content]) => ({ path, content })), limit, changes }
  return docker(JSON.stringify(payload), policy, 'ai', signal)
}

export async function probeIsolation(policy: IsolationPolicy) {
  try {
    return (await docker('', { ...policy, timeoutSec: 15 }, 'probe')) === 'pine'
  } catch {
    return false
  }
}
