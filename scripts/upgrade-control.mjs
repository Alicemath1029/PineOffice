// Trusted operator process, exclusively for synthetic data on a test Mac.
// There is deliberately no way to select an existing application data path.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'
import { tmpdir } from 'node:os'
import { hash } from './self-policy.mjs'
import { installArtifact, verifyArtifact } from './upgrade-artifact.mjs'
import { boot, makeSlot, idle, hostTools } from './upgrade-process.mjs'
import { checkMigration, inspectData, managedSchemaHash } from './upgrade-data.mjs'
import { openRouter } from './upgrade-router.mjs'
import {
  activationPolicy,
  checkDeadline,
  defaultWindowMs,
  learningReport,
  trialPlan,
} from './upgrade-learning.mjs'

const hex = /^[0-9a-f]{64}$/
const schema = { schema: 13, schemaHash: managedSchemaHash }
const prefix = join(process.platform === 'darwin' ? '/private/tmp' : realpathSync(tmpdir()), 'pine-up-')
const empty = { phase: 'empty', stable: null, previous: null, staged: null, active: null, identity: null }
function privateItem(name, dir = false) {
  const stat = lstatSync(name)
  assert.ok(
    realpathSync(name) === name &&
      (dir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1) &&
      !(stat.mode & 0o077) &&
      stat.uid === process.getuid(),
    '控制目录路径、所有者或权限无效。',
  )
}

export function newLab() {
  const home = mkdtempSync(prefix)
  writeFileSync(join(home, 'lab.json'), JSON.stringify({ format: 1, home }), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  })
  mkdirSync(join(home, 'releases'), { mode: 0o700 })
  return home
}

