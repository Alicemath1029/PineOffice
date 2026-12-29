// Append-only provenance. A failed review or a crash before the checkpoint
// is distinguishable from a completed integration and from its later candidate.
export const qualitySql =
  `
CREATE TABLE integration_requests (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  inputs_json TEXT NOT NULL CHECK(json_valid(inputs_json)),
  approval_json TEXT CHECK(json_valid(approval_json)),
  requested_at INTEGER NOT NULL
) STRICT;
CREATE TABLE integration_reviews (
  run_id TEXT PRIMARY KEY REFERENCES integration_requests(run_id),
  preview_json TEXT NOT NULL CHECK(json_valid(preview_json)),
  reviewed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE integration_versions (
  run_id TEXT PRIMARY KEY REFERENCES integration_reviews(run_id),
  project TEXT NOT NULL REFERENCES version_projects(project),
  branch TEXT NOT NULL UNIQUE REFERENCES workspace_leases(branch),
  commit_id TEXT NOT NULL CHECK(length(commit_id)=66),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER integration_owner BEFORE INSERT ON integration_versions
WHEN NOT EXISTS (SELECT 1 FROM workspace_leases l WHERE l.run_id=NEW.run_id
  AND l.project=NEW.project AND l.branch=NEW.branch AND l.state='mounted')
BEGIN SELECT RAISE(ABORT,'invalid integration workspace'); END;
CREATE TABLE quality_policies (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  policy_json TEXT NOT NULL CHECK(json_valid(policy_json))
) STRICT;
CREATE TABLE quality_suites (
  suite_id TEXT PRIMARY KEY REFERENCES runs(id),
  digest TEXT NOT NULL CHECK(length(digest)=64)
) STRICT;
CREATE TABLE quality_receipts (
  suite_id TEXT PRIMARY KEY REFERENCES reports(suite_id),
  revision_id TEXT NOT NULL REFERENCES revision_checkpoints(revision_id),
  digest TEXT NOT NULL CHECK(length(digest)=64),
  created_at INTEGER NOT NULL
) STRICT;
CREATE TABLE legacy_implementations (
  run_id TEXT PRIMARY KEY REFERENCES runs(id), schema_version INTEGER NOT NULL CHECK(schema_version=11)
) STRICT;
INSERT INTO legacy_implementations SELECT id,11 FROM runs WHERE kind='implementation'
 AND EXISTS (SELECT 1 FROM workspace_storage WHERE kind='layerfs');
CREATE TRIGGER close_legacy BEFORE INSERT ON legacy_implementations
BEGIN SELECT RAISE(ABORT,'legacy migration complete'); END;
CREATE TRIGGER keep_checkpoint BEFORE DELETE ON revision_checkpoints
BEGIN SELECT RAISE(ABORT,'immutable checkpoint'); END;
CREATE TRIGGER keep_run_inputs BEFORE DELETE ON run_inputs
BEGIN SELECT RAISE(ABORT,'immutable revision input'); END;
` +
  [
    'integration_requests',
    'integration_reviews',
    'integration_versions',
    'quality_policies',
    'quality_suites',
    'quality_receipts',
    'legacy_implementations',
  ]
    .map(
      (table) => `
CREATE TRIGGER immutable_${table} BEFORE UPDATE ON ${table}
BEGIN SELECT RAISE(ABORT,'immutable provenance'); END;
CREATE TRIGGER keep_${table} BEFORE DELETE ON ${table}
BEGIN SELECT RAISE(ABORT,'immutable provenance'); END;
`,
    )
    .join('')
