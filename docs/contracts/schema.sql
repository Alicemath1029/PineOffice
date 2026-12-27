-- Pine Office / SQLite 参考草案，仅用于新建空库。应用尚未采用此结构。
-- 所有连接都要打开外键。时间用 UTC Unix 毫秒，ID 由服务端生成。
-- 带外副作用（启动进程、发审批回复等）由服务层完成，不能靠数据库回滚。
PRAGMA foreign_keys = ON;
BEGIN;

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;

-- 一个工作空间就是一间项目办公室。可先建空办公室，后登记仓库和资料目录。
-- 注册前由服务端解析真实绝对路径，检查大小写、符号链接及父子目录重叠。
CREATE TABLE workspace_roots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  root_path TEXT NOT NULL UNIQUE CHECK (length(trim(root_path)) > 0),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  access_mode TEXT NOT NULL DEFAULT 'read' CHECK (access_mode IN ('read','write')),
  UNIQUE(workspace_id, id)
) STRICT;
CREATE UNIQUE INDEX one_primary_root ON workspace_roots(workspace_id) WHERE is_primary=1;

CREATE TABLE employees (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  seat_key TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  UNIQUE(workspace_id, id),
  UNIQUE(workspace_id, seat_key)
) STRICT;
CREATE TRIGGER employee_stays BEFORE UPDATE OF workspace_id ON employees
WHEN NEW.workspace_id <> OLD.workspace_id
BEGIN SELECT RAISE(ABORT, 'employee cannot change workspace'); END;

-- 草稿不指定版本。服务层在一个事务内切换候选版本、递增 version、写事件。
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  title TEXT NOT NULL,
  acceptance_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(acceptance_json)),
  accepted_by TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','active','changes_requested','in_review','accepted','cancelled')),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  current_revision_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  UNIQUE(workspace_id, id),
  CHECK (status <> 'accepted' OR (current_revision_id IS NOT NULL AND accepted_by IS NOT NULL)),
  FOREIGN KEY(id, current_revision_id) REFERENCES revisions(task_id, id)
) STRICT;
CREATE TRIGGER task_stays BEFORE UPDATE OF workspace_id ON tasks
WHEN NEW.workspace_id <> OLD.workspace_id
BEGIN SELECT RAISE(ABORT, 'task cannot change workspace'); END;

-- 一次运行对应一轮模型执行或一次受控验证。重试创建新运行，不抹掉旧证据。
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  root_id TEXT, -- 仅表示授权写入的单个根。评审与验证没有写根。
  kind TEXT NOT NULL CHECK (kind IN ('implementation','verification','review')),
  attempt INTEGER NOT NULL CHECK (attempt >= 1),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN
    ('queued','starting','running','waiting_approval','cancelling','completed',
     'failed','interrupted','unknown')),
  revision_id TEXT,
  provider_thread_id TEXT,
  provider_turn_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  FOREIGN KEY(workspace_id, task_id) REFERENCES tasks(workspace_id, id),
  FOREIGN KEY(workspace_id, employee_id) REFERENCES employees(workspace_id, id),
  FOREIGN KEY(workspace_id, root_id) REFERENCES workspace_roots(workspace_id, id),
  FOREIGN KEY(task_id, revision_id) REFERENCES revisions(task_id, id),
  CHECK ((kind = 'implementation') = (root_id IS NOT NULL)),
  CHECK (kind <> 'verification' OR revision_id IS NOT NULL),
  CHECK (provider_turn_id IS NULL OR provider_thread_id IS NOT NULL),
  UNIQUE(task_id, employee_id, attempt),
  UNIQUE(provider_thread_id, provider_turn_id),
  UNIQUE(task_id, id),
  UNIQUE(revision_id, id)
) STRICT;

CREATE TRIGGER run_dispatch BEFORE INSERT ON runs
BEGIN
  SELECT RAISE(ABORT, 'workspace inactive') WHERE
    (SELECT status FROM workspaces WHERE id=NEW.workspace_id) <> 'active';
  SELECT RAISE(ABORT, 'root is read only') WHERE
    (SELECT access_mode FROM workspace_roots WHERE id=NEW.root_id) = 'read';
END;
CREATE TRIGGER run_binding BEFORE UPDATE OF workspace_id, task_id, employee_id, kind, root_id ON runs
WHEN (OLD.workspace_id,OLD.task_id,OLD.employee_id,OLD.kind,OLD.root_id) IS NOT
     (NEW.workspace_id,NEW.task_id,NEW.employee_id,NEW.kind,NEW.root_id)
BEGIN SELECT RAISE(ABORT, 'run binding is immutable'); END;

-- 暂停不打断已启动的运行。排队中的运行仍可取消，恢复后才可启动。
CREATE TRIGGER run_dispatch_state BEFORE UPDATE OF status ON runs
WHEN NEW.status <> OLD.status
BEGIN
  SELECT RAISE(ABORT, 'retry needs a new run') WHERE OLD.status IN ('completed','failed','interrupted');
  SELECT RAISE(ABORT, 'workspace inactive') WHERE OLD.status='queued' AND NEW.status <> 'interrupted'
    AND (SELECT status FROM workspaces WHERE id=NEW.workspace_id) <> 'active';
