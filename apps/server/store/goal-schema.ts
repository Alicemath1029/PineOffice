// A single instance owns the database. Every dispatch, dependency receipt
// and change of generation commits in the same transaction as its audit event.
export const goalSql =
  `
CREATE TABLE goals(
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  generation INTEGER NOT NULL CHECK(generation>0),version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('draft','running','review','blocked','cancelled','completed')),
  reason TEXT NOT NULL DEFAULT '',created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
  FOREIGN KEY(id,generation) REFERENCES goal_plans(goal_id,generation) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE INDEX goals_by_space ON goals(workspace_id,status);
CREATE TABLE goal_plans(
  goal_id TEXT NOT NULL REFERENCES goals(id),generation INTEGER NOT NULL,
  plan_json TEXT NOT NULL CHECK(json_valid(plan_json)),
  scope_json TEXT NOT NULL CHECK(json_valid(scope_json)),
  digest TEXT NOT NULL CHECK(length(digest)=64),approved_at INTEGER,expires_at INTEGER,
  command_id TEXT UNIQUE REFERENCES commands(command_id) DEFERRABLE INITIALLY DEFERRED,
  CHECK((approved_at IS NULL)=(expires_at IS NULL) AND (approved_at IS NULL)=(command_id IS NULL)),
  PRIMARY KEY(goal_id,generation)
) STRICT;
CREATE TRIGGER bind_plan BEFORE UPDATE ON goal_plans WHEN OLD.approved_at IS NOT NULL
 OR NEW.approved_at IS NULL OR (OLD.goal_id,OLD.generation,OLD.plan_json,OLD.scope_json,OLD.digest)
 IS NOT (NEW.goal_id,NEW.generation,NEW.plan_json,NEW.scope_json,NEW.digest)
BEGIN SELECT RAISE(ABORT,'immutable plan'); END;
CREATE TABLE goal_nodes(
  goal_id TEXT NOT NULL,generation INTEGER NOT NULL,node_key TEXT NOT NULL,
  task_id TEXT UNIQUE REFERENCES tasks(id),run_id TEXT REFERENCES runs(id),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts>=0),
  status TEXT NOT NULL CHECK(status IN ('waiting','ready','running','passed','blocked','cancelled')),
  reason TEXT NOT NULL DEFAULT '',revision_id TEXT REFERENCES revisions(id),output_digest TEXT,
  CHECK(status<>'passed' OR (run_id IS NOT NULL AND output_digest IS NOT NULL)),
  PRIMARY KEY(goal_id,generation,node_key),
  FOREIGN KEY(goal_id,generation) REFERENCES goal_plans(goal_id,generation)
) STRICT;
CREATE TRIGGER fixed_goal_output BEFORE UPDATE ON goal_nodes WHEN OLD.status IN ('passed','cancelled','blocked')
 OR (OLD.task_id IS NOT NULL AND OLD.task_id IS NOT NEW.task_id)
BEGIN SELECT RAISE(ABORT,'immutable goal step'); END;
CREATE TABLE goal_attempts(
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  goal_id TEXT NOT NULL,generation INTEGER NOT NULL,node_key TEXT NOT NULL,ordinal INTEGER NOT NULL,
  inputs_json TEXT NOT NULL CHECK(json_valid(inputs_json)),created_at INTEGER NOT NULL,
  UNIQUE(goal_id,generation,node_key,ordinal),
  FOREIGN KEY(goal_id,generation,node_key) REFERENCES goal_nodes(goal_id,generation,node_key)
) STRICT;
CREATE TRIGGER goal_attempt_owner BEFORE INSERT ON goal_attempts
WHEN NOT EXISTS (SELECT 1 FROM goals g JOIN goal_nodes n ON n.goal_id=g.id AND n.generation=g.generation
 JOIN runs r ON r.task_id=n.task_id AND r.workspace_id=g.workspace_id
 WHERE g.id=NEW.goal_id AND g.generation=NEW.generation AND g.status='running'
 AND n.node_key=NEW.node_key AND n.run_id=r.id AND r.id=NEW.run_id AND n.attempts=NEW.ordinal)
BEGIN SELECT RAISE(ABORT,'invalid goal attempt'); END;
CREATE TABLE goal_jobs(
  run_id TEXT PRIMARY KEY REFERENCES runs(id),attempt_id TEXT NOT NULL REFERENCES goal_attempts(run_id)
) STRICT;
CREATE INDEX goal_attempt_jobs ON goal_jobs(attempt_id);
CREATE TRIGGER goal_job_owner BEFORE INSERT ON goal_jobs WHEN NOT EXISTS(
 SELECT 1 FROM runs r JOIN runs source ON source.task_id=r.task_id AND source.workspace_id=r.workspace_id
 WHERE source.id=NEW.attempt_id AND r.id=NEW.run_id)
BEGIN SELECT RAISE(ABORT,'invalid goal job'); END;
CREATE TABLE goal_events(
  seq INTEGER PRIMARY KEY,goal_id TEXT NOT NULL,generation INTEGER NOT NULL,
  at INTEGER NOT NULL,message TEXT NOT NULL,
  FOREIGN KEY(goal_id,generation) REFERENCES goal_plans(goal_id,generation)
) STRICT;
CREATE INDEX goal_audit ON goal_events(goal_id,seq);
` +
  ['goal_jobs', 'goal_attempts', 'goal_events']
    .map(
      (table) => `
CREATE TRIGGER immutable_${table} BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT,'immutable goal history'); END;
CREATE TRIGGER keep_${table} BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT,'immutable goal history'); END;
`,
    )
    .join('')