// The lock and the durable history use different files. The exclusive lock
// lives for the whole controller lifetime, including all asynchronous probes.
export function journal(home) {
  assert.ok(
    home.startsWith(prefix) && /^[a-zA-Z0-9]{6}$/.test(home.slice(prefix.length)),
    '只接受专用演练目录。',
  )
  privateItem(home, true)
  privateItem(join(home, 'lab.json'))
  privateItem(join(home, 'releases'), true)
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'lab.json'))), { format: 1, home })
  const dbFile = (name) => {
    const file = join(home, name)
    for (const suffix of ['', '-journal', '-wal', '-shm'])
      if (lstatSync(file + suffix, { throwIfNoEntry: false })) privateItem(file + suffix)
    if (!lstatSync(file, { throwIfNoEntry: false })) writeFileSync(file, '', { flag: 'wx', mode: 0o600 })
    return file
  }
  const lock = new DatabaseSync(dbFile('owner.sqlite'))
  let db
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
    db = new DatabaseSync(dbFile('history.sqlite'))
    db.exec(`PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, action TEXT NOT NULL,
        command TEXT UNIQUE, detail TEXT NOT NULL, state TEXT NOT NULL, digest TEXT NOT NULL) STRICT;
      CREATE TRIGGER IF NOT EXISTS keep_events BEFORE DELETE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;
      CREATE TRIGGER IF NOT EXISTS fixed_events BEFORE UPDATE ON events BEGIN SELECT RAISE(ABORT,'immutable'); END;`)
    const load = db.prepare('SELECT * FROM events ORDER BY seq')
    function readHistory() {
      let version = 0,
        last = '',
        legacyUncertain = 0,
        state = empty
      const entries = []
      for (const row of load.iterate()) {
        const { seq, at, action, command, detail, digest } = row
        assert.ok(
          seq === version + 1 && digest === hash([last, seq, at, action, command, detail, row.state]),
          '控制历史不一致。',
        )
        version = seq
        last = digest
        state = JSON.parse(row.state)
        const parsed = JSON.parse(detail)
        if (action === 'held' && !state.pendingWrites && parsed.uncertainWrites > 0)
          legacyUncertain = parsed.uncertainWrites
        entries.push({ seq, at, action, digest, detail: parsed })
      }
      if (legacyUncertain) state.legacyUncertain = legacyUncertain
      return { version, last, state, entries }
    }
    let { version, last, state } = readHistory()
    function history() {
      // Never train on rows added or replaced outside the held writer.
      const current = readHistory()
      assert.ok(current.version === version && current.last === last, '控制历史不一致。')
      return current.entries
    }
    const view = () => structuredClone({ ...state, version })
    function append(action, patch, details = {}, command = null) {
      const next = { ...state, ...patch }
      const seq = version + 1,
        at = Date.now(),
        json = JSON.stringify(next),
        detail = JSON.stringify(details)
      const receipt = hash([last, seq, at, action, command, detail, json])
      db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?,?)').run(
        seq,
        at,
        action,
        command,
        detail,
        json,
        receipt,
      )
      version = seq
      last = receipt
      state = JSON.parse(json)
      return view()
    }
    function beginWrite(body, generation) {
      assert.ok(
        state.active && state.identity && generation && state.generation === generation,
        '入口代次无效。',
      )
      const { commandId } = body
      if (db.prepare('SELECT 1 FROM events WHERE command=?').get(commandId)) return
      const intent = {
        commandId,
        generation,
        artifact: state.active,
        identity: state.identity,
        requestDigest: hash([null, 'create', body]),
      }
      append('write.intent', { pendingWrites: [...(state.pendingWrites ?? []), intent] }, intent, commandId)
      return intent
    }
    function settled(intent) {
      const pending = state.pendingWrites.filter((w) => w.commandId !== intent.commandId)
      assert.equal(pending.length + 1, state.pendingWrites.length)
      return pending
    }
    function finishWrite(intent, { status, body }) {
      const result = status === 200 ? { workspaceId: JSON.parse(body).id } : {}
      append('write.confirmed', { pendingWrites: settled(intent) }, { ...intent, status, ...result })
    }
    function authorize(plan, confirmation) {
      const { id, version: expected, approval, reason } = confirmation
      assert.ok(
        typeof id === 'string' &&
          /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id) &&
          !db.prepare('SELECT 1 FROM events WHERE command=?').get(id),
        '重复或无效命令。',
      )
      assert.ok(
        typeof reason === 'string' && reason.trim() && reason.length <= 180 && !/[\x00-\x1f]/.test(reason),
        '请记录演练原因。',
      )
      assert.ok(
        version === expected && approval === hash([home, last, version, plan]),
        '需要核对当前代次和制品摘要。',
      )
      // Trial authorization and withdrawal have no external effects. Commit
      // each in one row. Consume a grant before attempting any cutover.
      let change = { phase: 'pending', approvedTrial: null }
      if (plan.action === 'trial') change = { approvedTrial: plan.trial }
      if (plan.action === 'withdraw') change = { approvedTrial: null }
      if (plan.action === 'reconcile')
        change = {
          phase: 'held',
          active: null,
          approvedTrial: null,
          observingTrial: null,
          pendingWrites: settled(plan.intent),
          reconciled: plan.fingerprint,
        }
      if (plan.trial && plan.action !== 'withdraw') checkDeadline(plan.trial)
      return append('authorize.' + plan.action, change, { plan, reason, approval }, id)
    }
    return {
      view,
      append,
      authorize,
      beginWrite,
      finishWrite,
      inspect: (plan) => ({ version, approval: hash([home, last, version, plan]), plan }),
      history,
      close() {
        db.close()
        lock.close()
      },
    }
  } catch (error) {
    db?.close()
    lock.close()
    throw error
  }
}

export function releaseInfo(info) {
  for (const key of ['artifact', 'source', 'lock', 'policy', 'receipt'])
    assert.ok(typeof info[key] === 'string' && hex.test(info[key]), '交付证据不完整。')
  assert.deepEqual(info.host, hostTools())
  checkMigration(schema, info)
  return structuredClone(info)
}

