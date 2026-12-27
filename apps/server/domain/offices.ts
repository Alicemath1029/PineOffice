import { basename, join, resolve, sep } from 'node:path'
import { realpathSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  sampleTitle,
  sampleDetails,
  starterTeam,
  type Office,
  type Directory,
  type Lobby,
  type Snapshot,
  type Employee,
  type Task,
  type Run,
  type Evidence,
  type Check,
  type Approval,
  type OfficeEvent,
} from '../../../packages/shared/index.js'
import {
  Store,
  ensure,
  uid,
  sha,
  activeSql,
  eventSql,
  type DbTask,
  type DbRevision,
} from '../store/index.js'
import { Memory } from './memory.js'
import { createSample, inspectRepo } from '../checkout/index.js'

export interface Grant {
  path: string
  write: boolean
}
interface Root {
  id: string
  label: string
  rootPath: string
  identity: string
  sample: number
  accessMode: 'read' | 'write'
  isPrimary: number
  workspaceId: string
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)
export class Offices {
  private granted = new Map<string, Root>()
  readonly memory: Memory
  constructor(
    readonly store: Store,
    readonly codex: boolean,
  ) {
    this.memory = new Memory(store)
  }
  async init(grants: Grant[]) {
    const s = this.store,
      samplePath = join(s.data, 'storefront')
    await createSample(samplePath)
    for (const item of [{ path: samplePath, write: true }, ...grants]) {
      const path = resolve(item.path)
      ensure(!lstatSync(path).isSymbolicLink(), '请指定原始 Git 目录。')
      const root = realpathSync(path),
        sample = item.path === samplePath && this.granted.size === 0
      ensure(
        sample || (root !== '/' && root !== homedir() && !overlaps(root, s.data)),
        '请为项目选择独立的非主目录 Git 仓库。',
      )
      const { identity } = await inspectRepo(root)
      const registered = s.one<Root>('SELECT * FROM workspace_roots WHERE root_path=?', root)
      ensure(!registered || registered.identity === identity, '登记的仓库身份已改变，请检查项目目录。')
      for (const other of [
        ...this.granted.values(),
        ...s.all<Root>('SELECT * FROM workspace_roots WHERE root_path!=?', root),
      ]) {
        ensure(
          other.identity !== identity && !overlaps(other.rootPath, root),
          '禁止重复、嵌套或共享底层仓库的目录。',
        )
      }
      const id = registered?.id ?? 'root_' + sha(identity).slice(0, 24)
      this.granted.set(id, {
        id,
        identity,
        label: sample ? '松林商品页' : basename(root),
        rootPath: root,
        accessMode: item.write ? 'write' : 'read',
        sample: Number(sample),
        isPrimary: 0,
        workspaceId: '',
      })
      if (
        registered &&
        registered.accessMode !== (item.write ? 'write' : 'read') &&
        !s.one('SELECT 1 FROM runs WHERE root_id=? AND status IN ' + activeSql, id)
      ) {
        s.run('UPDATE workspace_roots SET access_mode=? WHERE id=?', item.write ? 'write' : 'read', id)
      }
    }
    if (!s.one('SELECT 1 FROM workspaces')) {
      s.transaction(() => {
        const w = this.create('松林商店', [[...this.granted.keys()][0]])
        const emp = this.team(w.id)[0]
        this.newTask(w.id, { employeeId: emp.id, title: sampleTitle, details: sampleDetails })
      })
    }
  }
  team(w: string) {
    return this.store.all<Employee>(
      'SELECT id,name,role,seat_key FROM employees WHERE workspace_id=? ORDER BY seat_key',
      w,
    )
  }
  private directory(r: Root): Directory {
    const grant = this.granted.get(r.id)
    return {
      id: r.id,
      name: r.label,
      available: !!grant,
      accessMode: grant?.accessMode === 'write' && r.accessMode === 'write' ? 'write' : 'read',
      sample: !!r.sample,
      isPrimary: !!r.isPrimary,
    }
  }
  root(w: string, id: string, write = false) {
    const root = this.store.need<Root>('SELECT * FROM workspace_roots WHERE workspace_id=? AND id=?', w, id)
    const item = this.directory(root)
    ensure(
      item.available && (!write || item.accessMode === 'write'),
      '这个仓库未获得本次启动所需的本地授权。',
      403,
    )
    ensure(realpathSync(root.rootPath) === root.rootPath, '仓库路径已改变。')
    return root
  }
  async inspect(w: string, id: string, write: boolean) {
    const root = this.root(w, id, write)
    const info = await inspectRepo(root.rootPath)
    ensure(root.identity === info.identity, '仓库身份已更改。')
    return { root, info }
  }
  lobby(): Lobby {
    const s = this.store
    const workspaces = s.all<Office & { open: number; pending: number }>(`SELECT w.*,
    (SELECT COUNT(*) FROM tasks WHERE workspace_id=w.id AND status NOT IN ('answered','accepted','cancelled')) open,
    (SELECT COUNT(*) FROM approvals a JOIN runs r ON r.id=a.run_id WHERE r.workspace_id=w.id AND a.status='pending') pending
    FROM workspaces w ORDER BY w.created_at,w.rowid`)
    return {
      readOnly: this.store.readOnly,
      workspaces,
      available: [...this.granted.values()]
        .filter((r) => !s.one('SELECT 1 FROM workspace_roots WHERE id=?', r.id))
        .map((r) => this.directory(r)),
      codex: this.codex,
    }
  }
  create(name: string, roots: string[]) {
    const s = this.store,
      id = uid()
    ensure(!s.one('SELECT 1 FROM workspaces WHERE name=?', name), '这个办公室名称已存在。')
    s.run('INSERT INTO workspaces (id,name) VALUES (?,?)', id, name)
    starterTeam.forEach(({ name, role }, index) =>
      s.run(
        'INSERT INTO employees VALUES (?,?,?,?,?)',
        uid(),
        id,
        String(index + 1).padStart(2, '0'),
        name,
        role,
      ),
    )
    for (const root of roots) this.mount(id, root)
    s.event(id, 'workspace.created', '已创建办公室并组建团队')
    return { id }
  }
  manage(w: string, version: number, status: Office['status']) {
    const s = this.store,
      office = s.office(w)
    ensure(office.version === version, '办公室已更新，请刷新后重试。')
    ensure(
      office.status !== status && !(office.status === 'archived' && status !== 'paused'),
      '归档后须先恢复到暂停状态。',
    )
    if (status === 'archived')
      ensure(
        !s.one(
          'SELECT 1 FROM runs WHERE workspace_id=? AND (followup IS NOT NULL OR status IN ' +
            activeSql +
            ')',
          w,
        ),
        '请恢复并处理待交接步骤，停止队列并核对全部未结束的运行。',
      )
    s.run('UPDATE workspaces SET status=?,version=version+1 WHERE id=?', status, w)
    s.event(
      w,
      'workspace.updated',
      status === 'active' ? '已恢复派单' : status === 'paused' ? '已暂停派单' : '已归档，历史记录已保留',
    )
    return { id: w }
  }
  private editable(w: string, v?: number) {
    const space = this.store.office(w)
    ensure(space.status !== 'archived', '请先恢复办公室。')
    if (v !== undefined) ensure(space.version === v, '办公室已更新，请重新操作。')
  }
  mount(w: string, id: string, version?: number) {
    const s = this.store
    this.editable(w, version)
    const grant = this.granted.get(id)
    ensure(
      grant && !s.one('SELECT 1 FROM workspace_roots WHERE id=?', id),
      '目录未授权或已经归属其他办公室。',
    )
    s.run(
      `INSERT INTO workspace_roots (id,label,workspace_id,identity,sample,root_path,is_primary,access_mode)
   VALUES (?,?,?,?,?,?,NOT EXISTS(SELECT 1 FROM workspace_roots WHERE workspace_id=?),?)`,
      id,
      grant.label,
      w,
      grant.identity,
      grant.sample,
      grant.rootPath,
      w,
      grant.accessMode,
    )
    s.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    s.event(w, 'root.attached', '已登记 ' + grant.label)
    return { id }
  }
  hire(w: string, name: string, role: string, version: number) {
    this.editable(w, version)
    const s = this.store,
      id = uid(),
      team = this.team(w)
    ensure(team.length < 6, '这间办公室已坐满 6 人。')
    ensure(!team.some((p) => p.name === name), '办公室已有同名员工。')
    s.run(
      'INSERT INTO employees VALUES (?,?,?,?,?)',
      id,
      w,
      String(team.length + 1).padStart(2, '0'),
      name,
      role,
    )
    s.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    s.event(w, 'employee.created', name + ' 加入了办公室')
    return { id }
  }
  newTask(w: string, body: { title: string; details?: string; employeeId: string }) {
    const s = this.store,
      id = uid()
    this.editable(w)
    ensure(
      this.team(w).some((p) => p.id === body.employeeId),
      '请选择当前办公室的员工。',
    )
    s.run(
      'INSERT INTO tasks(id,workspace_id,title,employee_id,details) VALUES (?,?,?,?,?)',
      id,
      w,
      body.title,
      body.employeeId,
      body.details ?? '',
    )
    s.event(w, 'task.created', '创建了工单「' + body.title + '」', id)
    return { id }
  }
  snapshot(w: string): Snapshot {
    const s = this.store,
      workspace = s.office(w)
    const events = s.all<OfficeEvent>(eventSql + ' WHERE workspace_id=? ORDER BY seq DESC LIMIT 120', w)
    const tasks = s
      .all<DbTask>('SELECT * FROM tasks WHERE workspace_id=? ORDER BY updated_at DESC,rowid DESC', w)
      .map(({ acceptanceJson, workspaceId, ...task }): Task => ({
        ...task,
        requirements: JSON.parse(acceptanceJson),
      }))
    const approvals = s.all<Approval>(
      `SELECT a.id,a.run_id,a.expires_at,json_extract(a.scope_json,'$.kind') kind,json_extract(a.scope_json,'$.summary') summary
    FROM approvals a JOIN runs r ON a.run_id=r.id WHERE r.workspace_id=? AND a.status='pending'`,
      w,
    )
    return {
      workspace,
      notes: this.memory.list(w),
      employees: this.team(w),
      cursor: events[0]?.seq ?? 0,
      events,
      approvals,
      tasks,
      roots: s
        .all<Root>('SELECT * FROM workspace_roots WHERE workspace_id=? ORDER BY is_primary DESC,rowid', w)
        .map((r) => this.directory(r)),
      runs: s.all<Run>(
        `SELECT id,task_id,employee_id,coalesce(root_id,read_root_id) root_id,kind,attempt,status,mode,revision_id,created_at,ended_at,result,instruction FROM runs WHERE workspace_id=? ORDER BY rowid DESC`,
        w,
      ),
      revisions: s
        .all<DbRevision>(
          `SELECT v.id,v.task_id,v.source_run_id,v.base_commit,v.tree_hash,v.files_json,v.created_at FROM revisions v JOIN tasks t ON v.task_id=t.id WHERE t.workspace_id=? ORDER BY v.rowid DESC`,
          w,
        )
        .map(({ filesJson, ...r }) => ({ ...r, files: JSON.parse(filesJson) })),
      checks: s.all<Check>(
        'SELECT c.run_id,c.revision_id,c.case_id,c.status,c.summary FROM checks c JOIN revisions v ON c.revision_id=v.id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=? ORDER BY c.rowid DESC',
        w,
      ),
      artifacts: s.all<Evidence>(
        'SELECT a.id,a.run_id,a.revision_id,a.kind FROM artifacts a JOIN revisions v ON v.id=a.revision_id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=?',
        w,
      ),
    }
  }
}
