import { managedTasksSql } from './goal-budget.js'
import { Showcase } from './showcase.js'
import {
  roomSchema,
  defaultRoom,
  themedRoom,
  canArrange,
  type Room,
} from '../../../packages/shared/room.js'
import { profiles } from './staff.js'
import {
  primarySeats,
  deskRetentionMs,
  teamLimit,
  type TeamAssembly,
} from '../../../packages/shared/space.js'
import { dynamicSpace, projectSpace } from '../store/space.js'
import { directory, freshFile } from '../checkout/io.js'
import { basename, join, resolve, sep } from 'node:path'
import { realpathSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import {
  sampleTitle,
  sampleDetails,
  starterTeam,
  type Office,
  type ImportReview,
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
  Problem,
  ensure,
  uid,
  sha,
  activeSql,
  eventSql,
  type DbTask,
  type DbRevision,
} from '../store/index.js'
import { Memory } from './memory.js'
import { nativeProject, projectIdentity } from './project-import.js'
import { isStopped, requireRunning, requireSettledWorkspace } from './emergency.js'
import type { WorkspaceBackend, ImportSource } from '../workspace/backend.js'

export interface Grant {
  source?: ImportSource
  path: string
  write: boolean
}
type Selection = {
  mode: 'register' | 'prepare'
  expectedVersion: number
  write: boolean
  commandId: string
  rootId?: string
  review?: ImportReview & { confirmed: true }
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
  get busy() {
    return this.heldRoots.size > 0 || this.choosing
  }
  private readonly heldRoots = new Map<string, string>()
  readonly memory: Memory
  readonly showcase: Showcase
  constructor(
    readonly store: Store,
    readonly backend: WorkspaceBackend,
    readonly codex: boolean,
    readonly picker?: (write: boolean) => Promise<string | null>,
    readonly providers: ('codex' | 'claude' | 'gemini')[] = codex ? ['codex'] : [],
  ) {
    this.memory = new Memory(store)
    this.showcase = new Showcase(store)
  }
  async init(grants: Grant[]) {
    const s = this.store,
      samplePath = join(s.data, 'storefront')
    const native = !!this.backend.versions
    const registered = s.one<{ kind: string }>('SELECT kind FROM workspace_storage WHERE singleton=1')
    if (registered)
      ensure(
        registered.kind === this.backend.kind,
        '工作空间存储模式不匹配，请指定 --storage ' + registered.kind + ' 或选择新的数据目录。',
      )
    await this.backend.init(samplePath)
    if (!registered) s.run('INSERT INTO workspace_storage(singleton,kind) VALUES(1,?)', this.backend.kind)
    for (const [index, item] of [{ path: samplePath, write: true }, ...grants].entries()) {
      // A stopped office must still boot so the owner can reconcile it.
      // Ignore newly supplied roots until an explicitly authorized restart.
      if (
        index &&
        isStopped(s) &&
        !s.one('SELECT 1 FROM workspace_roots WHERE root_path=?', resolve(item.path))
      )
        continue
      const grant = await this.prepare(item, index === 0, () => requireRunning(s))
      if ('review' in grant) {
        console.warn('存在未登记的历史项目，请在本机选择原目录并核对后连接。')
        continue
      }
      this.granted.set(grant.id, grant)
      if (!index && !s.one('SELECT 1 FROM workspaces')) {
        s.transaction(() => {
          const w = this.create('松林商店', [grant.id])
          const emp = this.team(w.id)[0]
          this.newTask(w.id, { employeeId: emp.id, title: sampleTitle, details: sampleDetails })
        })
      }

      if (!s.readOnly) {
        const registered = s.one<Root>('SELECT * FROM workspace_roots WHERE id=?', grant.id)
        if (
          registered &&
          !isStopped(s) &&
          !s.one('SELECT 1 FROM detached_roots WHERE root_id=?', grant.id) &&
          registered.accessMode !== grant.accessMode &&
          !s.one('SELECT 1 FROM runs WHERE root_id=? AND status IN ' + activeSql, grant.id)
        ) {
          s.run('UPDATE workspace_roots SET access_mode=? WHERE id=?', grant.accessMode, grant.id)
        }
      }
    }
    if (native)
      for (const row of s.all<Root>('SELECT * FROM workspace_roots WHERE sample=0')) {
        if (
          row.rootPath === join(s.data, 'projects', row.id) &&
          this.granted.get(row.id) === undefined &&
          nativeProject(s, row.rootPath)?.identity === row.identity
        )
          this.granted.set(row.id, row)
      }
  }
  async newProject(w: string, b: { commandId: string; name: string; expectedVersion: number }) {
    const s = this.store
    const prior = s.replay<{ id: string }>(w, 'project.new', b)
    if (prior) return prior
    const generation = requireRunning(s)
    const guard = () => requireRunning(s, generation)
    ensure(this.backend.versions && !this.choosing, '请等待当前导入完成。')
    this.editable(w, b.expectedVersion)
    this.choosing = true
    try {
      const id = 'project_' + uid()
      const rootPath = join(s.data, 'projects', id)
      ensure((await directory(join(s.data, 'projects'))) === join(s.data, 'projects'), '项目目录不安全。')
      guard()
      ensure((await directory(rootPath)) === rootPath, '项目目录不安全。')
      guard()
      await freshFile(join(rootPath, 'README.md'), '# ' + b.name + '\n')
      guard()
      const identity = await this.backend.identify(rootPath, undefined, guard)
      const grant: Root = {
        id,
        rootPath,
        label: b.name,
        workspaceId: w,
        accessMode: 'write',
        identity,
        isPrimary: 0,
        sample: 0,
      }
      const result = s.command(w, 'project.new', b, () => {
        guard()
        this.editable(w, b.expectedVersion)
        this.attach(w, grant)
        this.rootChanged(w, '已创建项目 · ' + b.name)
        return { id }
      })
      this.granted.set(id, grant)
      return result.data
    } finally {
      this.choosing = false
    }
  }
  private async prepare(
    item: Grant,
    sample: boolean,
    guard: () => void,
    selection?: { w: string; input: Selection },
  ): Promise<Root | { review: ImportReview | null }> {
    const s = this.store
    const path = resolve(item.path)
    ensure(!lstatSync(path).isSymbolicLink(), '请指定原始项目目录。')
    const root = realpathSync(path)
    ensure(
      sample || (root !== sep && root !== realpathSync(homedir()) && !overlaps(root, s.data)),
      '请为项目选择独立的非主目录。',
    )
    const registered = s.one<Root>('SELECT * FROM workspace_roots WHERE root_path=?', root)
    if (selection) {
      const { input, w } = selection
      ensure(
        !input.rootId || (input.mode === 'register' && registered?.id === input.rootId),
        '选中的仓库和要重新连接的仓库不同。',
      )
      ensure(
        !registered || (input.mode === 'register' && registered.workspaceId === w && !registered.sample),
        '已登记的仓库请在所属办公室中重新连接。',
      )
      if (registered) this.idle(w, registered.id)
    }
    const others = [
      ...this.granted.values(),
      ...s.all<Root>('SELECT * FROM workspace_roots WHERE root_path!=?', root),
    ]
    for (const other of others) {
      if (selection && other.rootPath === root) continue
      ensure(!overlaps(other.rootPath, root), '禁止重复、嵌套或共享底层仓库的目录。')
    }
    const identity = await projectIdentity(
      s,
      this.backend,
      root,
      item,
      sample,
      registered?.identity,
      guard,
      selection,
    )
    if (typeof identity !== 'string') return identity
    ensure(sample || !this.backend.pathIdentity || !overlaps(identity, s.data), '项目元数据与工作室重叠。')
    ensure(!registered || registered.identity === identity, '登记的仓库身份已改变，请检查项目目录。')
    for (const other of others) {
      if (selection && other.rootPath === root && other.identity === identity) continue
      ensure(
        other.identity !== identity && !overlaps(other.rootPath, root),
        '禁止重复、嵌套或共享底层仓库的目录。',
      )
    }
    return {
      id: registered?.id ?? 'root_' + sha(identity).slice(0, 24),
      identity,
      label: sample ? '松林商品页' : basename(root),
      rootPath: root,
      accessMode: item.write ? 'write' : 'read',
      sample: Number(sample),
      isPrimary: 0,
      workspaceId: '',
    }
  }
  rootBusy(id: string) {
    return this.heldRoots.has(id)
  }
  assertFree(id: string) {
    ensure(!this.rootBusy(id), '此项目正在进行版本或预览操作，请完成后再试。')
  }
  private idle(w: string, id: string) {
    this.assertFree(id)
    ensure(
      !this.store.one(
        `SELECT 1 FROM runs r WHERE r.workspace_id=? AND (r.status IN ${activeSql} OR r.followup IS NOT NULL)
      AND (r.root_id=? OR r.read_root_id=? OR EXISTS (SELECT 1 FROM runs impl WHERE impl.task_id=r.task_id AND impl.root_id=?))`,
        w,
        id,
        id,
        id,
      ),
      '请等待相关运行及交接结束，先核对结果未知的任务。',
    )
  }
  // Recovery may observe internal version records after a grant is revoked.
  // Do not resolve the source directory or return any filesystem capability.
  recoveryRoot(w: string, id: string) {
    ensure(this.backend.versions, '当前存储不支持历史核对。')
    return this.store.need<Pick<Root, 'id' | 'identity' | 'sample'>>(
      `SELECT r.id,r.identity,r.sample FROM workspace_roots r JOIN version_projects p
       ON p.identity=r.identity AND p.origin=r.root_path WHERE r.workspace_id=? AND r.id=?`,
      w,
      id,
    )
  }
  async withRecovery<T>(w: string, id: string, op: () => Promise<T>) {
    this.recoveryRoot(w, id)
    this.idle(w, id)
    return this.hold(w, [id], op)
  }
  async withRoots<T>(w: string, ids: string[], op: () => Promise<T>) {
    this.editable(w)
    for (const id of ids) {
      this.root(w, id)
      this.idle(w, id)
    }
    return this.hold(w, ids, op)
  }
  private async hold<T>(w: string, ids: string[], op: () => Promise<T>) {
    for (const id of ids) this.heldRoots.set(id, w)
    try {
      return await op()
    } finally {
      for (const id of ids) this.heldRoots.delete(id)
    }
  }
  private choosing = false
  async pick(w: string, input: Selection) {
    const s = this.store
    const prior = s.replay<{ id: string }>(w, 'pick', input)
    if (prior) return prior
    const generation = requireRunning(s)
    const guard = () => requireRunning(s, generation)
    ensure(this.picker, '本机未启用系统文件夹选择器。')
    ensure(!this.choosing, '已有选择窗口，请先完成或取消。')
    const register = input.mode === 'register'
    if (input.rootId)
      ensure(
        register &&
          s.one(
            'SELECT 1 FROM workspace_roots WHERE workspace_id=? AND id=? AND sample=0',
            w,
            input.rootId,
          ),
        '请在所属办公室重新连接已登记的仓库。',
      )
    if (register) this.editable(w, input.expectedVersion)
    else s.office(w)
    this.choosing = true
    try {
      const path = await this.picker(input.write)
      if (!path) return { id: '' }
      const check = () => {
        guard()
        if (register) this.editable(w, input.expectedVersion)
      }
      check()
      const grant = await this.prepare({ path, write: input.write }, false, check, { w, input }).catch(
        (e) => {
          if (e instanceof Problem) throw e
          throw new Problem('请选择本地项目根目录，检查权限和项目大小。')
        },
      )
      if ('review' in grant) return { id: '', review: grant.review }
      const id = grant.id
      const result = s.command(w, 'pick', input, () => {
        guard()
        const existing = s.one<Root>('SELECT * FROM workspace_roots WHERE id=?', id)
        ensure(
          !existing || (register && existing.workspaceId === w),
          '已登记的仓库请在所属办公室中重新连接。',
        )
        if (register) {
          this.editable(w, input.expectedVersion)
          this.idle(w, id)
          if (existing) {
            ensure(!existing.sample, '内置样例无需重新选择。')
            s.run('UPDATE workspace_roots SET access_mode=? WHERE id=?', grant.accessMode, id)
            this.reactivate(w, id)
          } else this.attach(w, grant)
          this.rootChanged(w, '已连接 ' + grant.label + ' · ' + (input.write ? '允许修改副本' : '只读'))
        }
        return { id }
      })
      this.granted.set(id, grant)
      return result.data
    } finally {
      this.choosing = false
    }
  }
  grantWrite(
    w: string,
    b: { rootId: string; commandId: string; expectedVersion: number; confirmed: true },
  ) {
    const s = this.store
    const { data, replay } = s.command(w, 'project.write', b, () => {
      requireRunning(s)
      this.editable(w, b.expectedVersion)
      const root = this.root(w, b.rootId)
      ensure(
        b.confirmed &&
          this.managed(root) &&
          root.accessMode === 'read' &&
          lstatSync(root.rootPath).isDirectory(),
        '仅能为已连接的只读自建项目授权。',
      )
      ensure(
        this.granted.get(root.id)?.identity === root.identity &&
          nativeProject(s, root.rootPath)?.identity === root.identity,
        '自建项目身份不一致。',
      )
      this.idle(w, root.id)
      requireSettledWorkspace(s, root.id)
      s.run("UPDATE workspace_roots SET access_mode='write' WHERE id=?", root.id)
      this.rootChanged(w, '本机所有者已授权修改自建项目独立副本 · ' + root.label)
      return { id: root.id }
    })
    if (!replay) this.granted.get(data.id)!.accessMode = 'write'
    return data
  }
  private managed(root: Root) {
    return (
      !!this.backend.versions &&
      !root.sample &&
      root.id.startsWith('project_') &&
      root.rootPath === join(this.store.data, 'projects', root.id)
    )
  }
  private rootChanged(w: string, message: string) {
    this.store.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    this.store.event(w, 'root.updated', message)
  }
  private reactivate(w: string, id: string) {
    const s = this.store
    s.run('DELETE FROM detached_roots WHERE workspace_id=? AND root_id=?', w, id)
    if (!s.one('SELECT 1 FROM workspace_roots WHERE workspace_id=? AND is_primary=1', w)) {
      s.run('UPDATE workspace_roots SET is_primary=1 WHERE workspace_id=? AND id=?', w, id)
    }
  }
  changeRoot(
    w: string,
    input: { rootId: string; action: 'primary' | 'detach' | 'read' | 'restore'; expectedVersion: number },
  ) {
    const s = this.store,
      id = input.rootId
    this.editable(w, input.expectedVersion)
    const entry = s.need<Root>('SELECT * FROM workspace_roots WHERE workspace_id=? AND id=?', w, id)
    const removed = s.one('SELECT 1 FROM detached_roots WHERE workspace_id=? AND root_id=?', w, id)
    ensure(!!removed === (input.action === 'restore'), '仓库状态已改变。')
    this.assertFree(id)
    if (input.action === 'primary') {
      ensure(!entry.isPrimary, '已经是主仓库。')
      s.run('UPDATE workspace_roots SET is_primary=0 WHERE workspace_id=?', w)
      s.run('UPDATE workspace_roots SET is_primary=1 WHERE id=?', id)
      this.rootChanged(w, '已设为主仓库 · ' + entry.label)
    } else if (input.action === 'restore') {
      requireRunning(s)
      ensure(this.granted.has(id), '请先在本机重新授权。')
      this.reactivate(w, id)
      this.rootChanged(w, '已恢复连接 · ' + entry.label)
    } else {
      this.idle(w, id)
      ensure(!entry.sample, '请保留内置演练仓库。')
      if (input.action === 'read') {
        s.run("UPDATE workspace_roots SET access_mode='read' WHERE id=?", id)
        this.rootChanged(w, '已改为只读 · ' + entry.label)
      } else {
        s.run("UPDATE workspace_roots SET is_primary=0,access_mode='read' WHERE id=?", id)
        s.run('INSERT INTO detached_roots(workspace_id,root_id) VALUES(?,?)', w, id)
        if (entry.isPrimary)
          s.run(
            `UPDATE workspace_roots SET is_primary=1 WHERE id=(SELECT id FROM workspace_roots WHERE workspace_id=? AND id NOT IN(SELECT root_id FROM detached_roots) ORDER BY rowid LIMIT 1)`,
            w,
          )
        this.rootChanged(w, '已移除 ' + entry.label + '，保留历史记录。')
      }
    }
    return { id }
  }
  rename(w: string, name: string, version: number) {
    this.editable(w, version)
    const s = this.store
    ensure(!s.one('SELECT 1 FROM workspaces WHERE name=?', name), '该名称已使用。')
    s.run('UPDATE workspaces SET name=?,version=version+1 WHERE id=?', name, w)
    s.event(w, 'workspace.updated', '已更名为 ' + name)
    return { id: w }
  }
  team(w: string) {
    return this.store.all<Employee>(
      "SELECT id,name,role,seat_key FROM employees WHERE workspace_id=? AND seat_key NOT LIKE 'left-%' ORDER BY seat_key",
      w,
    )
  }
  private directory(r: Root): Directory {
    const grant = this.granted.get(r.id)
    return {
      id: r.id,
      name: r.label,
      ...(this.managed(r) ? { managed: true } : {}),
      available: !!grant,
      accessMode: grant?.accessMode === 'write' && r.accessMode === 'write' ? 'write' : 'read',
      sample: !!r.sample,
      isPrimary: !!r.isPrimary,
    }
  }
  root(w: string, id: string, write = false) {
    const root = this.store.need<Root>('SELECT * FROM workspace_roots WHERE workspace_id=? AND id=?', w, id)
    if (this.store.version >= 4)
      ensure(
        !this.store.one('SELECT 1 FROM detached_roots WHERE root_id=?', id),
        '仓库已移除，请重新连接。',
        403,
      )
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
    const info = await this.backend.inspect(root.rootPath)
    ensure(root.identity === info.identity, '仓库身份已更改。')
    return { root, info }
  }
  lobby(page?: { limit: number; offset: number }, workspaceId?: string): Lobby {
    const s = this.store
    const workspaces = s.all<Office & { open: number; pending: number }>(
      `SELECT w.*,
    ${!page && s.version >= 7 ? "coalesce((SELECT json_extract(room, '$.theme') FROM decor WHERE workspace_id=w.id),'lake') theme," : ''}
    (SELECT COUNT(*) FROM tasks WHERE workspace_id=w.id AND status NOT IN ('answered','accepted','cancelled')) open,
    (SELECT COUNT(*) FROM approvals a JOIN runs r ON r.id=a.run_id WHERE r.workspace_id=w.id AND a.status='pending') pending
    FROM workspaces w ${workspaceId ? 'WHERE w.id=?' : ''} ORDER BY ${page ? 'w.rowid' : 'w.created_at,w.rowid'} LIMIT ? OFFSET ?`,
      ...(workspaceId ? [workspaceId] : []),
      page?.limit ?? -1,
      page?.offset ?? 0,
    )
    return {
      storage: this.backend.kind,
      ...(s.version >= 18 && !s.readOnly ? { dynamicEnabled: true } : {}),
      readOnly: this.store.readOnly,
      picker: !!this.picker,
      workspaces: page ? workspaces : this.showcase.lobby(workspaces),
      available: workspaceId
        ? []
        : [...this.granted.values()]
            .filter((r) => !s.one('SELECT 1 FROM workspace_roots WHERE id=?', r.id))
            .map((r) => this.directory(r)),
      providers: this.providers,
      codex: this.codex,
    }
  }
  create(name: string, roots: string[], theme?: Room['theme'], dynamic = false) {
    const s = this.store,
      id = uid()
    ensure(!s.one('SELECT 1 FROM workspaces WHERE name=?', name), '这个办公室名称已存在。')
    s.run('INSERT INTO workspaces (id,name) VALUES (?,?)', id, name)
    if (dynamic) {
      ensure(s.version >= 18, '请先完成数据库升级。', 503)
      s.run('INSERT INTO project_spaces(workspace_id) VALUES (?)', id)
    } else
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
    if (theme && theme !== 'lake')
      s.run('INSERT INTO decor VALUES (?,?)', id, JSON.stringify(themedRoom(theme)))
    for (const root of roots) this.mount(id, root)
    s.event(id, 'workspace.created', dynamic ? '已创建办公室，等待第一项需求。' : '已创建办公室并组建团队')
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
    if (status === 'archived') {
      ensure(![...this.heldRoots.values()].includes(w), '请等待仓库操作完成。')
      ensure(
        !s.one(
          'SELECT 1 FROM runs WHERE workspace_id=? AND (followup IS NOT NULL OR status IN ' +
            activeSql +
            ')',
          w,
        ),
        '请恢复并处理待交接步骤，停止队列并核对全部未结束的运行。',
      )
    }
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
    requireRunning(s)
    this.editable(w, version)
    const grant = this.granted.get(id)
    ensure(
      grant && !s.one('SELECT 1 FROM workspace_roots WHERE id=?', id),
      '目录未授权或已经归属其他办公室。',
    )
    this.attach(w, grant)
    this.rootChanged(w, '已登记 ' + grant.label)
    return { id }
  }
  private attach(w: string, grant: Root) {
    const s = this.store,
      id = grant.id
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
  }
  hire(w: string, name: string, role: string, version: number) {
    this.editable(w, version)
    const s = this.store,
      id = uid(),
      team = this.team(w)
    const limit = s.version >= 18 ? teamLimit : 6
    ensure(team.length < limit, '项目在职成员已达到 ' + limit + ' 人上限。')
    ensure(!team.some((p) => p.name === name), '办公室已有同名员工。')
    s.run(
      'INSERT INTO employees VALUES (?,?,?,?,?)',
      id,
      w,
      Array.from({ length: limit }, (_, i) => String(i + 1).padStart(2, '0')).find(
        (key) => !team.some((p) => p.seatKey === key),
      )!,
      name,
      role,
    )
    s.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    s.event(w, 'employee.created', name + ' 加入了办公室')
    return { id }
  }
  private editableSpace(w: string, version: number) {
    this.editable(w, version)
    ensure(dynamicSpace(this.store, w), '仅按需组队项目支持这项操作。')
  }
  private spaceChanged(w: string, type: string, message: string) {
    this.store.run('UPDATE workspaces SET version=version+1 WHERE id=?', w)
    this.store.event(w, type, message)
    return { id: w }
  }
  saveRequest(w: string, expectedVersion: number, request: string) {
    this.editableSpace(w, expectedVersion)
    this.store.run(
      'UPDATE project_spaces SET initial_request=?,planning_owner=NULL WHERE workspace_id=?',
      request,
      w,
    )
    return this.spaceChanged(w, 'space.request', '已保存未派发需求。')
  }
  clearDesks(w: string, expectedVersion: number) {
    this.editableSpace(w, expectedVersion)
    return this.spaceChanged(w, 'space.cleared', '已收起暂留的空桌。')
  }
  assemble(w: string, body: TeamAssembly) {
    const s = this.store
    this.editableSpace(w, body.expectedVersion)
    ensure(
      s.one('SELECT 1 FROM project_spaces WHERE workspace_id=? AND initial_request=?', w, body.request),
      '需求已更改，请先保存并重新预览。',
    )
    let owner = body.employeeId
    if (owner)
      ensure(
        this.team(w).some((p) => p.id === owner),
        '请选择本办公室的在职成员。',
      )
    for (const [i, member] of body.members.entries()) {
      const { id } = this.hire(w, member.name, member.role, body.expectedVersion + i)
      owner ??= id
    }
    ensure(owner, '请指定需求负责人。')
    const draft = body.planning
      ? undefined
      : this.newTask(w, {
          employeeId: owner,
          title: body.request.replace(/\s+/g, ' ').slice(0, 140),
          details: body.request,
        })
    s.run(
      'UPDATE project_spaces SET initial_request=?,planning_owner=?,welcome_until=?,draft_id=? WHERE workspace_id=?',
      body.planning ? body.request : null,
      body.planning ? owner : null,
      Date.now() + deskRetentionMs,
      draft?.id ?? null,
      w,
    )
    this.spaceChanged(
      w,
      'space.assembled',
      body.planning ? '已确认成员，等待规划。' : '已确认成员并建立草稿，等待派发。',
    )
    return draft ?? { id: w }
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
  room(w: string) {
    const row =
      this.store.version >= 7 &&
      this.store.one<{ room: string }>('SELECT room FROM decor WHERE workspace_id=?', w)
    return row ? roomSchema.parse(JSON.parse(row.room)) : defaultRoom()
  }
  decorate(w: string, room: Room) {
    this.editable(w)
    ensure(this.room(w).version === room.version, '办公室布置已变更，请刷新后重试。')
    const team = this.team(w)
    const seats = primarySeats(projectSpace(this.store, w, team), team.length)
    ensure(canArrange(room, seats), '家具位置冲突或挡住通道，请调整后重试。')
    this.store.run(
      'INSERT INTO decor VALUES (?,?) ON CONFLICT(workspace_id) DO UPDATE SET room=excluded.room',
      w,
      JSON.stringify({ ...room, version: room.version + 1 }),
    )
    this.store.event(w, 'room.updated', '办公室布置已更新。')
    return { id: w }
  }
  readonly generation = uid()
  snapshot(
    w: string,
    page?: { ids: string; detail?: string; events: OfficeEvent[]; cursor: number },
  ): Snapshot {
    const s = this.store,
      workspace = s.office(w)
    const events =
      page?.events ?? s.all<OfficeEvent>(eventSql + ' WHERE workspace_id=? ORDER BY seq DESC LIMIT 120', w)
    const scope = (column: string) =>
      page ? ' AND ' + column + ' IN (SELECT value FROM json_each(?))' : ''
    const tasks = s
      .all<DbTask & { generalSummary?: string }>(
        (s.version >= 13
          ? `SELECT tasks.*,
          ${s.version >= 15 ? `(SELECT json_patch(json_object('round',round,'size',json_extract(plan_json,'$.input.size'),'format',json_extract(plan_json,'$.input.format')),json_object('planning',json_extract(plan_json,'$.planning.kind'))) FROM general_rounds g WHERE g.task_id=tasks.id ORDER BY round DESC LIMIT 1) general_summary,` : ''}
          (SELECT goal_id FROM goal_nodes n WHERE n.task_id=tasks.id) goal_id,
          tasks.id IN (SELECT id FROM (${managedTasksSql})) goal_managed
          FROM tasks WHERE workspace_id=?`
          : 'SELECT * FROM tasks WHERE workspace_id=?') +
          s.visibleTasks +
          scope('tasks.id') +
          ' ORDER BY updated_at DESC,rowid DESC',
        w,
        ...(page ? [page.ids] : []),
      )
      .map(({ acceptanceJson, workspaceId, goalId, goalManaged, generalSummary, ...task }): Task => ({
        ...task,
        ...(generalSummary ? { general: JSON.parse(generalSummary) } : {}),
        ...(goalId ? { goalId, goalManaged: !!goalManaged } : {}),
        requirements: JSON.parse(acceptanceJson),
      }))
    const ids = new Set(tasks.map((t) => t.id))
    if (!page) for (const item of events) if (item.taskId && !ids.has(item.taskId)) item.taskId = null
    // Scope all children to visible tasks, never directly to a caller's IDs.
    const subset = page ? [JSON.stringify([...ids])] : []
    const details = page ? [page.detail ?? '', page.detail ?? ''] : []
    const approvals = s.all<Approval>(
      `SELECT a.id,a.run_id,a.expires_at,json_extract(a.scope_json,'$.kind') kind,json_extract(a.scope_json,'$.summary') summary
    FROM approvals a JOIN runs r ON a.run_id=r.id WHERE r.workspace_id=? AND a.status='pending'`,
      w,
    )
    const roots = s.all<Root>(
      'SELECT * FROM workspace_roots WHERE workspace_id=? ORDER BY is_primary DESC,rowid',
      w,
    )
    const staff = profiles(this, w)
    const detached = new Set(
      s.version >= 4
        ? s
            .all<{ rootId: string }>('SELECT root_id FROM detached_roots WHERE workspace_id=?', w)
            .map((row) => row.rootId)
        : [],
    )
    const employees = this.team(w)
    const space = projectSpace(s, w, employees)
    const initialRequest = space?.dynamic
      ? s.need<{ initialRequest: string | null }>(
          'SELECT initial_request FROM project_spaces WHERE workspace_id=?',
          w,
        ).initialRequest
      : null
    return {
      workspace,
      ...(space ? { space } : {}),
      ...(initialRequest ? { initialRequest } : {}),
      meeting:
        s.version >= 7
          ? JSON.parse(
              s.one<{ members: string }>(
                'SELECT members FROM meetings WHERE workspace_id=? AND ended_at IS NULL',
                w,
              )?.members ?? '[]',
            )
          : [],
      room: this.room(w),
      notes: this.memory.list(w),
      employees,
      staff: staff.filter((p) => p.retiredAt === null),
      alumni: staff
        .filter((p) => p.retiredAt !== null)
        .map(({ id, name, role, seatKey }) => ({ id, name, role, seatKey })),
      cursor: page?.cursor ?? events[0]?.seq ?? 0,
      events,
      approvals,
      tasks,
      roots: roots.filter((r) => !detached.has(r.id)).map((r) => this.directory(r)),
      detached: roots.filter((r) => detached.has(r.id)).map((r) => this.directory(r)),
      runs: s
        .all<Run & { inputs?: string }>(
          `SELECT ${s.version >= 15 ? '(SELECT role FROM general_steps g WHERE g.run_id=runs.id) role,' : ''}${s.version >= 11 && this.backend.versions ? '(SELECT json_group_array(revision_id) FROM run_inputs WHERE run_id=runs.id) inputs,' : ''}${s.version >= 5 ? '(SELECT provider FROM model_runs m WHERE m.run_id=runs.id) provider,' : ''}id,task_id,employee_id,coalesce(root_id,read_root_id) root_id,kind,attempt,status,mode,revision_id,created_at,ended_at,
          ${page ? "CASE WHEN task_id=? THEN result ELSE '' END result,CASE WHEN task_id=? THEN instruction ELSE '' END instruction" : 'result,instruction'}
          FROM runs WHERE workspace_id=?${scope('task_id')} ORDER BY rowid DESC`,
          ...details,
          w,
          ...subset,
        )
        .map(({ inputs, role, ...r }) => ({
          ...r,
          ...(role ? { role } : {}),
          ...(inputs ? { inputRevisionIds: JSON.parse(inputs) } : {}),
        })),
      revisions: s
        .all<DbRevision>(
          `SELECT v.id,v.task_id,v.source_run_id,v.base_commit,v.tree_hash,${page ? "CASE WHEN v.task_id=? THEN v.files_json ELSE '[]' END files_json,json_array_length(v.files_json) file_count" : 'v.files_json'},v.created_at${s.version >= 11 ? ',(SELECT commit_id FROM revision_checkpoints WHERE revision_id=v.id) AS checkpoint_id' : ''} FROM revisions v JOIN tasks t ON v.task_id=t.id WHERE t.workspace_id=?${scope('v.task_id')} ORDER BY v.rowid DESC`,
          ...(page ? [page.detail ?? ''] : []),
          w,
          ...subset,
        )
        .map(({ filesJson, ...r }) => ({ ...r, files: JSON.parse(filesJson) })),
      checks: s.all<Check>(
        'SELECT c.run_id,c.revision_id,c.case_id,c.status,c.summary FROM checks c JOIN revisions v ON c.revision_id=v.id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=?' +
          scope('v.task_id') +
          ' ORDER BY c.rowid DESC',
        w,
        ...subset,
      ),
      artifacts: s.all<Evidence>(
        'SELECT a.id,a.run_id,a.revision_id,a.kind FROM artifacts a JOIN revisions v ON v.id=a.revision_id JOIN tasks t ON t.id=v.task_id WHERE t.workspace_id=?' +
          scope('v.task_id'),
        w,
        ...subset,
      ),
    }
  }
}
