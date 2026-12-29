import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { accessSync, constants, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { get } from 'node:http'
import { userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const base = fileURLToPath(new URL('../../', import.meta.url))
const main = join(base, 'dist/apps/server/main.js')
const home = '/var/lib/pine-office'
const data = join(home, 'studio')
const config = '/etc/pine-office/pine-office.env'
const imports = '/srv/pine-office/imports'
const port = 4173

// Never source this file in a shell or accept arbitrary flags/environment entries.
export function settings(text) {
  const env = { PINE_CONTAINER: '0', PINE_DESKTOP: '0', PINE_REMOTE_MODELS: '0' }
  const grants = new Map()
  const seen = new Set()
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const match = /^(PINE_[A-Z_]+)=([^\x00-\x1f]+)$/.exec(line)
    assert.ok(match, '请使用单行 KEY=value。')
    const [, name, value] = match
    if (name === 'PINE_REPO' || name === 'PINE_WRITE') {
      assert.ok(
        resolve(value) === value && dirname(value) === imports && !grants.has(value),
        '请逐项授权 imports 下独立且不重复的直接子目录。',
      )
      grants.set(value, name === 'PINE_WRITE' ? '--write' : '--repo')
      continue
    }
    assert.ok(
      ['PINE_PUBLIC_ORIGIN', 'PINE_ENTRY_SOCKET', 'PINE_LAYERFS_BIN', 'PINE_REMOTE_MODELS'].includes(
        name,
      ) && !seen.has(name),
      '存在未支持或重复的配置项。',
    )
    seen.add(name)
    env[name] = value
  }

  const origin = env.PINE_PUBLIC_ORIGIN
  const url = URL.parse(origin)
  assert.ok(
    url?.protocol === 'https:' &&
      url.origin === origin &&
      !url.port &&
      url.hostname.length <= 253 &&
      /\.[a-z]{2,63}$/.test(url.hostname) &&
      url.hostname.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)),
    'PINE_PUBLIC_ORIGIN 须为固定的小写 HTTPS 域名，使用默认端口且不带路径。',
  )
  assert.equal(env.PINE_ENTRY_SOCKET, '/run/pine-office/entry.sock', '请使用专用的运行时套接字。')
  const binary = env.PINE_LAYERFS_BIN
  assert.ok(binary?.endsWith('/layerfs') && resolve(binary) === binary, '请指定 LayerFS CLI 的绝对路径。')
  assert.ok(['0', '1'].includes(env.PINE_REMOTE_MODELS), 'PINE_REMOTE_MODELS 只能为 0 或 1。')

  const args = ['--storage', 'layerfs', '--port', String(port), '--data', data]
  if (env.PINE_REMOTE_MODELS === '0') args.push('--offline')
  for (const [path, flag] of grants) args.push(flag, path)
  return { env, args, roots: [...grants.keys()] }
}

export function privateDirectory(path) {
  const stat = lstatSync(path)
  assert.ok(
    stat.isDirectory() &&
      stat.uid === process.getuid() &&
      (stat.mode & 0o7777) === 0o700 &&
      realpathSync(path) === path,
    '数据和运行时目录须为服务用户独占的真实目录，权限 0700。',
  )
}

function trustedFile(path, executable = false) {
  const file = lstatSync(path)
  assert.ok(file.isFile() && file.size && realpathSync(path) === path, '请使用真实且非空的普通文件。')
  for (let p = path; p !== '/'; p = dirname(p)) {
    const stat = lstatSync(p)
    assert.ok(stat.uid === 0 && !(stat.mode & 0o022), '请由 root 管理配置、程序及其父目录并限制写权限。')
  }
  accessSync(path, executable ? constants.X_OK : constants.R_OK)
}

