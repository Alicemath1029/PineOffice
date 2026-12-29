// Run only from the reviewed controller checkout. Commands arrive on the
// operator's stdin, never on the data plane or through a candidate plugin.
import assert from 'node:assert/strict'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
import { parseArgs } from 'node:util'
import { capture, plan, review } from './self-validation.mjs'
import { digest } from './self-policy.mjs'
import { hostTools } from './upgrade-process.mjs'
import { verifyArtifact } from './upgrade-artifact.mjs'
import { managedSchemaHash } from './upgrade-data.mjs'
import { supervisor } from './upgrade-control.mjs'

const checkout = fileURLToPath(new URL('..', import.meta.url))
export function verifiedSubmission({ report, receipt, source = checkout }) {
  const location = realpathSync(report)
  const bytes = readFileSync(location)
  assert.equal(digest(bytes), receipt, '请使用独立保管的完整验收回执。')
  const data = JSON.parse(bytes)
  // Re-evaluate the entire frozen gate without requiring build-only tools
  // such as pnpm, Docker or Git on the runtime machine. Pin runtime tools below.
  const expected = plan(capture(resolve(source)), data.plan.tools)
  assert.equal(expected.tools.platform, process.platform)
  assert.equal(expected.tools.arch, process.arch)
  review(data, expected, (id) => readFileSync(join(dirname(location), id + '.json'), 'utf8'))
  const { artifact, schema } = data.results.find((r) => r.id === 'upgrade').evidence
  const path = join(dirname(location), 'artifact')
  verifyArtifact(path, artifact)
  const host = hostTools()
  for (const key of ['node', 'daemon', 'layerfsBinary'])
    assert.equal(expected.tools.versions[key], host[key])
  assert.equal(expected.tools.layerfs, host.cli)
  assert.equal(JSON.parse(readFileSync(join(path, 'package.json'))).lock, expected.lock)
  return {
    path,
    release: {
      artifact,
      lock: expected.lock,
      receipt,
      source: expected.candidate,
      policy: expected.policy,
      schema,
      schemaHash: managedSchemaHash,
      host,
    },
  }
}

async function main() {
  process.umask(0o077)
  const { values } = parseArgs({ options: { lab: { type: 'string' } } })
  const lab = await supervisor(values.lab)
  const lines = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity })
  const print = (value) => console.log(JSON.stringify(value))
  let pending
  const shutdown = () => {
    lines.close()
    process.stdin.pause()
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  print(lab.summary())
  try {
    for await (const line of lines) {
      try {
        assert.ok(line.length <= 8192)
        const request = JSON.parse(line)
        if (request.op === 'close') break
        if (request.op === 'status') print(lab.summary())
        else if (request.op === 'history') print(lab.history())
        else if (request.op === 'learning') print(lab.learning())
        else if (request.op === 'inspect') {
          pending = undefined
          const submission = request.action === 'stage' ? verifiedSubmission(request) : undefined
          const plan = lab.inspect(request.action, submission?.release)
          pending = { id: randomUUID(), action: request.action, submission }
          print({ ...plan, id: pending.id })
        } else if (request.op === 'confirm') {
          const item = pending
          pending = undefined
          assert.ok(item && item.id === request.id, '需要重新核对操作。')
          print(await lab.execute(item.action, request, item.submission))
        } else if (request.op === 'probe') {
          // The test client has no access to the upstream session or
          // controller. Never print its bearer capability or database paths.
          const { origin, token } = lab.client()
          const r = await fetch(origin + '/api/workspaces', {
            headers: { authorization: 'Bearer ' + token },
            redirect: 'error',
            signal: AbortSignal.timeout(6000),
          })
          assert.equal(r.status, 200, '流量入口未就绪。')
          const { workspaces, total } = await r.json()
          print({ origin, offices: total ?? workspaces.length, active: lab.summary().active })
        } else throw new Error('无法识别操作。')
      } catch (error) {
        print({
          error: '控制操作未完成，请核对当前状态和证据。',
          code: error.code ?? 'refused',
          status: lab.summary(),
        })
      }
    }
  } finally {
    shutdown()
    await lab.close()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => {
    console.error('无法接管该演练，请核对受管目录、控制锁和历史记录。')
    process.exitCode = 1
  })
