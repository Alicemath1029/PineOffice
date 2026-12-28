import { remember } from './context.js'
import { projectCaseLabel } from '../../../packages/shared/project.js'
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
  screenshot?: string
  metrics?: unknown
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
      } else ensure((kind === 'patch' || kind === 'report') && !bytes.includes(0), '文件类型无效。')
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
        JSON.stringify(result.metrics ?? {}),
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
    const passed =
      required.length > 0 &&
      required.every((name) => checks.some((c) => c.caseId === name && c.status === 'passed'))
    const text = [
      passed ? '验收项目已通过，请复核补丁。' : '验收项目未通过，请查看证据后返工。',
      ...checks.map(
        (c) =>
          (caseLabel[c.caseId] ?? projectCaseLabel(c.caseId)) +
          ' · ' +
          { passed: '通过', failed: '未通过', error: '环境异常' }[c.status] +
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
        text,
        ...checks.map((c) => c.caseId + ' ' + c.metricsJson),
        '变更文件',
        ...(JSON.parse(v.filesJson) as string[]),
      ].join('\n'),
      { flag: 'wx', mode: 0o600 },
    )
    const reportId = this.add(w, v.id, r.id, 'report', report)
    this.s.run('INSERT INTO reports (artifact_id,suite_id) VALUES (?,?)', reportId, suite.id)
    this.s.event(w, 'monitor.phase', '已生成验证报告并登记交付证据。', r.taskId, r.id)
    return { text, passed }
  }
  decision(w: string, id: string, body: z.infer<typeof feedback>) {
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
      const rev = s.revision(id, body.revisionId)
      const { suite, checks } = this.latest(t, rev.id)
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
      proof('patch', undefined, rev.patchRef)
      const report = s.need<{ artifactId: string }>(
        'SELECT artifact_id FROM reports WHERE suite_id=?',
        suite.id,
      )
      proof('report', undefined, report.artifactId)
      for (const name of required) {
        ensure(
          checks.some((c) => c.caseId === name && c.status === 'passed'),
          '尚未通过 ' + (caseLabel[name] ?? projectCaseLabel(name)),
        )
        if (/(^|\.)(desktop|mobile)$/.test(name)) proof('screenshot.' + name, suite.id)
      }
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
      accept ? '已验收，补丁可随时下载。' : '已退回修改，等待重新派单。',
      id,
    )
    return { id }
  }
}