export async function supervisor(home = newLab()) {
  const log = journal(home)
  let router
  try {
    router = await openRouter(log)
  } catch (err) {
    log.close()
    throw err
  }
  const live = join(home, 'live'),
    data = join(live, 'data')
  const artifact = (info) => {
    assert.ok(info && hex.test(info.artifact))
    privateItem(join(home, 'releases'), true)
    return join(home, 'releases', info.artifact)
  }
  let instance,
    busy = false,
    closed = false,
    healthy = 0,
    since,
    activation,
    baseline,
    health
  const version = () => log.view()
  const manualRecovery = (s) => {
    if (s.legacyUncertain) return '旧控制记录缺少待核对写入编号。请保留现场，关闭后不带 --lab 启动新演练。'
    if (!s.identity && (s.initializing || lstatSync(live, { throwIfNoEntry: false })))
      return '首次初始化未完成。请保留 live 现场，关闭后不带 --lab 启动新演练。'
  }
  const summary = () => {
    const s = version()
    return {
      home,
      ...s,
      manualRecovery: busy && s.phase === 'pending' ? undefined : manualRecovery(s),
      connected: !!instance && !instance.ended,
      healthy,
      requiredWindowMs: s.observingTrial?.windowMs ?? defaultWindowMs,
      observedMs: since === undefined ? 0 : Math.round(performance.now() - since),
      health,
      traffic: {
        ...router.metrics(),
        uncertainWrites: instance
          ? router.uncertainWrites()
          : (s.pendingWrites?.length ?? s.legacyUncertain ?? 0),
      },
    }
  }
  const commandPlan = (action, info) => {
    const s = version()
    const stable = s.stable?.artifact ?? null
    const advice = manualRecovery(s)
    if (advice) throw new Error(advice)
    if (action === 'reconcile') {
      const intent = s.pendingWrites?.[0]
      assert.ok(
        !instance && intent && s.identity === intent.identity && s.generation === intent.generation,
        '需要先停机并检查未决写入。',
      )
      log.history()
      const proof = inspectData(data, intent)
      assert.equal(proof.identity, intent.identity, '数据身份已变化。')
      if (s.reconciled) assert.equal(proof.fingerprint, s.reconciled, '已核对的受管数据发生变化。')
      return { action, intent, result: proof.write, fingerprint: proof.fingerprint }
    }
    assert.ok(!s.pendingWrites?.length, '有未确认的写入，请先停机核对。')
    if (action === 'stage') {
      assert.ok(
        !s.staged && (!s.stable ? !instance : instance && s.phase === 'serving'),
        '请先恢复稳定版或处理已有候选。',
      )
      assert.notEqual(info.artifact, stable, '候选与在服制品相同。')
      return { action, stable, release: releaseInfo(info) }
    }
    if (action === 'activate') {
      assert.ok(s.staged && s.phase === 'staged' && (!s.stable || instance), '请先完成独立部署。')
      const policy = activationPolicy(s.approvedTrial ? log.history() : [], s)
      return { action, stable, release: s.staged, automaticRollback: stable, ...policy }
    }
    if (action === 'trial') {
      assert.ok(instance && !s.approvedTrial, '请核对稳定实例和待用许可。')
      return trialPlan(log.history(), s)
    }
    if (action === 'withdraw') {
      assert.ok(instance && s.phase === 'staged' && s.approvedTrial, '没有待用的观察许可。')
      return { action, trial: s.approvedTrial }
    }
    if (action === 'promote') {
      assert.ok(
        instance && s.phase === 'observing' && s.active && s.active === s.staged?.artifact,
        '没有正在观察的候选。',
      )
      return {
        action,
        stable,
        release: s.staged,
        windowMs: s.observingTrial?.windowMs ?? defaultWindowMs,
        observation: s.observingTrial ?? null,
      }
    }
    if (action === 'rollback') {
      const release = s.phase === 'observing' ? s.stable : s.phase === 'serving' ? s.previous : null
      assert.ok(instance && release, '没有可回滚的稳定制品。')
      return { action, from: s.active, release }
    }
    if (action === 'recover') {
      assert.ok(!instance && s.stable && s.identity, '需先核对上次实例，不能自动恢复。')
      return { action, release: s.stable, identity: s.identity }
    }
    if (action === 'discard') {
      assert.ok(s.staged && s.phase !== 'observing' && !!s.active === !!instance, '无法撤回候选。')
      return { action, stable, release: s.staged }
    }
    throw new Error('不支持的控制操作。')
  }
  const reset = () => {
    healthy = 0
    since = undefined
    activation = undefined
    health = undefined
  }
  async function offline(current) {
    const state = inspectData(data)
    checkMigration(state, current)
    if (version().identity) assert.equal(state.identity, version().identity, '数据与稳定实例不匹配。')
    return state
  }
  async function retire() {
    await router.pause()
    if (!instance) return
    if (!instance.ended) await instance.stop()
    instance = undefined
  }
  async function hold(cause) {
    await router.pause()
    if (instance && !instance.ended) {
      try {
        await instance.terminate()
      } catch {
        /* keep the lock and refuse another writer */
      }
    }
    if (instance?.ended) instance = undefined
    reset()
    log.append(
      'held',
      { phase: 'held', active: null, approvedTrial: null, observingTrial: null },
      { cause, uncertainWrites: router.uncertainWrites(), traffic: router.metrics() },
    )
  }
  async function deploy(info, path) {
    const dest = artifact(info)
    if (lstatSync(dest, { throwIfNoEntry: false })) verifyArtifact(dest, info.artifact)
    else installArtifact(path, dest, info.artifact)
    const slot = mkdtempSync(join(home, 'pre-'))
    const preview = join(slot, 'trial')
    makeSlot(preview)
    const child = await boot(preview, dest, info)
    try {
      const probe = await child.probe()
      assert.ok(probe.total === 1 && probe.identity !== version().identity, '候选必须使用隔离数据。')
      await child.stop()
    } finally {
      if (!child.ended) await child.terminate()
    }
    const proof = inspectData(join(preview, 'data'))
    checkMigration(proof, info)
    verifyArtifact(dest, info.artifact)
    log.append(
      'deployed',
      { staged: info, phase: 'staged' },
      { artifact: info.artifact, probe: proof.identity, schema: proof.schemaHash },
    )
  }
  async function transfer(info, action, trial = null) {
    const dest = artifact(info)
    releaseInfo(info)
    verifyArtifact(dest, info.artifact)
    const s = version()
    if (s.stable) checkMigration(s.stable, info)
    const before = router.metrics()
    if (instance) assert.equal(router.uncertainWrites(), 0, '有写入未确认，请先核对。')
    await retire()
    assert.ok(!version().pendingWrites?.length, '排空期间有未确认的写入。')
    if (action === 'activate') assert.equal(router.metrics().failed, before.failed, '排空期间探测未通过。')
    let snapshot
    if (!s.identity) {
      assert.equal(action, 'activate')
      log.append('initialize', { initializing: true })
      makeSlot(live)
    } else snapshot = await offline(info)
    if (s.reconciled) assert.equal(snapshot?.fingerprint, s.reconciled, '已核对的受管数据发生变化。')
    log.append('drained', {}, { action, artifact: info.artifact, before: snapshot?.fingerprint })
    // Open once without admitting traffic. Validate that startup has made
    // no logical changes before authorizing an actual writer.
    try {
      const trial = await boot(live, dest, info)
      try {
        await trial.stop()
      } finally {
        if (!trial.ended) await trial.terminate()
      }
    } catch (error) {
      if (action !== 'activate' || !s.stable || !snapshot) throw error
      assert.deepEqual(await offline(s.stable), snapshot, '试开失败且数据有变化，需人工核对。')
      log.append('trial.failed', { phase: 'pending' }, { artifact: info.artifact })
      return transfer(s.stable, 'auto-rollback')
    }
    const verified = await offline(info)
    if (snapshot) assert.deepEqual(verified, snapshot, '试开库改变了数据，须人工核对。')
    log.append(
      'compatible',
      { identity: verified.identity, initializing: false },
      { schema: verified.schemaHash, fingerprint: verified.fingerprint },
    )
    instance = await boot(live, dest, info)
    assert.equal(instance.initial.identity, verified.identity)
    assert.equal((await instance.command('resume')).draining, false)
    const observing = action === 'activate'
    reset()
    baseline = router.metrics().failed
    const patch = observing
      ? { phase: 'observing' }
      : { phase: 'serving', stable: info, staged: null, previous: action === 'recover' ? s.previous : null }
    const started = log.append(
      action,
      {
        ...patch,
        active: info.artifact,
        observingTrial: trial,
        generation: version().version + 1,
        reconciled: null,
      },
      {
        artifact: info.artifact,
        from: s.active,
        identity: verified.identity,
        ...(observing ? { windowMs: trial?.windowMs ?? defaultWindowMs, trial } : {}),
      },
    )
    if (observing) activation = started.version
    router.route(instance.target, started.version)
    since = performance.now()
  }
  async function observe() {
    const s = version()
    assert.ok(instance && !instance.ended, '受管实例已退出。')
    const { status, identity, total } = await instance.probe()
    assert.ok(
      !status.draining &&
        identity === s.identity &&
        !router.uncertainWrites() &&
        router.metrics().failed === baseline,
      '在服检查未通过。',
    )
    health = {
      rss: status.rss,
      failed: status.failed,
      pending: status.pending,
      active: status.active,
      offices: total,
      at: Date.now(),
    }
    healthy++
  }
  async function monitor() {
    if (busy || closed || !instance) return
    busy = true
    try {
      await observe()
    } catch {
      const s = version()
      // An interrupted HTTP write may have committed. Do not resubmit or
      // change the writer behind an unresolved request.
      if (s.phase === 'observing' && s.stable && !router.uncertainWrites()) {
        log.append(
          'health.failed',
          { phase: 'pending' },
          { artifact: s.active, activation, elapsedMs: Math.floor(performance.now() - since) },
        )
        try {
          await transfer(s.stable, 'auto-rollback')
        } catch {
          await hold('rollback-unconfirmed')
        }
      } else await hold('health-unconfirmed')
    } finally {
      busy = false
    }
  }
  const timer = setInterval(() => void monitor().catch(() => void router.pause()), 500)
  timer.unref()
  async function execute(action, confirmation, submission) {
    assert.ok(!closed && !busy, '控制器正在处理其它操作。')
    busy = true
    try {
      const s = version()
      const plan = commandPlan(action, submission?.release)
      confirmation = structuredClone(confirmation)
      if (action === 'activate') {
        // If a staged image or fallback was changed, leave the healthy
        // process serving. No cutover intent has yet been committed.
        for (const release of [s.staged, s.stable].filter(Boolean)) {
          releaseInfo(release)
          verifyArtifact(artifact(release), release.artifact)
        }
        if (instance) await observe()
      }
      if (action === 'promote')
        assert.ok(healthy >= 4 && performance.now() - since >= plan.windowMs, '健康观察未完成。')
      // No await between checking the confirmation and consuming its id.
      log.authorize(plan, confirmation)
      if (action === 'trial' || action === 'withdraw' || action === 'reconcile') return summary()
      try {
        if (action === 'stage') await deploy(plan.release, submission.path)
        else if (action === 'discard')
          log.append('discard', { phase: instance ? 'serving' : 'empty', staged: null })
        else if (action === 'promote') {
          await observe()
          assert.ok(!version().pendingWrites?.length, '观察期间有写入尚未确认。')
          verifyArtifact(artifact(plan.release), plan.release.artifact)
          log.append(
            'promote',
            {
              stable: plan.release,
              previous: s.stable,
              staged: null,
              phase: 'serving',
              observingTrial: null,
            },
            {
              samples: healthy,
              ms: Math.round(performance.now() - since),
              health,
              observation: plan.observation,
            },
          )
        } else await transfer(plan.release, action, plan.trial)
      } catch (error) {
        if (action === 'stage') log.append('stage.failed', { phase: s.phase })
        else await hold('transition-unconfirmed')
        throw error
      }
      return summary()
    } finally {
      busy = false
    }
  }
  async function close() {
    if (closed) return
    closed = true
    clearInterval(timer)
    while (busy) await new Promise((resolve) => setTimeout(resolve, 20))
    try {
      try {
        await retire()
        log.append('shutdown', {
          phase: 'stopped',
          active: null,
          approvedTrial: null,
          observingTrial: null,
        })
      } catch {
        await hold('shutdown-unconfirmed')
      }
    } finally {
      await router.close()
      log.close()
    }
  }
  return {
    home,
    summary,
    learning: () => learningReport(log.history(), version()),
    inspect: (action, info) => log.inspect(commandPlan(action, info)),
    execute,
    close,
    history: log.history,
    client: () => ({ origin: router.origin, token: router.token }),
    // The smoke harness waits for a probe to finish before issuing a command.
    // Neither this signal nor a process identifier is exposed to the app.
    busy: () => busy,
    pid: () => instance?.pid,
  }
}
