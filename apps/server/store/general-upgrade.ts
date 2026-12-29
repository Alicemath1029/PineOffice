// During DROP TABLE SQLite looks for inbound references for every parent.
// Unindexed history (especially events) otherwise makes this rebuild quadratic.
// Keep these lookup indexes only for the duration of the v15 migration.
const references = [
  'events(task_id,run_id)',
  'task_board(parent_id)',
  'experiences(task_id)',
  'schedules(last_task)',
  'collab_plans(task_id)',
  'collab_plans(winner_id)',
  'collab_reviews(task_id)',
  'collab_reviews(draft_id)',
  'meetings(task_id)',
  'meetings(draft_id)',
  'approvals(run_id)',
  'goal_nodes(run_id)',
  'learning_uses(task_id)',
]

// SQLite cannot amend a CHECK in place. Rebuild only the two affected tables,
// keeping their v14 rowids, columns, indexes and triggers. The surrounding
// migration transaction defers FK checks across each drop and re-insert.
// No inbound FK to either table has a cascading delete action in v14.
export const generalUpgradeSql = `
PRAGMA defer_foreign_keys=ON;
${references.map((reference, i) => `CREATE INDEX v15_ref_${i} ON ${reference};`).join('\n')}

CREATE TEMP TABLE v14_tasks AS SELECT rowid AS original_rowid,* FROM tasks;
DROP TABLE tasks;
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
  CHECK (status <> 'accepted' OR (accepted_by IS NOT NULL AND
    (current_revision_id IS NOT NULL OR trim(accepted_by)<>''))),
  FOREIGN KEY(id, current_revision_id) REFERENCES revisions(task_id, id)
) STRICT;
INSERT INTO tasks(
  rowid,id,workspace_id,employee_id,details,feedback,updated_at,
  title,acceptance_json,accepted_by,status,version,current_revision_id,created_at)
SELECT * FROM temp.v14_tasks;
DROP TABLE temp.v14_tasks;

CREATE TRIGGER task_stays BEFORE UPDATE OF workspace_id ON tasks
WHEN NEW.workspace_id <> OLD.workspace_id
BEGIN SELECT RAISE(ABORT, 'task cannot change workspace'); END;
CREATE INDEX task_list ON tasks(workspace_id, updated_at DESC);
CREATE TRIGGER board_closed_task BEFORE UPDATE ON tasks
WHEN EXISTS (SELECT 1 FROM task_board WHERE task_id=OLD.id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'draft already deleted'); END;
CREATE TRIGGER staff_closed_tasks BEFORE INSERT ON tasks
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;
CREATE TRIGGER staff_closed_assignment BEFORE UPDATE OF employee_id ON tasks
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;

CREATE TEMP TABLE v14_runs AS SELECT rowid AS original_rowid,* FROM runs;
DROP TABLE runs;
CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  root_id TEXT, -- 仅表示授权写入的单个根。评审与验证没有写根。
  kind TEXT NOT NULL CHECK (kind IN ('implementation','verification','review')),
  mode TEXT NOT NULL CHECK(mode IN ('sample','read','write','verify','report','general')),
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
  exclusive_write INTEGER NOT NULL DEFAULT 1 CHECK(exclusive_write IN (0,1)),
  FOREIGN KEY(workspace_id, task_id) REFERENCES tasks(workspace_id, id),
  FOREIGN KEY(workspace_id, employee_id) REFERENCES employees(workspace_id, id),
  FOREIGN KEY(workspace_id, read_root_id) REFERENCES workspace_roots(workspace_id, id),
  FOREIGN KEY(workspace_id, root_id) REFERENCES workspace_roots(workspace_id, id),
  FOREIGN KEY(task_id, revision_id) REFERENCES revisions(task_id, id),
  CHECK ((kind = 'implementation') = (root_id IS NOT NULL)),
  CHECK (mode<>'general' OR (kind='review' AND read_root_id IS NULL AND revision_id IS NULL AND followup IS NULL)),
  CHECK (mode<>'read' OR read_root_id IS NOT NULL),
  CHECK (kind <> 'verification' OR revision_id IS NOT NULL),
  CHECK (provider_turn_id IS NULL OR provider_thread_id IS NOT NULL),
  UNIQUE(task_id, employee_id, attempt),
  UNIQUE(provider_thread_id, provider_turn_id),
  UNIQUE(task_id, id),
  UNIQUE(revision_id, id)
) STRICT;
INSERT INTO runs(
  rowid,id,workspace_id,task_id,employee_id,root_id,kind,
  mode,read_root_id,instruction,base,followup,sample_fix,result,
  ended_at,attempt,status,revision_id,provider_thread_id,provider_turn_id,created_at,
  exclusive_write)
SELECT * FROM temp.v14_runs;
DROP TABLE temp.v14_runs;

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
CREATE TRIGGER run_dispatch_state BEFORE UPDATE OF status ON runs
WHEN NEW.status <> OLD.status
BEGIN
  SELECT RAISE(ABORT, 'retry needs a new run') WHERE OLD.status IN ('completed','failed','interrupted');
  SELECT RAISE(ABORT, 'workspace inactive') WHERE OLD.status='queued' AND NEW.status <> 'interrupted'
    AND (SELECT status FROM workspaces WHERE id=NEW.workspace_id) <> 'active';
END;
CREATE UNIQUE INDEX one_active_run_per_employee ON runs(employee_id)
  WHERE status IN ('starting','running','waiting_approval','cancelling','unknown');
CREATE UNIQUE INDEX one_suite_per_revision_attempt ON runs(revision_id, attempt)
  WHERE kind = 'verification';
CREATE INDEX run_queue ON runs(status,created_at);
CREATE INDEX run_list ON runs(workspace_id, task_id);
CREATE TRIGGER board_closed_run BEFORE INSERT ON runs
WHEN EXISTS (SELECT 1 FROM task_board WHERE task_id=NEW.task_id AND deleted_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'draft already deleted'); END;
CREATE TRIGGER reject_detached BEFORE INSERT ON runs
WHEN EXISTS(SELECT 1 FROM detached_roots WHERE root_id IN (NEW.root_id,NEW.read_root_id))
BEGIN SELECT RAISE(ABORT, 'root detached'); END;
CREATE TRIGGER staff_closed_runs BEFORE INSERT ON runs
WHEN EXISTS (SELECT 1 FROM staff_profiles WHERE employee_id=NEW.employee_id AND retired_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'employee retired'); END;
CREATE UNIQUE INDEX one_exclusive_writer_per_root ON runs(root_id)
  WHERE kind='implementation' AND exclusive_write=1
    AND status IN ('starting','running','waiting_approval','cancelling','unknown');
CREATE TRIGGER stop_run_start BEFORE UPDATE OF status ON runs
WHEN NEW.status IN ('starting','running','waiting_approval') AND (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;
CREATE TRIGGER stop_new_runs BEFORE INSERT ON runs
WHEN (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;

${references.map((_, i) => `DROP INDEX v15_ref_${i};`).join('\n')}

CREATE TRIGGER general_mode_stays BEFORE UPDATE OF mode ON runs
WHEN NEW.mode<>OLD.mode AND 'general' IN (NEW.mode,OLD.mode)
BEGIN SELECT RAISE(ABORT,'run workflow is immutable'); END;
`

