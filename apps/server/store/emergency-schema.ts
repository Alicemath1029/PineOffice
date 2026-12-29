import type { DatabaseSync } from 'node:sqlite'

// The single row is a projection. Every transition, including offline restore,
// has to append a new audit record with the next generation.
export const emergencySql =
  `
CREATE TABLE emergency_state (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  version INTEGER NOT NULL,
  stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
  reason TEXT NOT NULL,
  changed_at INTEGER NOT NULL
) STRICT;
INSERT INTO emergency_state VALUES(1,0,0,'',0);
CREATE TABLE emergency_actions (
  version INTEGER PRIMARY KEY CHECK(version>0),
  command_id TEXT UNIQUE REFERENCES commands(command_id) DEFERRABLE INITIALLY DEFERRED,
  workspace_id TEXT REFERENCES workspaces(id),
  stopped INTEGER NOT NULL CHECK(stopped IN (0,1)),
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 300),
  changed_at INTEGER NOT NULL,
  git_unconfirmed INTEGER NOT NULL DEFAULT 0 CHECK(git_unconfirmed>=0),
  actor TEXT NOT NULL CHECK(
    (actor='local-owner' AND command_id IS NOT NULL AND workspace_id IS NOT NULL)
    OR (actor='offline-restore' AND command_id IS NULL AND workspace_id IS NULL AND stopped=1))
) STRICT;
CREATE TRIGGER keep_emergency_actions BEFORE DELETE ON emergency_actions
BEGIN SELECT RAISE(ABORT,'immutable emergency action'); END;
CREATE TRIGGER immutable_emergency_actions BEFORE UPDATE ON emergency_actions
BEGIN SELECT RAISE(ABORT,'immutable emergency action'); END;
CREATE TRIGGER keep_emergency_state BEFORE DELETE ON emergency_state
BEGIN SELECT RAISE(ABORT,'missing emergency state'); END;
CREATE TRIGGER guard_emergency_state BEFORE UPDATE ON emergency_state
WHEN NEW.version<>OLD.version+1 OR NOT EXISTS(
 SELECT 1 FROM emergency_actions WHERE version=NEW.version AND stopped=NEW.stopped
 AND reason=NEW.reason AND changed_at=NEW.changed_at)
BEGIN SELECT RAISE(ABORT,'unauthorized emergency transition'); END;
CREATE TRIGGER advance_emergency_state AFTER INSERT ON emergency_actions
BEGIN
  UPDATE emergency_state SET version=NEW.version,stopped=NEW.stopped,
    reason=NEW.reason,changed_at=NEW.changed_at WHERE singleton=1;
END;
CREATE TRIGGER stop_run_start BEFORE UPDATE OF status ON runs
WHEN NEW.status IN ('starting','running','waiting_approval') AND (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;
CREATE TRIGGER stop_approval BEFORE UPDATE ON approvals
WHEN NEW.status='approved' AND (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;
CREATE TRIGGER stop_model_start BEFORE UPDATE OF began_at ON model_runs
WHEN OLD.began_at IS NULL AND NEW.began_at IS NOT NULL AND (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;
` +
  [
    'runs',
    'approvals',
    'schedules',
    'project_preview',
    'git_operations',
    'version_releases',
    'branch_cleanups',
  ]
    .map(
      (table) => `
CREATE TRIGGER stop_new_${table} BEFORE INSERT ON ${table}
WHEN (SELECT stopped FROM emergency_state)=1
BEGIN SELECT RAISE(ABORT,'emergency stop'); END;
`,
    )
    .join('')

// The caller has validated a quiescent offline image. Keep the restore
// barrier in the same transaction as revoking schedules and old accounts.
export function lockRestored(db: DatabaseSync) {
  if (!db.isTransaction) throw new Error('还原必须在事务中设置紧急停止。')
  const changed = db
    .prepare(
      `INSERT INTO emergency_actions(version,stopped,reason,changed_at,actor)
    SELECT version+1,1,'已离线还原，请核对版本、计划和权限后再解除。',?,'offline-restore'
    FROM emergency_state WHERE singleton=1`,
    )
    .run(Date.now())
  if (changed.changes !== 1) throw new Error('无法设置还原后的紧急停止。')
}
