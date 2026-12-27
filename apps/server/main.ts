import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { pickOnMac } from './http/picker.js'
import { providerAvailable } from './providers/cli.js'
import { applyRestore } from './store/maintenance.js'
import { preflight } from './store-path.js'
import { createApp } from './http/app.js'
import { ensure, redact } from './store/index.js'

async function main() {
  process.umask(0o077)
  const { values } = parseArgs({
    options: {
      port: { type: 'string', default: '4173' },
      data: { type: 'string' },
      open: { type: 'boolean' },
      repo: { type: 'string', multiple: true },
      write: { type: 'string', multiple: true },
      offline: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) {
    console.log(
      'pnpm start [--open] [--offline] [--repo <只读 Git 目录>] [--write <允许写副本的 Git 目录>] [--data <数据目录>] [--port 4173]',
    )
    return
  }
  const port = Number(values.port)
  ensure(Number.isInteger(port) && port >= 0 && port < 65536, '端口号无效。')
  const data = resolve(values.data ?? join(homedir(), '.pine-office'))
  const web = [new URL('../../web/', import.meta.url), new URL('../../dist/web/', import.meta.url)]
    .map((path) => fileURLToPath(path))
    .find((p) => existsSync(join(p, 'index.html')))
  ensure(web, '未找到界面，请执行 pnpm run build。')
  const grants = [
    ...(values.repo ?? []).map((path) => ({ path, write: false })),
    ...(values.write ?? []).map((path) => ({ path, write: true })),
  ]
  const codex =
    !values.offline && spawnSync('codex', ['--version'], { timeout: 4000, stdio: 'ignore' }).status === 0
  preflight(data, grants)
  await applyRestore(data)
  const publicOrigin = process.env.PINE_PUBLIC_ORIGIN
  const { api, ticket, offices } = await createApp({
    data,
    publicOrigin,
    grants,
    codex,
    providers: values.offline ? [] : (['claude', 'gemini'] as const).filter(providerAvailable),
    web,
    picker: process.platform === 'darwin' ? pickOnMac : undefined,
  })
  if (process.env.PINE_DESKTOP === '1')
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
  try {
    const host = publicOrigin && process.env.PINE_CONTAINER === '1' ? '0.0.0.0' : '127.0.0.1'
    const address = await api.listen({ host, port })
    const url = (publicOrigin || address) + '/#entry=' + ticket
    console.log(
      '\n松屿工作室 · ' +
        (offices.store.readOnly
          ? '数据库已回滚，当前仅可查看历史。'
          : offices.providers.length
            ? '本地服务已启动，模型按次确认'
            : '本地演练已启动，模型调用已关闭'),
    )
    console.log('一次性本机入口，10 分钟内有效，请勿转发。\n' + url + '\n按 Ctrl+C 安全停止。\n')
    if (values.open) {
      const app = process.platform === 'darwin' ? 'open' : 'xdg-open'
      const child = spawn(app, [url], { detached: true, stdio: 'ignore' })
      child.on('error', () => console.warn('请手动打开上方本机入口。'))
      child.unref()
    }
    const stop = () => {
      void api.close().catch(() => {
        process.exitCode = 1
      })
    }
    process.once('SIGINT', stop)
    process.once('SIGTERM', stop)
  } catch (e) {
    await api.close()
    throw e
  }
}
main().catch((e) => {
  console.error(
    e.code === 'EADDRINUSE' ? '端口已占用，请用 --port 选择其他端口。' : redact(e.message ?? '启动失败'),
  )
  process.exitCode = 1
})