function layerTools(binary) {
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch]
  assert.ok(arch, '请使用 Linux x86_64 或 aarch64。')
  const bundle = join(dirname(binary), '..', 'bundle', 'linux-' + arch)
  for (const dir of [dirname(binary), bundle])
    for (const name of ['layerfs', 'layerfs-daemon', 'layerfs-sandbox-helper'])
      trustedFile(join(dir, name), true)
  trustedFile(join(bundle, 'bundle.json'))
  trustedFile(join(bundle, 'sandbox-image.tar'))
  const result = spawnSync(binary, ['--version'], { encoding: 'utf8', timeout: 5000, env: { HOME: home } })
  assert.ok(result.status === 0 && result.stdout.trim() === 'layerfs 2.0.1', '需要 LayerFS 2.0.1。')
  accessSync('/dev/fuse', constants.R_OK | constants.W_OK)
  const helper = lstatSync('/usr/bin/fusermount3')
  assert.ok(helper.isFile() && helper.uid === 0 && helper.mode & 0o4000, '请检查发行版的 FUSE 3 安装。')
  accessSync('/usr/bin/fusermount3', constants.X_OK)
  assert.ok(/^NoNewPrivs:\s+0$/m.test(readFileSync('/proc/self/status', 'utf8')), '请检查 FUSE 挂载权限。')
}

function preflight({ env, roots }, starting) {
  const [major, minor] = process.versions.node.split('.').map(Number)
  assert.ok(major > 24 || (major === 24 && minor >= 14), '请使用 Node.js 24.14 或更高版本。')
  assert.notEqual(env.PINE_PUBLIC_ORIGIN, 'https://pine.example.com', '请先替换示例域名。')
  assert.equal(process.env.HOME, home, '请使用专用的服务主目录。')
  for (const endpoint of ['/var/run/docker.sock', join(home, '.docker/run/docker.sock')]) {
    try {
      accessSync(endpoint, constants.W_OK)
    } catch (error) {
      if (['EACCES', 'ENOENT'].includes(error.code)) continue
      throw error
    }
    throw new Error('服务用户不能拥有 Docker 套接字的访问权。')
  }
  privateDirectory(home)
  privateDirectory(data)
  const runtime = dirname(env.PINE_ENTRY_SOCKET)
  if (starting || lstatSync(runtime, { throwIfNoEntry: false })) privateDirectory(runtime)
  for (const path of roots) {
    assert.ok(lstatSync(path).isDirectory() && realpathSync(path) === path, '项目目录不能经过链接。')
    accessSync(path, constants.R_OK | constants.X_OK)
  }
  trustedFile(main)
  trustedFile(join(base, 'dist/web/index.html'))
  trustedFile(join(base, 'fixtures/storefront/index.html'))
  layerTools(env.PINE_LAYERFS_BIN)
}

export function ready(origin, request = get) {
  return new Promise((resolve, reject) => {
    const fail = () => reject(new Error('未就绪，请检查服务日志、回环端口、域名和数据库状态。'))
    const req = request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/health/ready',
        headers: { Host: new URL(origin).host },
        agent: false,
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        let body = ''
        res.on('error', fail)
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          body += chunk
          if (body.length > 256) {
            fail()
            res.destroy()
          }
        })
        res.on('end', () => {
          try {
            assert.equal(res.statusCode, 200)
            assert.deepEqual(JSON.parse(body), { ready: true })
            resolve()
          } catch {
            fail()
          }
        })
      },
    )
    req.on('error', fail)
  })
}

async function run(action) {
  assert.ok(
    process.argv.length === 3 && ['check', 'serve', 'ready'].includes(action),
    '使用 check、serve 或 ready。',
  )
  assert.ok(
    process.platform === 'linux' && process.getuid() !== 0 && userInfo().username === 'pine-office',
    '请在 Linux 上以 pine-office 专用用户执行。',
  )
  trustedFile(config)
  const options = settings(readFileSync(config, 'utf8'))
  if (action === 'ready') {
    await ready(options.env.PINE_PUBLIC_ORIGIN)
    return console.log('Web 回环入口已就绪。')
  }
  preflight(options, action === 'serve')
  if (action === 'check') return console.log('宿主预检通过。尚未检查实际挂载、浏览器或 HTTPS。')
  // Keep the HTTP server as systemd's main process so SIGTERM reaches its drain hooks.
  Object.assign(process.env, options.env)
  process.argv = [process.execPath, main, ...options.args]
  await import(pathToFileURL(main).href)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv[2]).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
