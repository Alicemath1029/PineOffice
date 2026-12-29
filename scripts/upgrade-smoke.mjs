// Test-only controller fixture. No operational approvals, production data,
// listener addresses or executable paths can be supplied by a candidate.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  appendFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { digest } from './self-policy.mjs'
import { pack, verifyArtifact } from './upgrade-artifact.mjs'
import { inspectData, managedSchemaHash } from './upgrade-data.mjs'
import { hostTools } from './upgrade-process.mjs'
import { supervisor } from './upgrade-control.mjs'

process.umask(0o077)
const build = process.cwd()
const base = /^\/private\/tmp\/pine-gate-[\w-]+\/source$/.test(build)
  ? dirname(build)
  : mkdtempSync('/private/tmp/po-art-')
const path = join(base, 'artifact')
const artifact = pack(build, path)
const oldBuild = mkdtempSync('/private/tmp/po-old-')
for (const name of ['fixtures/storefront', 'package.json', 'pnpm-lock.yaml', 'dist'])
  cpSync(join(build, name), join(oldBuild, name), { recursive: true })
const old = join(base, 'baseline')
// The compatibility fixture shares the v13 protocol, but runs a distinct
// server and serves a distinct homepage. It must be confined by the launcher.
let lab = await supervisor()
const home = lab.home
const secret = join(home, 'sentinel')
writeFileSync(secret, 'only-controller')
const entry = join(oldBuild, 'dist/apps/server/managed.js')
const html = join(oldBuild, 'dist/web/index.html')
for (const name of [entry, html]) {
  chmodSync(name, 0o600)
}
appendFileSync(html, '\n<!-- v13 rehearsal baseline -->\n')
appendFileSync(
  entry,
  `
import {readFileSync as readProbe,writeFileSync as writeProbe} from 'node:fs'
import {connect as connectProbe} from 'node:net'
import {strict as check} from 'node:assert'
check.throws(()=>readProbe(${JSON.stringify(secret)}),{code:'EPERM'})
check.throws(()=>writeProbe(new URL('./unexpected',import.meta.url),'x'),{code:'EPERM'})
check.equal(process.env.PINE_PUBLIC_ORIGIN,undefined)
check.equal(process.env.DOCKER_HOST,undefined)
await new Promise((resolve,reject)=>{
  const socket=connectProbe(1,'127.0.0.1',()=>{socket.destroy();reject(new Error('outbound allowed'))})
  socket.once('error',e=>{if(e.code==='EPERM'||e.code==='EACCES')resolve();else reject(e)})
})
`,
)
const baseline = pack(oldBuild, old)
assert.notEqual(artifact, baseline)
const submission = (path, artifact) => ({
  path,
  release: {
    artifact,
    source: digest('rehearsal-source-' + artifact),
    lock: digest(readFileSync('pnpm-lock.yaml')),
    policy: digest('rehearsal-policy'),
    receipt: digest('rehearsal-only-' + artifact),
    host: hostTools(),
    schema: 13,
    schemaHash: managedSchemaHash,
  },
})
const seed = submission(old, baseline),
  candidate = submission(path, artifact)
