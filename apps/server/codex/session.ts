import { argumentsFor, checkConfig, checkThread, checkTools, environment, guardrails } from './policy.js'
import {
  CodexError,
  record,
  launch,
  Rpc,
  unavailable,
  type Launch,
  type Row,
  type RequestId,
} from './transport.js'

// Server-only dependency injection. No executable names, env maps, timeouts or
// RPC methods are accepted in browser requests.
export interface Runtime {
  launch: Launch
  rpcTimeout: number
  approvalTimeout: number
  runTimeout: number
}

export const runtime: Runtime = {
  launch,
  rpcTimeout: 45_000,
  approvalTimeout: 120_000,
  runTimeout: 30 * 60_000,
}

const textDisabled = [
  'computer_use',
  'browser_use_external',
  'standalone_web_search',
  'multi_agent_v2',
  'artifact',
  'request_permissions_tool',
]

export class Session {
  private peer?: Rpc
  private disabled: string[] = []
  private stopped = false
  private model?: string
  selectedDefault = false
  constructor(
    private readonly runtime: Runtime,
    private readonly incoming: (m: string, p: Row, id?: RequestId) => void,
    private readonly onLoss: (reason: CodexError) => void,
    private readonly textOnly = false,
  ) {}

  private open(cwd: string, disabled: string[], shell: boolean) {
    if (this.stopped) throw unavailable()
    const args = argumentsFor(cwd, disabled, shell)
    if (this.textOnly) {
      if (shell) throw unavailable()
      for (const feature of textDisabled) args.push('-c', 'features.' + feature + '=false')
    }
    const child = this.runtime.launch(cwd, args, environment())
    const peer = new Rpc(
      child,
      (source, method, params, id) => {
        if (source === this.peer) this.incoming(method, params, id)
      },
      (source, error) => {
        if (source === this.peer) this.onLoss(error)
      },
      this.runtime.rpcTimeout,
    )
    this.peer = peer
    return peer
  }

  async connect(cwd: string, shell = true) {
    // Empty TOML tables are merged with user settings by the CLI. Discover
    // names via config/read before creating any thread, then explicitly disable
    // those servers at launch and verify the effective config again.
    for (let pass = 0; pass < 2; pass++) {
      const rpc = this.open(cwd, this.disabled, shell)
      await rpc.request('initialize', {
        clientInfo: { name: 'pine_office', title: 'Pine Office', version: '1.0.0' },
        capabilities: { experimentalApi: false, requestAttestation: false },
      })
      rpc.notify('initialized')
      const config = await rpc.request('config/read', { cwd, includeLayers: false })
      const effective = checkConfig(config, cwd, shell)
      const preferences = config.config as Row
      const features = preferences.features
      if (this.textOnly && (!record(features) || textDisabled.some((key) => features[key] !== false)))
        throw unavailable()
      if (!preferences.model_provider || preferences.model_provider === 'openai') {
        this.model = typeof preferences.model === 'string' ? preferences.model : undefined
      }
      this.disabled = effective.names
      if (!effective.enabled) return rpc
      rpc.close()
    }
    throw new CodexError('本机扩展工具未能安全关闭，已取消派单。')
  }

  async newThread(
    rpc: Rpc,
    cwd: string,
    write: boolean,
    ephemeral = false,
    model?: string,
    resume?: string,
  ) {
    if (this.textOnly && (write || resume)) throw unavailable()
    // An older explicit OpenAI model may no longer be offered to this login.
    // Resolve that before dispatch. Never retry turn/start on a model error.
    let selected = model || undefined
    if (this.model && !selected) {
      const { data, nextCursor } = await rpc.request('model/list', { includeHidden: false, limit: 100 })
      if (
        Array.isArray(data) &&
        nextCursor == null &&
        !data.some((m) => record(m) && (m.model === this.model || m.id === this.model))
      ) {
        const fallback = data.find((m) => record(m) && m.isDefault === true && m.hidden === false)
        if (
          record(fallback) &&
          typeof fallback.model === 'string' &&
          /^[a-zA-Z0-9._-]{1,120}$/.test(fallback.model)
        ) {
          selected = fallback.model
          this.selectedDefault = true
        }
      }
    }
    const response = await rpc.request(resume ? 'thread/resume' : 'thread/start', {
      model: selected,
      cwd,
      ...(resume ? { threadId: resume } : { ephemeral: this.textOnly || ephemeral }),
      ...guardrails(write),
      sandbox: write ? 'workspace-write' : 'read-only',
      developerInstructions: this.textOnly
        ? '仅处理本轮提供的文字材料和要求，直接返回文字成果。禁止调用任何工具、执行命令、访问文件、目录、凭据、网络或其他会话。没有依据的内容须明确标注。'
        : '只处理当前任务目录中的项目。不得访问外部目录、凭据、网络或其他用户会话，不得更改版本控制元数据、提交或发布。' +
          (write ? '只修改任务要求的文件。' : '只读检查，不要更改任何文件。'),
    })
    const id = checkThread(response, cwd, write)
    if (this.textOnly && (!record(response.thread) || response.thread.ephemeral !== true))
      throw unavailable()
    if (resume && id !== resume) throw unavailable()
    checkTools(await rpc.request('mcpServerStatus/list', { threadId: id, limit: 256 }), this.disabled)
    return id
  }

  denyUnsupported(id?: RequestId) {
    if (id !== undefined) this.peer?.respond(id, null)
  }

  close() {
    this.stopped = true
    this.peer?.close()
  }
}
