import { spaceSql } from './space-schema.js'
import { generalSql } from './general-schema.js'
import { generalAcceptanceSql, generalUpgradeSql } from './general-upgrade.js'
import { learningSql } from './learning-schema.js'
import { goalSql } from './goal-schema.js'
import { emergencySql } from './emergency-schema.js'
import { qualitySql } from './quality-schema.js'
import { lifecycleSql } from './lifecycle-schema.js'
import { timeSql } from './time-schema.js'
import { executionSql } from './execution-schema.js'
import { isolationSql } from './isolation-schema.js'
import { collabSql } from './collab-schema.js'
import { accessSql } from './access-schema.js'
import { growthSql } from './growth-schema.js'
import { meetingSql } from './meeting-schema.js'
import { roomSql } from './room-schema.js'
import { staffSql } from './staff-schema.js'
import { versionSql } from './version-schema.js'
import { integrationSql } from './git-schema.js'
import { projectSql } from './project-schema.js'
import { boardSql } from './board-schema.js'
// Append only. All pending schema and data migrations share one transaction.
export const migrations = [
  `
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER))
) STRICT;

-- 一个工作空间就是一间项目办公室。可先建空办公室，后登记仓库和资料目录。
-- 注册前由服务端解析真实绝对路径，检查大小写、符号链接及父子目录重叠。
CREATE TABLE workspace_roots (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  label TEXT NOT NULL,
  identity TEXT NOT NULL UNIQUE,
  sample INTEGER NOT NULL DEFAULT 0,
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
  employee_id TEXT NOT NULL,
  details TEXT NOT NULL DEFAULT '',
  feedback TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  title TEXT NOT NULL,
  acceptance_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(acceptance_json)),
  accepted_by TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','active','changes_requested','in_review','accepted','cancelled','answered')),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  current_revision_id TEXT,
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  UNIQUE(workspace_id, id),
  FOREIGN KEY(workspace_id, employee_id) REFERENCES employees(workspace_id, id),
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
  mode TEXT NOT NULL CHECK(mode IN ('sample','read','write','verify','report')),
  read_root_id TEXT,
  instruction TEXT NOT NULL DEFAULT '',
  base TEXT NOT NULL DEFAULT '',
  followup TEXT,
  sample_fix INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL DEFAULT '',
  ended_at INTEGER,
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
  FOREIGN KEY(workspace_id, read_root_id) REFERENCES workspace_roots(workspace_id, id),
  FOREIGN KEY(workspace_id, root_id) REFERENCES workspace_roots(workspace_id, id),
  FOREIGN KEY(task_id, revision_id) REFERENCES revisions(task_id, id),
  CHECK ((kind = 'implementation') = (root_id IS NOT NULL)),
  CHECK (mode<>'read' OR read_root_id IS NOT NULL),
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
  files_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(files_json)),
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

CREATE UNIQUE INDEX single_writer ON runs((1)) WHERE kind='implementation'
 AND status IN ('starting','running','waiting_approval','cancelling','unknown');
CREATE INDEX task_list ON tasks(workspace_id, updated_at DESC);
CREATE INDEX run_queue ON runs(status,created_at);
CREATE INDEX run_list ON runs(workspace_id, task_id);
CREATE INDEX evidence ON artifacts(revision_id, run_id);
CREATE INDEX steps ON revisions(task_id);
CREATE INDEX latest_results ON checks(revision_id);
CREATE INDEX requests ON approvals(status,run_id);
`,
  `
ALTER TABLE checks ADD COLUMN metrics_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metrics_json));
CREATE TABLE reports(
 artifact_id TEXT PRIMARY KEY REFERENCES artifacts(id),
 suite_id TEXT NOT NULL UNIQUE REFERENCES runs(id)
) STRICT;
`,
  `
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  employee_id TEXT,
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  content TEXT NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 500 AND instr(content,char(0))=0),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  FOREIGN KEY (workspace_id, employee_id) REFERENCES employees(workspace_id, id)
) STRICT;
CREATE INDEX notes_by_workspace ON notes(workspace_id, updated_at DESC);
CREATE TRIGGER notes_capacity BEFORE INSERT ON notes
WHEN (SELECT count(*) FROM notes WHERE workspace_id=NEW.workspace_id)>=64
BEGIN SELECT RAISE(ABORT,'workspace note capacity reached'); END;
CREATE TRIGGER note_stays BEFORE UPDATE ON notes
WHEN (NEW.id,NEW.workspace_id,NEW.employee_id) IS NOT (OLD.id,OLD.workspace_id,OLD.employee_id)
  OR NEW.version<>OLD.version+1
BEGIN SELECT RAISE(ABORT,'invalid note scope or version'); END;

-- A run retains only the IDs and versions it was authorized to use.
-- The note itself may be edited or deleted without rewriting this history.
CREATE TABLE run_notes (
  run_id TEXT NOT NULL REFERENCES runs(id),
  note_id TEXT NOT NULL,
  note_version INTEGER NOT NULL,
  PRIMARY KEY(run_id,note_id)
) STRICT;
CREATE TRIGGER scoped_run_note BEFORE INSERT ON run_notes
WHEN NOT EXISTS (
  SELECT 1 FROM runs r JOIN notes n ON n.workspace_id=r.workspace_id
  WHERE r.id=NEW.run_id AND n.id=NEW.note_id AND n.version=NEW.note_version
    AND (n.employee_id IS NULL OR n.employee_id=r.employee_id)
)
BEGIN SELECT RAISE(ABORT,'note scope or version mismatch'); END;
CREATE TRIGGER run_note_stays BEFORE UPDATE ON run_notes
BEGIN SELECT RAISE(ABORT,'run note references are immutable'); END;
`,
  boardSql +
    integrationSql +
    projectSql +
    `
  CREATE TABLE run_project (
    run_id TEXT PRIMARY KEY REFERENCES runs(id),
    root_id TEXT NOT NULL REFERENCES workspace_roots(id),
    config_json TEXT NOT NULL CHECK(json_valid(config_json))
  ) STRICT;

CREATE TABLE detached_roots(
  workspace_id TEXT NOT NULL,
  root_id TEXT PRIMARY KEY,
  FOREIGN KEY(workspace_id,root_id) REFERENCES workspace_roots(workspace_id,id) ON DELETE CASCADE
) STRICT;
CREATE TRIGGER reject_detached BEFORE INSERT ON runs
WHEN EXISTS(SELECT 1 FROM detached_roots WHERE root_id IN (NEW.root_id,NEW.read_root_id))
BEGIN SELECT RAISE(ABORT, 'root detached'); END;
`,
  staffSql + executionSql + timeSql,
  collabSql + isolationSql,
  roomSql + meetingSql,
  growthSql,
  accessSql,
  `DROP INDEX single_writer;
   CREATE UNIQUE INDEX one_writer_per_root ON runs(root_id) WHERE kind='implementation'
    AND status IN ('starting','running','waiting_approval','cancelling','unknown');`,
  versionSql,
  qualitySql + lifecycleSql,
  goalSql + emergencySql,
  learningSql,
  generalUpgradeSql + generalSql + generalAcceptanceSql,
  `
CREATE UNIQUE INDEX accounts_workspace_id_id ON accounts(workspace_id,id);
CREATE TABLE filter_views (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  account_id TEXT CHECK(account_id IS NULL OR length(account_id) > 0),
  name TEXT NOT NULL CHECK(name = trim(name) AND length(name) BETWEEN 1 AND 40 AND instr(name,char(0))=0),
  filters_json TEXT NOT NULL CHECK(
    json_valid(filters_json)
    AND coalesce(json_type(filters_json,'$.q'),'')='text'
    AND coalesce(json_type(filters_json,'$.employeeId'),'')='text'
    AND coalesce(json_type(filters_json,'$.status'),'')='text'
    AND coalesce(json_type(filters_json,'$.from'),'')='text'
    AND coalesce(json_type(filters_json,'$.to'),'')='text'
    AND length(json_extract(filters_json,'$.q')) <= 200
  ),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0),
  created_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  updated_at INTEGER NOT NULL DEFAULT (CAST(unixepoch('subsec') * 1000 AS INTEGER)),
  FOREIGN KEY (workspace_id, account_id) REFERENCES accounts(workspace_id, id)
) STRICT;
CREATE UNIQUE INDEX filter_views_scope_name
  ON filter_views(workspace_id,ifnull(account_id,''),name COLLATE NOCASE);
CREATE INDEX filter_views_scope_updated
  ON filter_views(workspace_id,account_id,updated_at DESC);
CREATE TRIGGER filter_views_capacity BEFORE INSERT ON filter_views
WHEN (
  SELECT count(*) FROM filter_views
  WHERE workspace_id=NEW.workspace_id AND account_id IS NEW.account_id
) >= 20
BEGIN
  SELECT RAISE(ABORT,'filter view capacity reached');
END;
CREATE TRIGGER filter_views_binding BEFORE UPDATE ON filter_views
WHEN NEW.id<>OLD.id
  OR NEW.workspace_id<>OLD.workspace_id
  OR NEW.account_id IS NOT OLD.account_id
  OR NEW.version<>OLD.version+1
BEGIN
  SELECT RAISE(ABORT,'invalid filter view scope or version');
END;
`,
  `
CREATE TABLE showcase_pins (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  task_id TEXT,
  run_id TEXT,
  kind TEXT CHECK(kind IN ('preview','code','checks','report','answer')),
  version INTEGER NOT NULL CHECK(version>0),
  CHECK((kind IS NULL)=(run_id IS NULL) AND (run_id IS NULL)=(task_id IS NULL)),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY(task_id,run_id) REFERENCES runs(task_id,id)
) STRICT;
CREATE TRIGGER showcase_version BEFORE UPDATE ON showcase_pins
WHEN NEW.workspace_id<>OLD.workspace_id OR NEW.version<>OLD.version+1
BEGIN SELECT RAISE(ABORT,'invalid showcase scope or version'); END;
`,
  spaceSql,
]
