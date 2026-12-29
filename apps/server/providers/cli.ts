import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { freshFile, MiB } from '../checkout/io.js'
import type { CodexOptions, CodexResult, CodexRun } from '../codex/index.js'
import { verifyTextOnly } from '../codex/adapter.js'
import { answer } from '../codex/policy.js'
import {
  CliError,
  contextFor,
  parseProposal,
  writeApproved,
  type Context,
  type Proposal,
} from './cli-files.js'

type Provider = 'claude' | 'gemini'
type Runtime = {
  locate: (provider: Provider) => string | undefined
  key: (provider: Provider) => string | undefined
  timeout: number
  approvalTimeout: number
}
const title = { claude: 'Claude Code', gemini: 'Gemini CLI' }
const variable = { claude: 'ANTHROPIC_API_KEY', gemini: 'GEMINI_API_KEY' }
const runtime: Runtime = {
  locate(provider) {
    // Never resolve a binary through a repository-controlled PATH.
    for (const dir of [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      join(homedir(), '.local', 'bin'),
    ]) {
      try {
        const path = realpathSync(join(dir, provider))
        accessSync(path, constants.X_OK)
        if (statSync(path).isFile()) return path
      } catch {
        /* Try the next installation directory. */
      }
    }
  },
  key: (provider) => process.env[variable[provider]]?.trim(),
  timeout: 30 * 60_000,
  approvalTimeout: 120_000,
}
function managedSettings(provider: Provider) {
  const paths =
    provider === 'claude'
      ? [
          '/Library/Application Support/ClaudeCode/managed-settings.json',
          '/Library/Application Support/ClaudeCode/managed-settings.d',
          '/Library/Application Support/ClaudeCode/managed-mcp.json',
          '/etc/claude-code/managed-settings.json',
          '/etc/claude-code/managed-settings.d',
          '/etc/claude-code/managed-mcp.json',
        ]
      : ['/Library/Application Support/GeminiCli', '/etc/gemini-cli']
  return paths.some((path) => existsSync(path))
}
export function providerAvailable(provider: Provider): boolean {
  return (
    process.platform !== 'win32' &&
    !!runtime.locate(provider) &&
    !!runtime.key(provider) &&
    !managedSettings(provider)
  )
}

async function setup(
  provider: Provider,
  model: string | undefined,
  key: string,
  dir: string,
  textOnly = false,
) {
  const home = join(dir, 'home'),
    cwd = join(dir, 'work')
  await mkdir(home, { mode: 0o700 })
  await mkdir(cwd, { mode: 0o700 })
  const env: Record<string, string> = {
    PATH: '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin',
    HOME: home,
    TMPDIR: dir,
    XDG_CONFIG_HOME: home,
    TERM: 'dumb',
    NO_COLOR: '1',
    LANG: 'en_US.UTF-8',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    [variable[provider]]: key,
  }
  const args = ['--output-format', 'json']
  if (model) args.push('--model', model)
  if (provider === 'claude') {
    env.CLAUDE_CONFIG_DIR = join(home, '.claude')
    env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
    args.push(
      '--print',
      '--bare',
      '--tools',
      '',
      '--disallowedTools',
      'mcp__*',
      '--strict-mcp-config',
      '--mcp-config',
      '{"mcpServers":{}}',
      '--disable-slash-commands',
      '--no-session-persistence',
      '--permission-mode',
      'dontAsk',
      '--max-turns',
      '1',
      '--settings',
      '{"disableAllHooks":true}',
    )
  } else {
    const config = join(home, '.gemini')
    await mkdir(config, { mode: 0o700 })
    await freshFile(
      join(config, 'settings.json'),
      JSON.stringify({
        tools: { core: [], allowed: [] },
        admin: {
          extensions: { enabled: false },
          mcp: { enabled: false },
          skills: { enabled: false },
          secureModeEnabled: true,
        },
        hooksConfig: { enabled: false },
        hooks: {},
        mcpServers: {},
        privacy: { usageStatisticsEnabled: false },
        model: { maxSessionTurns: 1 },
        security: { disableYoloMode: true },
        telemetry: { enabled: false },
      }),
    )
    const policy = join(dir, 'deny.toml')
    await freshFile(policy, '[[rule]]\ndecision = "deny"\npriority = 999\n')
    args.push(
      '--prompt',
      textOnly ? '请直接返回所需的文字成果。' : '请仅返回要求的 JSON。',
      '--approval-mode',
      'default',
      '--policy',
      policy,
    )
  }
  return { env, args, cwd }
}
type Row = Record<string, unknown>
const row = (value: unknown): Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {}
const count = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v < 1e12