// A new task cannot already have an approved text delivery. An existing
// task must first record the owner's decision for the latest round in the
// same transaction. R&D still needs the original composite revision FK.
export const generalAcceptanceSql = `
CREATE TRIGGER general_only_text BEFORE INSERT ON general_rounds
WHEN EXISTS(SELECT 1 FROM runs WHERE workspace_id=NEW.workspace_id AND task_id=NEW.task_id AND mode<>'general')
  OR EXISTS(SELECT 1 FROM revisions WHERE task_id=NEW.task_id)
  OR EXISTS(SELECT 1 FROM tasks WHERE id=NEW.task_id AND status='accepted')
BEGIN SELECT RAISE(ABORT,'cannot change task workflow'); END;
CREATE TRIGGER source_only_revision BEFORE INSERT ON revisions
WHEN EXISTS(SELECT 1 FROM general_rounds WHERE task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'cannot attach source to text task'); END;
CREATE TRIGGER accepted_task_insert BEFORE INSERT ON tasks
WHEN NEW.status='accepted' AND NEW.current_revision_id IS NULL
BEGIN SELECT RAISE(ABORT,'missing accepted delivery'); END;
CREATE TRIGGER accepted_task_update BEFORE UPDATE ON tasks
WHEN NEW.status='accepted' AND NEW.current_revision_id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM general_deliveries d
    WHERE d.task_id=NEW.id AND d.workspace_id=NEW.workspace_id AND d.decision='accepted'
      AND d.round=(SELECT max(round) FROM general_rounds WHERE task_id=NEW.id)
  )
BEGIN SELECT RAISE(ABORT,'missing accepted delivery'); END;
`
