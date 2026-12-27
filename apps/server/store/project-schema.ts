export const projectSql = `
CREATE TABLE project_config (
  workspace_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK (version>0),
  settings TEXT NOT NULL CHECK(json_valid(settings)),
  PRIMARY KEY(workspace_id,root_id),
  FOREIGN KEY(workspace_id,root_id) REFERENCES workspace_roots(workspace_id,id)
) STRICT;
CREATE TABLE project_preview (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  root_id TEXT NOT NULL,
  base TEXT NOT NULL,
  config TEXT NOT NULL CHECK(json_valid(config)),
  status TEXT NOT NULL CHECK(status IN ('running','completed','failed')),
  created_at INTEGER NOT NULL,
  results TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(results)),
  message TEXT NOT NULL DEFAULT '',
  FOREIGN KEY(workspace_id,root_id) REFERENCES workspace_roots(workspace_id,id)
) STRICT;
CREATE INDEX preview_by_root ON project_preview(workspace_id,root_id,created_at);
`
