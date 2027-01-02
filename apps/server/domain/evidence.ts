import { managed } from './goal-budget.js'
import { requireRunning } from './emergency.js'
import { checkpoint } from '../workspace/backend.js'
import { receipt, verifySuite } from './quality.js'
import { remember } from './context.js'
import { projectCaseLabel, webCases } from '../../../packages/shared/project.js'
import {
  openSync,
  constants,
  closeSync,
  readFileSync,
  realpathSync,
  fstatSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { resolve, sep, relative, join } from 'node:path'
import { Store, uid, sha, Problem, ensure, type DbTask, type DbRun, redact } from '../store/index.js'
import type { Check, Run, Evidence, feedback } from '../../../packages/shared/index.js'
import type { z } from 'zod'
import { caseLabel } from '../../../packages/shared/index.js'

interface FileRecord extends Evidence {
  relativePath: string
  digest: string
}
export type Result = {
  name: string
  status: Check['status']
  message: string
  cause?: 'environment' | 'timeout' | 'unavailable'
  screenshot?: string
  metrics?: unknown
}
function errorLabel(json: string) {
  const cause = JSON.parse(json)?.cause
  return cause === 'timeout' ? '验证超时' : cause === 'unavailable' ? '基础设施不可用' : '环境异常'
}
export class Vault {
  constructor(readonly s: Store) {}
  folder(w: string, id: string) {
    const dir = join(this.s.data, 'artifacts', w, id)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    ensure(realpathSync(dir) === dir, '证据目录不合法。')
    return dir
  }
  private read(w: string, filename: string, kind: string) {
    const file = resolve(filename)
    ensure(
      file.startsWith(join(this.s.data, 'artifacts', w) + sep) && realpathSync(file) === file,
      '无法访问该文件。',
      403,
    )
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      ensure(
        stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= 12 * 1024 * 1024,
        '文件属性不符合要求。',
      )
      const bytes = readFileSync(fd)
      if (kind.startsWith('screenshot.')) {
        ensure(bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', '截图格式无效。')
        const mobile = kind.endsWith('mobile')
        ensure(
          bytes.readUInt32BE(16) === (mobile ? 390 : 1440) &&
            bytes.readUInt32BE(20) === (mobile ? 844 : 900),
          '截图尺寸不符合预期。',
        )
      } else
        ensure(
          (kind === 'patch' || kind === 'changes' || kind === 'report') && !bytes.includes(0),
          '文件类型无效。',
        )
      return bytes
    } finally {
      closeSync(fd)
    }
  }
  add(w: string, v: string, run: string | null, kind: string, path: string, id = uid()) {
    const hash = sha(this.read(w, path, kind))
    this.s.run(
      'INSERT INTO artifacts (id,revision_id,run_id,kind,relative_path,digest) VALUES (?,?,?,?,?,?)',
      id,
      v,
      run,
      kind,
      relative(this.s.data, path),
      hash,
    )
    return id
  }
  get(w: string, id: string) {
    const row = this.s.need<FileRecord>(
      `SELECT a.* FROM artifacts a JOIN revisions v ON a.revision_id=v.id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=? AND a.id=?`,
      w,
      id,
    )
    const file = resolve(this.s.data, row.relativePath)
    let bytes: Buffer
    try {
      bytes = this.read(w, file, row.kind)
    } catch {
      throw new Problem(
        (row.kind.endsWith('.mobile')
          ? '手机截图'
          : row.kind.endsWith('.desktop')
            ? '桌面截图'
            : row.kind === 'changes'
              ? '变更记录'
              : row.kind === 'patch'
                ? '补丁'
                : '验证报告') + '不可读或已被替换，请重新验证。',
      )
    }
    ensure(sha(bytes) === row.digest, '交付文件已变动，请重新验证。')
    return {
      bytes,
      kind: row.kind,
      file,
      version: row.revisionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 10),
    }
  }
  results(r: DbRun, v: string, results: Result[]) {
    for (const result of results) {
      this.s.run(
        'INSERT INTO checks(revision_id,run_id,case_id,status,summary,metrics_json) VALUES (?,?,?,?,?,?)',
        v,
        r.id,
        result.name,
        result.status,
        redact(result.message),
        JSON.stringify(
          result.status === 'error'
            ? { cause: result.cause ?? 'environment', details: result.metrics }
            : (result.metrics ?? {}),
        ),
      )
      if (result.screenshot)
        this.add(r.workspaceId, v, r.id, 'screenshot.' + result.name, result.screenshot)
    }
  }
  latest(task: DbTask, v: string) {
    const s = this.s
    const suite = s.need<Run>(
      "SELECT id,status FROM runs WHERE revision_id=? AND task_id=? AND kind='verification' ORDER BY attempt DESC LIMIT 1",
      v,
      task.id,
    )
    ensure(suite.status === 'completed', '最新一轮验证尚未完成。')
    const checks = s.all<Check & { metricsJson: string }>(
      'SELECT * FROM checks WHERE run_id=? AND revision_id=?',
      suite.id,
      v,
    )
    return { suite, checks }
  }
  report(r: DbRun) {
    const s = this.s
    const w = r.workspaceId,
      t = this.s.task(w, r.taskId),
      v = this.s.revision(t.id, r.revisionId!)
    const { suite, checks } = this.latest(t, v.id)
    this.s.event(
      w,
      'monitor.check',
      '已读取本轮验证记录 · ' +
        checks.filter((c) => c.status === 'passed').length +
        ' / ' +
        checks.length +
        ' 项通过',
      r.taskId,
      r.id,
    )
    const required = JSON.parse(t.acceptanceJson) as string[]
    const proof =
      s.version >= 12 && checkpoint(s, v.id)
        ? verifySuite(s, v, s.job(w, v.sourceRunId!), suite.id, true)
        : undefined
    const passed =
      required.length > 0 &&
      required.length === checks.length &&
      required.every((name) => checks.some((c) => c.caseId === name && c.status === 'passed'))
    const text = [
      passed
        ? required.length === 1 && ['snapshot', 'rebuild'].includes(required[0])
          ? '仅核对版本完整性，功能尚未验证。'
          : '验收项目已通过，请复核变更。'
        : '验收项目未通过，请查看证据后返工。',
      ...(required.some((name) => name === 'build' || name === 'test')
        ? ['npm 结果只记录候选自带脚本的退出状态，请复核脚本和测试范围。']
        : []),
      ...checks.map(
        (c) =>
          (caseLabel[c.caseId] ?? projectCaseLabel(c.caseId)) +
          ' · ' +
          (c.status === 'error' ? errorLabel(c.metricsJson) : c.status === 'passed' ? '通过' : '未通过') +
          '　' +
          c.summary,
      ),
    ].join('\n')
    const report = join(this.folder(w, r.id), 'report.txt')
    writeFileSync(
      report,
      [
        t.title,
        '基线 ' + v.baseCommit,
        '版本 ' + v.treeHash,
        '验证 ' + suite.id,
        ...(proof ? ['策略摘要 ' + proof.policy, '验证证据摘要 ' + proof.digest] : []),
        text,
        ...checks.map((c) => c.caseId + ' ' + c.metricsJson),
        '变更文件',
        ...(JSON.parse(v.filesJson) as string[]),
      ].join('\n'),
      { flag: 'wx', mode: 0o600 },
    )
    const reportId = this.add(w, v.id, r.id, 'report', report)
    this.s.run('INSERT INTO reports (artifact_id,suite_id) VALUES (?,?)', reportId, suite.id)
    if (proof)
      this.s.run(
        'INSERT INTO quality_receipts VALUES(?,?,?,?)',
        suite.id,
        v.id,
        receipt(this.s, suite.id, proof.digest),
        Date.now(),
      )
    this.s.event(w, 'monitor.phase', '已生成验证报告并登记交付证据。', r.taskId, r.id)
    return { text, passed }
  }
  validate(w: string, t: DbTask, revisionId: string, fresh = true) {
    this.inspectChecks(w, t, revisionId, fresh, false)
  }
  // Rework is permitted only for authenticated, complete verification evidence.
  // Failed checks may have no screenshot, e.g. a missing HTML entry point.
  failedChecks(w: string, t: DbTask, revisionId: string) {
    return this.inspectChecks(w, t, revisionId, true, true)
  }
  // Historical failures can inform comparisons, explain past repairs or
  // stop a loop. They can never authorize a new repair or acceptance.
  historicalFailures(w: string, taskId: string, suiteId: string) {
    const suite = this.s.job(w, suiteId)
    ensure(
      suite.taskId === taskId &&
        suite.kind === 'verification' &&
        suite.status === 'completed' &&
        suite.revisionId,
      '历史验证记录不完整。',
    )
    return this.inspectChecks(w, this.s.task(w, taskId), suite.revisionId, true, true, suite)
  }
  private inspectChecks(
    w: string,
    t: DbTask,
    revisionId: string,
    fresh: boolean,
    allowFailure: boolean,
    historical?: DbRun,
  ) {
    const s = this.s,
      id = t.id
    ensure(
      t.workspaceId === w && (historical || t.currentRevisionId === revisionId),
      '交付版本已发生变化。',
    )
    const rev = s.revision(id, revisionId)
    const { suite, checks } = historical
      ? {
          suite: historical,
          checks: s.all<Check & { metricsJson: string }>(
            'SELECT * FROM checks WHERE run_id=? AND revision_id=?',
            historical.id,
            rev.id,
          ),
        }
      : this.latest(t, rev.id)
    ensure(rev.sourceRunId && rev.patchRef, '基线不能验收。')
    const run = s.job(w, rev.sourceRunId)
    ensure(run.kind === 'implementation' && run.status === 'completed', '未找到完整的实现运行。')
    const required = JSON.parse(t.acceptanceJson) as string[]
    ensure(required.length > 0, '缺少验收清单。')
    const proof = (kind: string, runId?: string, fileId?: string) => {
      const row = s.need<Evidence>(
        'SELECT * FROM artifacts WHERE kind=? AND revision_id=? AND (? IS NULL OR run_id=?) AND (? IS NULL OR id=?)',
        kind,
        rev.id,
        runId ?? null,
        runId ?? null,
        fileId ?? null,
        fileId ?? null,
      )
      this.get(w, row.id)
    }
    const native =
      s.version >= 11 && s.one('SELECT 1 FROM revision_checkpoints WHERE revision_id=?', rev.id)
    proof(native ? 'changes' : 'patch', undefined, rev.patchRef)
    const report = s.need<{ artifactId: string }>(
      'SELECT artifact_id FROM reports WHERE suite_id=?',
      suite.id,
    )
    proof('report', undefined, report.artifactId)
    ensure(
      checks.length === required.length && new Set(required).size === required.length,
      '检查结果与验收清单不一致。',
    )
    if (allowFailure) ensure(native && s.version >= 12, '目标验收需要独立版本和质量门禁。')
    if (native && s.version >= 12) {
      const proof = verifySuite(s, rev, run, suite.id, fresh)
      if (allowFailure) ensure(proof, '缺少目标验收策略。')
      if (proof)
        ensure(
          s.one(
            'SELECT 1 FROM quality_receipts WHERE suite_id=? AND revision_id=? AND digest=?',
            suite.id,
            rev.id,
            receipt(s, suite.id, proof.digest),
          ),
          '验证报告与验收凭证不一致。',
        )
    }
    for (const name of required) {
      const item = checks.find((c) => c.caseId === name)
      ensure(
        item && (item.status === 'passed' || (allowFailure && item.status === 'failed')),
        allowFailure
          ? '验收遇到环境异常、超时或缺项，请人工核对。'
          : '尚未通过 ' + (caseLabel[name] ?? projectCaseLabel(name)),
      )
      if (
        /(^|\.)(desktop|mobile)$/.test(name) &&
        (item.status === 'passed' ||
          (webCases.includes(name) && JSON.parse(item.metricsJson)?.failure !== 'prerequisite') ||
          s.one(
            'SELECT 1 FROM artifacts WHERE revision_id=? AND run_id=? AND kind=?',
            rev.id,
            suite.id,
            'screenshot.' + name,
          ))
      )
        proof('screenshot.' + name, suite.id)
    }
    return checks.filter((c) => c.status === 'failed')
  }
  decision(w: string, id: string, body: z.infer<typeof feedback>) {
    ensure(!managed(this.s, id), '目标正在执行，请先停止目标或等待交付。')
    const s = this.s,
      t = s.task(w, id)
    ensure(
      s.office(w).status !== 'archived' &&
        t.status === 'in_review' &&
        t.version === body.expectedVersion &&
        t.currentRevisionId === body.revisionId,
      '工单状态已变化，请重新打开最新版本。',
    )
    const accept = body.decision === 'accept'
    if (accept) {
      requireRunning(s)
      this.validate(w, t, body.revisionId)
    }
    s.run(
      'UPDATE tasks SET version=version+1,status=?,updated_at=?,accepted_by=?,feedback=? WHERE id=?',
      accept ? 'accepted' : 'changes_requested',
      Date.now(),
      accept ? 'local-owner' : null,
      body.comment ?? '',
      id,
    )
    if (accept && t.currentRevisionId) {
      const sourceId = s.revision(t.id, t.currentRevisionId).sourceRunId
      if (sourceId) {
        const run = s.job(w, sourceId)
        remember(s, run, run.result)
      }
    }
    s.event(
      w,
      accept ? 'task.accepted' : 'task.returned',
      accept ? '已验收，交付记录可下载。' : '已退回修改，等待重新派单。',
      id,
    )
    return { id }
  }
}
