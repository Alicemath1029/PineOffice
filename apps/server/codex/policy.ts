import { realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, parse } from 'node:path'
import { homedir } from 'node:os'
import { CodexError, record, type Row } from './transport.js'

const disabledFeatures = [
  'apps',
  'plugins',
  'multi_agent',
  'hooks',
  'memories',
  'browser_use',
  'in_app_browser',
  'shell_snapshot',
  'image_generation',
  'remote_plugin',
  'skill_mcp_dependency_install',
  'remote_control',
]
const toolEnv = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM']

export function canonical(cwd: string) {
  try {
    if (!isAbsolute(cwd) || /[\0-\x1f]/.test(cwd)) throw new Error()
    const path = realpathSync(cwd)
    if (path === parse(path).root || path === homedir() || !statSync(path).isDirectory()) throw new Error()
    return path
  } catch {
    throw new CodexError('任务目录不存在或不允许访问。')
  }
}

export function environment() {
  // The CLI owns its saved login. No auth file copies, service cookies, startup
  // tokens, database settings, NODE_OPTIONS or paths relative to the project.
  const env: NodeJS.ProcessEnv = {}
  for (const name of [
    'HOME',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'TERM',
    'SystemRoot',
    'LOCALAPPDATA',
    'USERPROFILE',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  env.PATH = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute).join(delimiter)
  if (!env.PATH) throw new CodexError('没有可用的本机 Codex 路径。')
  const home = process.env.PINE_CODEX_HOME || process.env.CODEX_HOME
  if (home) {
    if (!isAbsolute(home)) throw new CodexError('CODEX_HOME 须为绝对路径。')
    env.CODEX_HOME = home
  }
  return env
}

export function argumentsFor(cwd: string, mcp: string[], shell = true) {
  // -c uses dotted keys. An inline TOML map preserves periods in directory
  // names and stops thread/start from persisting a project trust decision.
  const untrusted: string[] = []
  for (let path = cwd; path !== dirname(path); path = dirname(path)) {
    untrusted.push(JSON.stringify(path) + '={trust_level="untrusted"}')
  }
  const config = [
    'projects={' + untrusted.join(',') + '}',
    ...(!shell ? ['features.shell_tool=false', 'features.unified_exec=false'] : []),
    ...disabledFeatures.map((feature) => 'features.' + feature + '=false'),
    'notify=[]',
    'web_search="disabled"',
    'allow_login_shell=false',
    'approval_policy="never"',
    'sandbox_mode="read-only"',
    'shell_environment_policy.inherit="core"',
    'shell_environment_policy.include_only=' + JSON.stringify(toolEnv),
    'shell_environment_policy.ignore_default_excludes=false',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    'sandbox_workspace_write.exclude_slash_tmp=true',
    'sandbox_workspace_write.writable_roots=[]',
    'sandbox_workspace_write.network_access=false',
    'mcp_servers={' + mcp.map((name) => JSON.stringify(name) + '={enabled=false}').join(',') + '}',
  ]
  return ['app-server', '--stdio', ...config.flatMap((entry) => ['-c', entry])]
}

const unsafe = () => new CodexError('本机 Codex 配置超出任务权限，已停止派单。请检查工具、钩子与执行配置。')

export function checkConfig(response: Row, cwd: string, shellAllowed = true) {
  const config = response.config
  if (
    !record(config) ||
    !record(config.features) ||
    !record(config.projects) ||
    !record(config.projects[cwd]) ||
    config.projects[cwd].trust_level !== 'untrusted' ||
    config.web_search !== 'disabled' ||
    config.allow_login_shell !== false ||
    config.approval_policy !== 'never' ||
    config.sandbox_mode !== 'read-only' ||
    !Array.isArray(config.notify) ||
    config.notify.length
  )
    throw unsafe()
  const features = config.features
  if (!shellAllowed && (features.shell_tool !== false || features.unified_exec !== false)) throw unsafe()
  if (disabledFeatures.some((key) => features[key] !== false)) throw unsafe()
  const shell = config.shell_environment_policy
  if (
    !record(shell) ||
    shell.inherit !== 'core' ||
    shell.ignore_default_excludes !== false ||
    !Array.isArray(shell.include_only) ||
    shell.include_only.some((key: unknown) => typeof key !== 'string' || !toolEnv.includes(key)) ||
    (shell.set != null && (!record(shell.set) || Object.keys(shell.set).length > 0))
  )
    throw unsafe()
  const mcp = config.mcp_servers ?? {}
  if (!record(mcp) || Object.keys(mcp).length > 256) throw unsafe()
  const names = Object.keys(mcp)
  if (names.some((name) => !/^[a-zA-Z0-9_.-]{1,120}$/.test(name))) throw unsafe()
  return {
    names,
    enabled: Object.values(mcp).some((server) => !record(server) || server.enabled !== false),
  }
}

export const guardrails = (write: boolean) => ({
  approvalPolicy: write ? 'on-request' : 'never',
  approvalsReviewer: 'user',
})
export const sandboxPolicy = (write: boolean) =>
  write
    ? {
        type: 'workspaceWrite',
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: true,
        excludeSlashTmp: true,
      }
    : { type: 'readOnly', networkAccess: false }

export function checkThread(result: Row, cwd: string, write: boolean) {
  const sandbox = result.sandbox,
    policy = guardrails(write)
  if (
    !record(result.thread) ||
    !validId(result.thread.id) ||
    result.cwd !== cwd ||
    result.thread.cwd !== cwd ||
    result.approvalPolicy !== policy.approvalPolicy ||
    result.approvalsReviewer !== 'user' ||
    !record(sandbox) ||
    sandbox.networkAccess !== false ||
    sandbox.type !== sandboxPolicy(write).type
  )
    throw unsafe()
  if (
    write &&
    (!Array.isArray(sandbox.writableRoots) ||
      sandbox.writableRoots.some((root) => root !== cwd) ||
      sandbox.excludeTmpdirEnvVar !== true ||
      sandbox.excludeSlashTmp !== true)
  )
    throw unsafe()
  return result.thread.id
}

export function checkTools(inventory: Row, disabled: string[]) {
  if (
    !Array.isArray(inventory.data) ||
    inventory.nextCursor != null ||
    inventory.data.some(
      (m) =>
        !record(m) ||
        typeof m.name !== 'string' ||
        !disabled.includes(m.name) ||
        !record(m.tools) ||
        Object.keys(m.tools).length > 0 ||
        !Array.isArray(m.resources) ||
        m.resources.length > 0 ||
        !Array.isArray(m.resourceTemplates) ||
        m.resourceTemplates.length > 0,
    )
  )
    throw unsafe()
}

export const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)

export function answer(text: string, cwd: string) {
  const cleaned = text
    .slice(0, 32000)
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*/gi, '[密钥已隐藏]')
    .replace(
      /^.*(?:api[_-]?key|secret|token|passw(?:or)?d|authorization|cookie|密码|密钥)["']?\s*[:=].*$/gim,
      '[配置已隐藏]',
    )
    .replace(
      /\b(?:sk-|gh[pousr]_|github_pat_|xox[bp]-|Bearer\s+|Basic\s+)[A-Za-z0-9_.+/=-]{8,}/gi,
      '[凭据已隐藏]',
    )
    .replace(/\b(?:AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g, '[凭据已隐藏]')
    .replace(/(\w+:\/\/)[^/\s]+@/g, '$1[凭据已隐藏]@')
    .replaceAll(cwd, '.')
    .replaceAll(homedir(), '~')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
  return [...cleaned].length > 8000 ? [...cleaned].slice(0, 7999).join('') + '…' : cleaned
}