END;
CREATE TRIGGER archive_when_idle BEFORE UPDATE OF status ON workspaces
WHEN NEW.status='archived' AND EXISTS (SELECT 1 FROM runs WHERE workspace_id=OLD.id
  AND status NOT IN ('completed','failed','interrupted'))
BEGIN SELECT RAISE(ABORT, 'workspace has unfinished runs'); END;
-- 恢复档案和重新派单分两步进行。
CREATE TRIGGER restore_to_paused BEFORE UPDATE OF status ON workspaces
WHEN OLD.status='archived' AND NEW.status='active'
BEGIN SELECT RAISE(ABORT, 'restore workspace to paused first'); END;

-- 保留历史根的身份。降权前先停止相关运行，并由进程层撤销实际权限。
CREATE TRIGGER protect_run_root BEFORE UPDATE ON workspace_roots
WHEN EXISTS (SELECT 1 FROM runs WHERE root_id=OLD.id AND
  (NEW.root_path <> OLD.root_path OR (NEW.access_mode='read' AND status NOT IN ('completed','failed','interrupted'))))
BEGIN SELECT RAISE(ABORT, 'root in use'); END;

-- 队列可以有多条。连接中断且结果不明时保留工位，先核对再释放。
CREATE UNIQUE INDEX one_active_run_per_employee ON runs(employee_id)
  WHERE status IN ('starting','running','waiting_approval','cancelling','unknown');

-- 每一轮全套验证有独立序号，服务端分配的 attempt 必须递增，换人也沿用。
CREATE UNIQUE INDEX one_suite_per_revision_attempt ON runs(revision_id, attempt)
  WHERE kind = 'verification';

-- 首次复现时基线没有来源运行与补丁。后续候选版必须同时有两者。
CREATE TABLE revisions (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  source_run_id TEXT UNIQUE,
  base_commit TEXT NOT NULL,
  tree_hash TEXT NOT NULL,
  patch_ref TEXT,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  FOREIGN KEY(task_id, source_run_id) REFERENCES runs(task_id, id),
  CHECK ((source_run_id IS NULL) = (patch_ref IS NULL)),
  UNIQUE(task_id, id)
) STRICT;
CREATE TRIGGER immutable_revision BEFORE UPDATE ON revisions
BEGIN
  SELECT RAISE(ABORT, 'revision is immutable');
END;

CREATE TABLE checks (
  revision_id TEXT NOT NULL REFERENCES revisions(id),
  run_id TEXT NOT NULL,
  case_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed','failed','error')),
  summary TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(run_id, case_id),
  FOREIGN KEY(revision_id, run_id) REFERENCES runs(revision_id, id)
) STRICT;

-- 文件放在专用目录。向浏览器仅暴露 ID。读取前仍须核对真实路径与工作空间归属。
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY,
  revision_id TEXT NOT NULL REFERENCES revisions(id),
  run_id TEXT,
  kind TEXT NOT NULL,
  relative_path TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  FOREIGN KEY(revision_id, run_id) REFERENCES runs(revision_id, id),
  CHECK (relative_path <> '' AND relative_path NOT LIKE '/%'
         AND '/' || relative_path || '/' NOT LIKE '%/../%'
         AND instr(relative_path, char(92)) = 0)
) STRICT;

-- 用 run_id 和原请求号配对。服务层也须核对进程会话、有效时间与运行状态。
CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  connection_epoch TEXT NOT NULL,
  request_id TEXT NOT NULL,
  scope_json TEXT NOT NULL CHECK (json_valid(scope_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN
    ('pending','approved','declined','expired')),
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER,
  UNIQUE(connection_epoch, request_id),
  CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CHECK (status NOT IN ('approved','declined') OR resolved_at < expires_at)
) STRICT;
CREATE TRIGGER resolve_once BEFORE UPDATE ON approvals WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'approval already resolved');
END;

-- command_id 重放时同时比对工作空间、命令名和请求摘要。仅保存脱敏结果。
CREATE TABLE commands (
  command_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK (json_valid(result_json)),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;

-- seq 是全局游标，按工作空间筛选后可以跳号。version 是业务任务本身的版本。
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  task_id TEXT,
  run_id TEXT,
  version INTEGER,
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  FOREIGN KEY(workspace_id, task_id) REFERENCES tasks(workspace_id, id),
  FOREIGN KEY(task_id, run_id) REFERENCES runs(task_id, id),
  CHECK (run_id IS NULL OR task_id IS NOT NULL),
  CHECK (task_id IS NULL OR version IS NOT NULL)
) STRICT;
CREATE INDEX events_by_workspace ON events(workspace_id, seq);
COMMIT;
