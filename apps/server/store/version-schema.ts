export const versionSql = `
CREATE TABLE version_projects (
  origin TEXT PRIMARY KEY, project TEXT UNIQUE NOT NULL,
  identity TEXT UNIQUE NOT NULL, initial_id TEXT NOT NULL
) STRICT;
CREATE TABLE workspace_leases (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  project TEXT NOT NULL REFERENCES version_projects(project),
  branch TEXT UNIQUE NOT NULL, start_id TEXT NOT NULL, commit_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('preparing','mounted','saved','closed','retained'))
) STRICT;
CREATE TABLE revision_checkpoints (
  revision_id TEXT PRIMARY KEY REFERENCES revisions(id),
  project TEXT NOT NULL REFERENCES version_projects(project),
  branch TEXT NOT NULL REFERENCES workspace_leases(branch),
  commit_id TEXT NOT NULL CHECK(length(commit_id)=66)
) STRICT;
CREATE TRIGGER immutable_checkpoint BEFORE UPDATE ON revision_checkpoints
BEGIN SELECT RAISE(ABORT,'checkpoint is immutable'); END;
CREATE TABLE version_releases (
  revision_id TEXT PRIMARY KEY REFERENCES revision_checkpoints(revision_id),
  expected TEXT NOT NULL, published TEXT, requested_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','published','conflict','unknown'))
) STRICT;
CREATE TABLE workspace_storage (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  kind TEXT NOT NULL
) STRICT;
INSERT INTO workspace_storage SELECT 1,'git' WHERE EXISTS(SELECT 1 FROM workspace_roots);
CREATE TABLE run_inputs (
  run_id TEXT NOT NULL REFERENCES runs(id),
  revision_id TEXT NOT NULL REFERENCES revision_checkpoints(revision_id),
  purpose TEXT NOT NULL CHECK(purpose IN ('source','rework','integration')),
  PRIMARY KEY(run_id,revision_id)
) STRICT;
CREATE TRIGGER authorize_run_input BEFORE INSERT ON run_inputs
WHEN NOT EXISTS (
  SELECT 1 FROM runs target JOIN revisions v ON v.id=NEW.revision_id
  JOIN runs source ON source.id=v.source_run_id
  WHERE target.id=NEW.run_id AND target.workspace_id=source.workspace_id
    AND COALESCE(target.root_id,target.read_root_id)=source.root_id
    AND source.status='completed' AND source.kind='implementation'
)
BEGIN SELECT RAISE(ABORT,'invalid revision input'); END;
CREATE TRIGGER immutable_run_input BEFORE UPDATE ON run_inputs
BEGIN SELECT RAISE(ABORT,'immutable revision input'); END;
ALTER TABLE runs ADD COLUMN exclusive_write INTEGER NOT NULL DEFAULT 1 CHECK(exclusive_write IN (0,1));
DROP INDEX one_writer_per_root;
CREATE UNIQUE INDEX one_exclusive_writer_per_root ON runs(root_id)
  WHERE kind='implementation' AND exclusive_write=1
    AND status IN ('starting','running','waiting_approval','cancelling','unknown');
`
