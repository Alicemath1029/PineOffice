// Decisions close an uncertain intent without claiming that a publish failed
// or succeeded. Keep the original request and the owner's observations.
export const lifecycleSql = `
CREATE TABLE release_decisions (
  revision_id TEXT PRIMARY KEY REFERENCES version_releases(revision_id),
  command_id TEXT NOT NULL UNIQUE REFERENCES commands(command_id) DEFERRABLE INITIALLY DEFERRED,
  actor TEXT NOT NULL CHECK(actor='local-owner'),
  task_version INTEGER NOT NULL, observed_main TEXT NOT NULL, observed_tree TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500), decided_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER immutable_release_decision BEFORE UPDATE ON release_decisions
BEGIN SELECT RAISE(ABORT,'immutable release decision'); END;
CREATE TRIGGER keep_release_decision BEFORE DELETE ON release_decisions
BEGIN SELECT RAISE(ABORT,'immutable release decision'); END;
CREATE TRIGGER closed_release BEFORE UPDATE ON version_releases
WHEN EXISTS (SELECT 1 FROM release_decisions WHERE revision_id=OLD.revision_id)
BEGIN SELECT RAISE(ABORT,'closed release'); END;
CREATE TABLE branch_cleanups (
  run_id TEXT PRIMARY KEY REFERENCES workspace_leases(run_id),
  command_id TEXT NOT NULL UNIQUE REFERENCES commands(command_id) DEFERRABLE INITIALLY DEFERRED,
  actor TEXT NOT NULL CHECK(actor='local-owner'),
  branch_id TEXT NOT NULL, expected TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500), requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('unknown','removed','retained')), checked_at INTEGER,
  CHECK((state='unknown')=(checked_at IS NULL))
) STRICT;
CREATE TRIGGER keep_branch_cleanup BEFORE DELETE ON branch_cleanups
BEGIN SELECT RAISE(ABORT,'immutable cleanup intent'); END;
CREATE TRIGGER keep_cleanup_lease BEFORE UPDATE ON workspace_leases
WHEN EXISTS (SELECT 1 FROM branch_cleanups WHERE run_id=OLD.run_id)
BEGIN SELECT RAISE(ABORT,'closed workspace'); END;
CREATE TRIGGER prevent_retired_checkpoint BEFORE INSERT ON revision_checkpoints
WHEN EXISTS (SELECT 1 FROM workspace_leases l JOIN branch_cleanups c ON c.run_id=l.run_id WHERE l.branch=NEW.branch)
BEGIN SELECT RAISE(ABORT,'retired branch'); END;
CREATE TRIGGER prevent_retired_integration BEFORE INSERT ON integration_versions
WHEN EXISTS (SELECT 1 FROM workspace_leases l JOIN branch_cleanups c ON c.run_id=l.run_id WHERE l.branch=NEW.branch)
BEGIN SELECT RAISE(ABORT,'retired branch'); END;
`