const wait = async (condition) => {
  const until = Date.now() + 25000
  while (!condition()) {
    assert.ok(Date.now() < until, '等待受管实例状态超时。')
    await sleep(80)
  }
}
const doAction = async (action, sub, controller = lab) => {
  if (controller.busy()) await wait(() => !controller.busy())
  const { version, approval } = controller.inspect(action, sub?.release)
  return controller.execute(
    action,
    { id: randomUUID(), version, approval, reason: '测试机合成数据演练' },
    sub,
  )
}
const probe = async (name) => {
  const { origin, token } = lab.client()
  const headers = { authorization: 'Bearer ' + token }
  const r = await fetch(origin + '/api/workspaces', {
    redirect: 'error',
    signal: AbortSignal.timeout(5500),
    headers: {
      ...headers,
      ...(name ? { 'content-type': 'application/json' } : {}),
    },
    ...(name ? { method: 'POST', body: JSON.stringify({ commandId: randomUUID(), name, roots: [] }) } : {}),
  })
  assert.equal(r.status, 200)
  return r.json()
}
const observe = async () => wait(() => lab.summary().observedMs >= 5100 && lab.summary().healthy >= 4)
try {
  await doAction('stage', seed)
  await doAction('activate')
  const origin = lab.client().origin
  const primary = lab.summary().identity
  assert.equal((await probe()).workspaces[0].id, primary)
  await assert.rejects(doAction('promote'), /健康观察/)
  await observe()
  await doAction('promote')
  assert.throws(() => lab.inspect('stage', { ...candidate.release, schema: 14 }), /不兼容/)
  const initial = (await probe('切换前')).id
  const timingFixtures = ['training', 'validation'].map((label) => {
    // Distinct sealed fixtures, each with a real process fault. No synthetic
    // entries are inserted into the operator's history.
    appendFileSync(html, '\n<!-- rehearsal ' + label + ' -->\n')
    const folder = join(base, label)
    return submission(folder, pack(oldBuild, folder))
  })
  // A different package passes preview but refuses the live directory.
  // Recover only after a no-write proof on the same database.
  appendFileSync(entry, "\nif(process.argv[2].endsWith('/live/data'))process.exit(2)\n")
  const rejected = join(base, 'rejected')
  const rejectedDigest = pack(oldBuild, rejected)
  const refusal = submission(rejected, rejectedDigest)
  // A failed first opening has no known identity to recover or overwrite.
  const fresh = await supervisor()
  try {
    await doAction('stage', refusal, fresh)
    await assert.rejects(doAction('activate', undefined, fresh))
    assert.equal(fresh.summary().identity, null)
    assert.match(fresh.summary().manualRecovery, /保留 live 现场/)
    assert.throws(() => fresh.inspect('discard'), /新演练/)
  } finally {
    await fresh.close()
  }
  assert.ok(lstatSync(join(fresh.home, 'live/data')).isDirectory())
  await doAction('stage', refusal)
  await doAction('activate')
  assert.equal(lab.summary().active, baseline)
  assert.ok(lab.history().some((e) => e.action === 'trial.failed'))
  assert.equal(lab.history().at(-1).action, 'auto-rollback')
  const before = lab.pid()
  const deployed = doAction('stage', candidate)
  assert.ok((await probe()).workspaces.some((w) => w.id === initial))
  await deployed
  assert.equal(lab.pid(), before)
  assert.equal(lab.summary().active, baseline)
  assert.equal(lab.learning().status, 'insufficient')
  assert.throws(() => lab.inspect('trial'), /样本不足/)
  assert.ok(
    lab
      .history()
      .filter((e) => e.action === 'deployed')
      .every((e) => e.detail.probe !== primary),
  )
  await doAction('activate')
  assert.notEqual(lab.pid(), before)
  assert.equal(lab.summary().active, artifact)
  assert.equal(lab.client().origin, origin)
  assert.throws(() => inspectData(join(home, 'live/data')), /占用/)
  const additional = (await probe('观察期新增')).id
  process.kill(lab.pid(), 'SIGKILL')
  await wait(() => lab.summary().phase === 'serving')
  assert.equal(lab.summary().active, baseline)
  assert.equal(lab.history().at(-1).action, 'auto-rollback')
  const original = [primary, initial, additional].sort()
  const offices = async () => assert.deepEqual((await probe()).workspaces.map((w) => w.id).sort(), original)
  await offices()
  for (const sub of timingFixtures) {
    await doAction('stage', sub)
    await doAction('activate')
    await observe()
    process.kill(lab.pid(), 'SIGKILL')
    await wait(() => lab.summary().phase === 'serving')
    assert.equal(lab.summary().active, baseline)
    assert.equal(lab.history().at(-1).action, 'auto-rollback')
    await offices()
  }
  await doAction('stage', candidate)
  const report = lab.learning()
  assert.equal(report.status, 'passed')
  assert.equal(report.training.artifact, timingFixtures[0].release.artifact)
  assert.equal(report.validation.artifact, timingFixtures[1].release.artifact)
  await doAction('trial')
  const stale = lab.inspect('activate')
  assert.equal(stale.plan.windowMs, 10000)
  await doAction('withdraw')
  assert.equal(lab.inspect('activate').plan.windowMs, 5000)
  await assert.rejects(
    lab.execute('activate', { ...stale, id: randomUUID(), reason: '撤回后拒绝旧许可' }),
    /代次/,
  )
  await doAction('trial')
  await doAction('activate')
  assert.equal(lab.summary().approvedTrial, null)
  assert.equal(lab.summary().observingTrial.digest, report.digest)
  assert.throws(() => lab.inspect('withdraw'), /待用/)
  await observe()
  await assert.rejects(doAction('promote'), /健康观察/)
  await doAction('rollback')
  assert.equal(lab.summary().active, baseline)
  assert.equal(lab.summary().requiredWindowMs, 5000)
  await offices()
  await doAction('stage', candidate)
  assert.equal(lab.inspect('activate').plan.windowMs, 5000)
  const last = lab.learning()
  assert.notEqual(last.digest, report.digest)
  await doAction('trial')
  await doAction('activate')
  assert.equal(lab.summary().observingTrial.digest, last.digest)
  await wait(() => lab.summary().observedMs >= 10100)
  await doAction('promote')
  assert.ok(lab.history().at(-1).detail.ms >= 10000)
  assert.equal(lab.history().at(-1).detail.observation.digest, last.digest)
  assert.equal(lab.summary().requiredWindowMs, 5000)
  assert.equal(lab.summary().stable.artifact, artifact)
  await lab.close()
  lab = await supervisor(home)
  assert.equal(lab.summary().connected, false)
  await doAction('recover')
  assert.equal(lab.summary().active, artifact)
  await offices()
  await doAction('rollback')
  assert.equal(lab.summary().stable.artifact, baseline)
  await offices()
  assert.equal(readFileSync(secret, 'utf8'), 'only-controller')
  verifyArtifact(path, artifact)
} finally {
  await lab.close()
}
console.log(
  JSON.stringify({
    artifact,
    baseline,
    schema: 13,
    isolated: true,
    denyMigration: true,
    exclusive: true,
    rollback: true,
    observationTrial: true,
    retainedWrites: true,
    stable: true,
    recovered: true,
  }),
)
