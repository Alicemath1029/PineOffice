export const executionSql = `
CREATE TABLE project_budget (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  settings TEXT NOT NULL CHECK(json_valid(settings))
) STRICT;
CREATE TABLE model_runs (
  run_id TEXT PRIMARY KEY REFERENCES runs(id),
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  profile_version INTEGER NOT NULL,
  provider TEXT NOT NULL CHECK(provider IN ('codex','gemini','claude')),
  model TEXT NOT NULL,
  inherit INTEGER NOT NULL,
  resume INTEGER NOT NULL DEFAULT 0,
  recall INTEGER NOT NULL,
  began_at INTEGER,
  input INTEGER NOT NULL DEFAULT 0,
  cached INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  estimate INTEGER NOT NULL DEFAULT 0,
  reported INTEGER NOT NULL DEFAULT 0,
  pricing TEXT CHECK(pricing IS NULL OR json_valid(pricing))
) STRICT;
CREATE INDEX workspace_meter ON model_runs(workspace_id,began_at);
CREATE TABLE experiences (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  source_run_id TEXT NOT NULL UNIQUE REFERENCES runs(id),
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY(workspace_id,employee_id) REFERENCES employees(workspace_id,id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id)
) STRICT;
CREATE INDEX experience_lookup ON experiences(workspace_id,employee_id,created_at DESC);
`
