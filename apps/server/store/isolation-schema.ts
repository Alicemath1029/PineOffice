export const isolationSql = `
CREATE TABLE project_isolation(
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  policy_json TEXT NOT NULL CHECK(json_valid(policy_json))
) STRICT;
`
