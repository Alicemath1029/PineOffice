export const accessSql = `
CREATE TABLE accounts(
 id TEXT PRIMARY KEY,
 workspace_id TEXT NOT NULL REFERENCES workspaces(id),
 name TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('viewer','editor')),
 digest TEXT NOT NULL UNIQUE,
 expires_at INTEGER NOT NULL,
 disabled_at INTEGER
) STRICT;
CREATE INDEX project_access ON accounts(workspace_id,expires_at);
CREATE TABLE account_actions(
 account_id TEXT NOT NULL REFERENCES accounts(id),
 route TEXT NOT NULL,
 at INTEGER NOT NULL,
 status INTEGER NOT NULL
) STRICT;
CREATE INDEX action_history ON account_actions(account_id,at DESC);
`
