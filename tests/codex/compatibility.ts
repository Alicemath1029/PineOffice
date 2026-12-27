// Opt-in CLI compatibility smoke. Uses a blank home and empty working directory,
// opens two ephemeral threads, and never sends a model turn.
import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session, runtime } from '../../apps/server/codex/session.js'
import { environment } from '../../apps/server/codex/policy.js'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'pine.protocol.')))
const cwd = join(root, 'sample')
const out = join(root, 'schema')
const home = join(root, 'home')

interface Schema {
  required?: string[]
  properties?: Record<string, Schema>
  definitions: Record<string, Schema>
  enum?: string[]
  oneOf?: Schema[]
}

const schemas = [
  'v1/InitializeParams',
  'v2/ConfigReadParams',
  'v2/ModelListParams',
  'v2/ThreadStartParams',
  'v2/ThreadStartResponse',
  'v2/ListMcpServerStatusParams',
  'v2/TurnStartParams',
  'v2/TurnSteerParams',
  'v2/TurnInterruptParams',
  'v2/TurnCompletedNotification',
  'v2/ItemCompletedNotification',
  'v2/ServerRequestResolvedNotification',
  'v2/ThreadReadParams',
  'CommandExecutionRequestApprovalParams',
  'FileChangeRequestApprovalParams',
  'PermissionsRequestApprovalResponse',
]
function load(name: string): Schema {
  return JSON.parse(readFileSync(join(out, name + '.json'), 'utf8'))
}
function snapshot() {
  const fields = Object.fromEntries(
    schemas.map((name) => {
      const schema = load(name)
      return [
        name,
        { required: schema.required?.sort() ?? [], keys: Object.keys(schema.properties ?? {}).sort() },
      ]
    }),
  )
  const decisions = ['CommandExecution', 'FileChange'].map((kind) => {
    const d = load(kind + 'RequestApprovalResponse').definitions[kind + 'ApprovalDecision']
    return [kind, d.oneOf?.flatMap((option) => option.enum ?? []).sort()]
  })
  const policies = load('v2/TurnStartParams').definitions.SandboxPolicy.oneOf
  return {
    fields,
    decisions: Object.fromEntries(decisions),
    sandbox: policies?.map((option) => ({
      type: option.properties?.type.enum?.[0],
      keys: Object.keys(option.properties ?? {}).sort(),
    })),
    statuses: load('v2/TurnCompletedNotification').definitions.TurnStatus.enum?.sort(),
  }
}

try {
  mkdirSync(cwd)
  mkdirSync(home, { mode: 0o700 })
  process.env.HOME = home
  process.env.PINE_CODEX_HOME = home
  const opts = { cwd, timeout: 60_000, env: environment(), encoding: 'utf8' as const }
  const version = execFileSync('codex', ['--version'], opts).trim()
  execFileSync('codex', ['app-server', 'generate-json-schema', '--out', out], opts)
  const actual = snapshot()
  if (process.argv.includes('--print-schema')) {
    console.log(JSON.stringify(actual, null, 2))
  } else {
    const expected = JSON.parse(
      readFileSync(new URL('./fixtures/protocol-0.144.6.json', import.meta.url), 'utf8'),
    )
    assert.deepEqual(
      actual,
      expected,
      'Non-experimental app-server schema changed. Review before updating fixtures.',
    )
    for (const write of [false, true]) {
      const session = new Session(
        runtime,
        (_method, _params, id) => session.denyUnsupported(id),
        () => {},
      )
      try {
        const rpc = await session.connect(cwd)
        assert.ok(await session.newThread(rpc, cwd, write, true))
      } finally {
        session.close()
      }
    }
    console.log(version, 'schema, handshake, read-only and workspace-write ephemeral threads verified')
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
