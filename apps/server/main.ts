import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createInterface, type Interface } from 'node:readline'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { pickOnMac } from './http/picker.js'
import { providerAvailable } from './providers/cli.js'
import { applyRestore } from './store/maintenance.js'
import { preflight } from './store-path.js'
import { listenEntry, prepareEntry, requestEntry } from './http/entry.js'
import { createApp, siteOrigin } from './http/app.js'
import { ensure, redact } from './store/index.js'

async function main() {
  process.umask(0o077)
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '4173' },
      data: { type: 'string' },
      storage: { type: 'string', default: process.env.PINE_STORAGE ?? 'layerfs' },
      open: { type: 'boolean' },
      entry: { type: 'boolean' },
      'import-git': { type: 'string', multiple: true },
      repo: { type: 'string', multiple: true },
      write: { type: 'string', multiple: true },
      offline: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(
      'pnpm start --entry（服务器终端申请一次性入口）\npnpm start [--open] [--offline] [--storage layerfs|git] [--repo <只读目录>] [--write <可写副本目录>] [--import-git <导入 HEAD 到 LayerFS>] [--data <数据目录>] [--port 4173]',
    )
    return
  }
  const publicOrigin = siteOrigin(process.env.PINE_PUBLIC_ORIGIN)?.origin
  const socket = process.env.PINE_ENTRY_SOCKET
  if (values.entry) {
    ensure(socket && process.argv.length === 3, '请单独使用 --entry 并配置 PINE_ENTRY_SOCKET。')
    console.log(await requestEntry(socket, publicOrigin))
    return
  }
  const desktop = process.env.PINE_DESKTOP === '1'
  const container = process.env.PINE_CONTAINER === '1'
  ensure(!container || publicOrigin, '容器服务必须配置 PINE_PUBLIC_ORIGIN。')
  ensure(
    !publicOrigin || (!desktop && !values.open && socket),
    '远程服务需配置 PINE_ENTRY_SOCKET，不能同时使用桌面或自动打开模式。',
  )
  ensure(!socket || publicOrigin, '服务入口套接字仅用于 HTTPS 远程站点。')
  const storage = values.storage
  ensure(storage === 'git' || storage === 'layerfs', '工作空间模式仅支持 layerfs 或 git。')
  const port = Number(values.port)
  ensure(Number.isInteger(port) && port >= 0 && port < 65536, '端口号无效。')
  const data = resolve(
    values.data ?? join(homedir(), storage === 'git' ? '.pine-office' : '.pine-office-v3'),
  )
  const web = [new URL('../../web/', import.meta.url), new URL('../../dist/web/', import.meta.url)]
    .map((path) => fileURLToPath(path))
    .find((p) => existsSync(join(p, 'index.html')))
  ensure(web, '未找到界面，请执行 pnpm run build。')
  const imports = values['import-git'] ?? []
  ensure(!imports.length || storage === 'layerfs', '--import-git 仅用于导入到 LayerFS。')
  const grants = [
    ...imports.map((path) => ({
      path,
      write: true,
      async source(root: string, dest: string) {
        const { checkout } = await import('./checkout/git.js')
        await checkout(root, dest)
      },
    })),
    ...(values.repo ?? []).map((path) => ({ path, write: false })),
    ...(values.write ?? []).map((path) => ({ path, write: true })),
  ]
  preflight(data, grants)
  if (socket)
    prepareEntry(
      socket,
      data,
      grants.map((g) => g.path),
    )
  const offline = values.offline || (publicOrigin && process.env.PINE_REMOTE_MODELS !== '1')
  const codex =
    !offline && spawnSync('codex', ['--version'], { timeout: 4000, stdio: 'ignore' }).status === 0
  await applyRestore(data)
  const { api, ticket, offices, issueEntry } = await createApp({
    data,
    publicOrigin,
    storage,
    grants,
    codex,
    providers: offline ? [] : (['claude', 'gemini'] as const).filter(providerAvailable),
    web,
    picker: process.platform === 'darwin' ? (write) => pickOnMac(write, storage) : undefined,
  })
  if (desktop)
    offices.store.listeners.add((e) => {
      if (
        [
          'task.ready',
          'task.defect',
          'approval.pending',
          'task.accepted',
          'run.failed',
          'schedule.failed',
          'meeting.ended',
        ].includes(e.type)
      )
        console.log('PINE_EVENT ' + e.type)
    })
  let closeEntry: (() => Promise<void>) | undefined
  let commands: Interface | undefined
  const close = () => {
    commands?.close()
    return Promise.all([closeEntry?.(), api.close()])
  }
  try {
    const host = publicOrigin && container ? '0.0.0.0' : '127.0.0.1'
    const address = await api.listen({ host, port })
    const url = address + '/#entry=' + ticket
    if (socket && publicOrigin) {
      closeEntry = await listenEntry(socket, () => publicOrigin + '/#entry=' + issueEntry!())
    }
    console.log(
      '\n松屿工作室 · ' +
        (offices.store.readOnly
          ? '数据库已回滚，当前仅可查看历史。'
          : offices.providers.length
            ? '本地服务已启动，模型按次确认'
            : '本地演练已启动，模型调用已关闭'),
    )
    if (publicOrigin) console.log('Web 工作室已启动。请在服务终端使用 --entry 获取一次性入口。')
    else console.log('一次性本机入口，10 分钟内有效，请勿转发。\n' + url + '\n按 Ctrl+C 安全停止。\n')
    // The native menu owns this pipe. Browser clients cannot request a login link.
    if (desktop && !process.stdin.isTTY) {
      commands = createInterface({ input: process.stdin, terminal: false })
      commands.on('line', (line) => {
        if (line === 'open-browser') console.log('PINE_BROWSER ' + address + '/#entry=' + issueEntry!())
      })
    }
    if (values.open) {
      const app = process.platform === 'darwin' ? 'open' : 'xdg-open'
      const child = spawn(app, [url], { detached: true, stdio: 'ignore' })
      child.on('error', () => console.warn('请手动打开上方本机入口。'))
      child.unref()
    }
    const stop = () => {
      void close().catch(() => {
        process.exitCode = 1
      })
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  } catch (e) {
    await close()
    throw e
  }
}
main().catch((e) => {
  console.error(
    e.code === 'EADDRINUSE' ? '端口已占用，请用 --port 选择其他端口。' : redact(e.message ?? '启动失败'),
  )
  process.exitCode = 1
})