function geminiUsage(stats: Row) {
  let input = 0,
    output = 0,
    cached = 0
  for (const model of Object.values(row(stats.models))) {
    const tokens = row(row(model).tokens)
    const prompt = tokens.prompt === undefined ? tokens.input : tokens.prompt
    const thoughts = tokens.thoughts === undefined ? 0 : tokens.thoughts
    const read = tokens.cached === undefined ? 0 : tokens.cached
    if (!count(prompt) || !count(tokens.candidates) || !count(thoughts) || !count(read) || read > prompt)
      return
    input += prompt
    output += tokens.candidates + thoughts
    cached += read
  }
  if (input + output > 0 && Number.isSafeInteger(input + output)) return { input, output, cached }
}
function parseOutput(o: CodexOptions, provider: Provider, data: Buffer, key: string, ctx: Context) {
  const invalid = () => new CliError(title[provider] + ' 未返回可验证的交付，请检查 CLI 版本、账号或模型。')
  function delivery(value: unknown): Proposal {
    // Preserve original anchors for the independent isolated validation.
    if (!o.textOnly) return parseProposal(value, ctx, o.onProposal)
    if (typeof value !== 'string' || !value.trim() || value.length > 8000 || value.includes(key))
      throw invalid()
    return { summary: value, files: [] }
  }
  let result: Row
  const text = data.toString('utf8')
  if (!Buffer.from(text).equals(data) || text.includes(key)) throw invalid()
  try {
    result = row(JSON.parse(text))
  } catch {
    throw invalid()
  }
  if (provider === 'claude') {
    const u = row(result.usage)
    const cached = u.cache_read_input_tokens === undefined ? 0 : u.cache_read_input_tokens
    const created = u.cache_creation_input_tokens === undefined ? 0 : u.cache_creation_input_tokens
    const cost = result.total_cost_usd
    if (
      count(u.input_tokens) &&
      count(u.output_tokens) &&
      count(cached) &&
      count(created) &&
      u.input_tokens + cached + created + u.output_tokens > 0
    )
      o.onUsage?.({
        input: u.input_tokens + cached + created,
        cached,
        output: u.output_tokens,
        ...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
      })
    if (
      result.type !== 'result' ||
      result.subtype !== 'success' ||
      result.is_error !== false ||
      result.error ||
      (Array.isArray(result.permission_denials) && result.permission_denials.length)
    )
      throw invalid()
    return delivery(result.structured_output ?? result.result)
  }
  const stats = row(result.stats)
  const usage = geminiUsage(stats)
  if (usage) o.onUsage?.(usage)
  const tools = row(stats.tools).totalCalls
  if (result.error || (tools !== undefined && tools !== 0)) throw invalid()
  return delivery(result.response)
}
function stop(child?: ChildProcessWithoutNullStreams) {
  if (!child?.pid) return
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
}
class CliRun implements CodexRun {
  readonly result: Promise<CodexResult>
  private readonly thread = randomUUID()
  private child?: ChildProcessWithoutNullStreams
  private aborted?: 'interrupt' | 'timeout'
  private cancelApproval?: () => void
  private finished = false
  constructor(
    private readonly options: CodexOptions,
    private readonly rt: Runtime,
    private readonly snapshot?: Context,
  ) {
    const deadline = setTimeout(() => this.abort('timeout'), rt.timeout)
    this.result = this.execute().finally(() => {
      this.finished = true
      clearTimeout(deadline)
    })
  }
  private abort(reason: 'timeout' | 'interrupt') {
    if (this.finished || this.aborted) return
    this.aborted = reason
    this.cancelApproval?.()
    stop(this.child)
  }
  async interrupt() {
    this.abort('interrupt')
    await this.result
  }
  dispose() {
    this.abort('interrupt')
  }
  async steer(_text: string): Promise<void> {
    throw new CliError('当前 CLI 不支持执行中追加，请结束后重新派单。')
  }
  private alive = () => {
    if (this.aborted) throw new CliError('执行已停止。')
  }
  private run(binary: string, config: Awaited<ReturnType<typeof setup>>, ctx: Context, provider: Provider) {
    return new Promise<Buffer>((resolve, reject) => {
      const child = (this.child = spawn(binary, config.args, {
        cwd: config.cwd,
        env: config.env,
        stdio: 'pipe',
        detached: true,
        windowsHide: true,
        shell: false,
      }))
      const chunks: Buffer[] = []
      let size = 0,
        overflow = false,
        failed = false,
        launched = false
      child.stdout.on('data', (part: Buffer) => {
        size += part.length
        if (size > MiB) {
          overflow = true
          stop(child)
        } else chunks.push(part)
      })
      // Never retain stderr. CLI diagnostics can include credentials, private
      // paths, the original prompt, tool output or executable instructions.
      child.stderr.resume()
      child.on('error', () => {
        failed = true
      })
      child.stdin.on('error', () => {
        failed = true
      })
      child.stdout.on('error', () => {
        failed = true
        stop(child)
      })
      child.stderr.on('error', () => {
        failed = true
        stop(child)
      })
      child.once('close', (code) => {
        this.child = undefined
        if (launched) this.options.onActivity?.({ type: 'cli', provider, exit: code })
        if (overflow) reject(new CliError('模型输出超过 1 MiB，请拆分任务。'))
        else if (failed || code !== 0)
          reject(
            new CliError(
              title[provider] + ' 未正常完成。请检查 CLI 版本、模型、网络和 ' + variable[provider] + '。',
            ),
          )
        else resolve(Buffer.concat(chunks))
      })
      // A missing executable never emits 'spawn'. Withhold the request and
      // the meter charge until both the process and the budget are ready.
      child.once('spawn', () => {
        try {
          launched = true
          this.alive()
          this.options.onDispatch?.()
          this.options.onIdentity(this.thread, randomUUID())
          this.options.onScreen?.({ terminal: title[provider] + ' · 正在分析文本快照' })
          child.stdin.end(ctx.prompt)
        } catch {
          failed = true
          stop(child)
        }
      })
    })
  }
  private async approve(plan: Proposal) {
    const o = this.options,
      id = randomUUID(),
      expiresAt = Date.now() + this.rt.approvalTimeout
    const files = plan.files
      .map((file) => file.path + ' (' + Buffer.byteLength(file.content) + ' B)')
      .join('、')
    const summary = '仅向本次独立副本写入 ' + plan.files.length + ' 个文件 · ' + files
    const interrupted = new Promise<boolean>((resolve) => {
      this.cancelApproval = () => resolve(false)
    })
    const limit = setTimeout(() => this.cancelApproval?.(), this.rt.approvalTimeout)
    try {
      const response = o.onApproval({
        id,
        kind: 'file',
        summary,
        expiresAt,
        connectionEpoch: this.thread,
        requestId: randomUUID(),
      })
      if ((await Promise.race([response, interrupted])) !== true || Date.now() >= expiresAt)
        throw new CliError('文件修改未获批准或审批已过期，未写入副本。')
    } finally {
      clearTimeout(limit)
      this.cancelApproval = undefined
      o.onApprovalClosed?.(id)
    }
  }
  private async execute(): Promise<CodexResult> {
    const o = this.options,
      p = o.provider,
      tools = o.tools
    let dir: string | undefined
    try {
      if (p !== 'gemini' && p !== 'claude') throw new CliError('请选择支持的本地模型提供方。')
      const binary = this.rt.locate(p),
        key = this.rt.key(p)
      if (!binary) throw new CliError('本机未找到 ' + title[p] + '，请先安装命令行工具。')
      if (!key) throw new CliError('运行 ' + title[p] + ' 需要在启动工作室前设置 ' + variable[p] + '。')
      if (process.platform === 'win32' || managedSettings(p))
        throw new CliError('此系统或托管配置下无法确认 CLI 工具隔离，已拒绝派单。')
      if (!tools?.includes('read') || typeof o.write !== 'boolean' || (o.write && !tools.includes('write')))
        throw new CliError('成员缺少本次请求所需的读取或修改权限。')
      if (o.model && !/^[\w][\w.-]{0,119}$/.test(o.model)) throw new CliError('模型名称格式不正确。')
      const fixed = this.snapshot && o.onProposal && (o.engineering?.integrated || o.engineering?.review)
      if (!o.prompt.trim() || o.prompt.length > (fixed ? 128_000 : 64_000))
        throw new CliError('任务内容为空或过长。')
      let ctx: Context
      if (o.textOnly) {
        verifyTextOnly(o)
        if (this.snapshot) throw new CliError('通用任务不能提供项目快照。')
        ctx = {
          cwd: o.cwd,
          files: new Map(),
          omitted: 0,
          write: false,
          prompt:
            '只使用本轮文字材料，禁止调用工具、访问文件或网络。直接返回文字成果。\n' +
            JSON.stringify({ task: o.prompt }).replaceAll('@', '\\u0040'),
        }
      } else {
        ctx = this.snapshot ?? (await contextFor(o.cwd, o.prompt, o.write, this.alive, o.assertOwned))
      }
      this.alive()
      dir = await mkdtemp(join(tmpdir(), 'pine-provider-'))
      const config = await setup(p, o.model, key, dir, o.textOnly)
      this.alive()
      o.onMessage(
        o.textOnly
          ? title[p] + ' 仅使用已确认的文字材料，已关闭命令和外部工具。'
          : title[p] +
              ' 仅使用 ' +
              ctx.files.size +
              ' 个文本文件的快照，跳过 ' +
              ctx.omitted +
              ' 项。已关闭命令和外部工具。',
      )
      if (!this.snapshot && !o.textOnly)
        o.onActivity?.({ type: 'snapshot', count: ctx.files.size, skipped: ctx.omitted, isolated: false })
      this.alive()
      const data = await this.run(binary, config, ctx, p)
      this.alive()
      const plan = parseOutput(o, p, data, key, ctx)
      if (o.textOnly) {
        const text = answer(plan.summary, ctx.cwd)
        if (!text) throw new CliError('本次未收到文字成果。')
        return { status: 'completed', text }
      }
      // The isolated runner must stage and approve the exact proposal before writing.
      if (this.snapshot) return { status: 'completed', text: JSON.stringify(plan) }
      if (o.write && !plan.files.length)
        throw new CliError('本轮没有可交付的变更。' + answer(plan.summary, ctx.cwd))
      if (plan.files.length) {
        o.onActivity?.({ type: 'proposal', stage: 'proposed', count: plan.files.length })
        o.onScreen?.({
          code: plan.files
            .map((f) => f.path + '\n' + answer(f.content, ctx.cwd))
            .join('\n\n')
            .slice(0, 8000),
        })
        this.alive()
        await this.approve(plan)
        this.alive()
        await writeApproved(ctx, plan, this.alive)
        o.onActivity?.({ type: 'proposal', stage: 'written', count: plan.files.length })
      }
      return { status: 'completed', text: answer(plan.summary, ctx.cwd) }
    } catch (error) {
      if (this.aborted === 'interrupt') return { status: 'interrupted', text: '执行已停止。' }
      if (this.aborted === 'timeout') return { status: 'failed', text: 'CLI 执行超时，已停止本轮任务。' }
      return {
        status: 'failed',
        text:
          error instanceof CliError ? error.message : '无法核验独立副本或启动模型，请检查版本和目录权限。',
      }
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
export function startProvider(o: CodexOptions): CodexRun {
  return new CliRun(o, runtime)
}
export function startProposal(o: CodexOptions, ctx: Context): CodexRun {
  return new CliRun(o, runtime, ctx)
}
// The runtime boundary lets protocol tests use local fake executables without
// modifying PATH, installing providers or passing a real key.
export function createProviderAdapter(rt: Runtime) {
  return (o: CodexOptions, ctx?: Context): CodexRun => new CliRun(o, rt, ctx)
}
