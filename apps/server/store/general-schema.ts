// A general assignment has immutable rounds of text work. It never acquires
// a project root, a source revision or the ability to publish one.
export const generalSql = `
CREATE TABLE general_rounds (
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  round INTEGER NOT NULL CHECK(round>=1),
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
  scope_json TEXT NOT NULL CHECK(json_valid(scope_json)),
  digest TEXT NOT NULL,
  feedback TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(task_id,round),
  UNIQUE(workspace_id,task_id,round),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id)
) STRICT;
CREATE TABLE general_steps (
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  slot INTEGER NOT NULL CHECK(slot BETWEEN 0 AND 2),
  run_id TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL,
  capability TEXT NOT NULL,
  depends_json TEXT NOT NULL CHECK(json_valid(depends_json)),
  inputs_json TEXT CHECK(inputs_json IS NULL OR json_valid(inputs_json)),
  output_digest TEXT,
  PRIMARY KEY(task_id,round,slot),
  FOREIGN KEY(workspace_id,task_id,round) REFERENCES general_rounds(workspace_id,task_id,round),
  FOREIGN KEY(task_id,run_id) REFERENCES runs(task_id,id)
) STRICT;
CREATE INDEX general_history ON general_steps(workspace_id,capability,run_id);
CREATE TABLE general_deliveries (
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  round INTEGER NOT NULL,
  digest TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','accepted','returned')),
  reason TEXT NOT NULL DEFAULT '',
  confirmed_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(confirmed_json)),
  decided_at INTEGER,
  PRIMARY KEY(task_id,round),
  FOREIGN KEY(workspace_id,task_id,round) REFERENCES general_rounds(workspace_id,task_id,round)
) STRICT;
CREATE TRIGGER general_binding BEFORE INSERT ON runs
WHEN (NEW.mode='general') <> EXISTS(SELECT 1 FROM general_rounds WHERE task_id=NEW.task_id)
BEGIN SELECT RAISE(ABORT,'incompatible workflow'); END;
CREATE TRIGGER general_plan_keep BEFORE DELETE ON general_rounds
BEGIN SELECT RAISE(ABORT,'retained general plan'); END;
CREATE TRIGGER general_step_keep BEFORE DELETE ON general_steps
BEGIN SELECT RAISE(ABORT,'retained general step'); END;
CREATE TRIGGER general_step_fixed BEFORE UPDATE ON general_steps
WHEN (OLD.workspace_id,OLD.task_id,OLD.round,OLD.slot,OLD.run_id,OLD.role,OLD.capability,OLD.depends_json) IS NOT
 (NEW.workspace_id,NEW.task_id,NEW.round,NEW.slot,NEW.run_id,NEW.role,NEW.capability,NEW.depends_json)
 OR (OLD.inputs_json IS NOT NULL AND OLD.inputs_json IS NOT NEW.inputs_json)
 OR (OLD.output_digest IS NOT NULL AND OLD.output_digest IS NOT NEW.output_digest)
 OR (NEW.output_digest IS NOT NULL AND NEW.inputs_json IS NULL)
BEGIN SELECT RAISE(ABORT,'immutable general step'); END;
CREATE TRIGGER general_delivery_keep BEFORE DELETE ON general_deliveries
BEGIN SELECT RAISE(ABORT,'retained text delivery'); END;
CREATE TRIGGER general_plan_fixed BEFORE UPDATE ON general_rounds
BEGIN SELECT RAISE(ABORT,'immutable general plan'); END;
CREATE TRIGGER general_delivery_fixed BEFORE UPDATE ON general_deliveries
WHEN OLD.decision<>'pending' OR NEW.decision='pending' OR NEW.decided_at IS NULL OR
 (OLD.workspace_id,OLD.task_id,OLD.round,OLD.digest,OLD.text,OLD.created_at) IS NOT
 (NEW.workspace_id,NEW.task_id,NEW.round,NEW.digest,NEW.text,NEW.created_at)
BEGIN SELECT RAISE(ABORT,'immutable text delivery'); END;
`
