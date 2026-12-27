// Display the operation journal even after a process was interrupted. A confirmation
// with no recorded outcome may have updated a ref, so it must never run twice.
export const integrationSql = `
CREATE TABLE git_operations (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  root_id TEXT NOT NULL,
  revision_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('branch','commit','merge','delete','pull')),
  branch TEXT NOT NULL,
  target TEXT,
  object_id TEXT,
  url TEXT,
  state TEXT NOT NULL CHECK (state IN ('unconfirmed','completed','failed')),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX git_journal ON git_operations(workspace_id,root_id,created_at DESC);
`
