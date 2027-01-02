// Additive only: legacy workspaces retain their original employee identifiers,
// seats, decor and draft history. No concurrent-run limits are changed.
export const spaceSql = `
CREATE TABLE project_spaces (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0),
  initial_request TEXT CHECK(length(initial_request) BETWEEN 1 AND 6000),
  planning_owner TEXT,
  welcome_until INTEGER NOT NULL DEFAULT 0,
  draft_id TEXT,
  FOREIGN KEY(workspace_id,planning_owner) REFERENCES employees(workspace_id,id),
  FOREIGN KEY(workspace_id,draft_id) REFERENCES tasks(workspace_id,id)
) STRICT;
CREATE TABLE project_desks (
  workspace_id TEXT NOT NULL REFERENCES project_spaces(workspace_id),
  employee_id TEXT PRIMARY KEY,
  preferred INTEGER NOT NULL CHECK(preferred BETWEEN 0 AND 15),
  position INTEGER CHECK(position BETWEEN 0 AND 15),
  present_until INTEGER NOT NULL CHECK(present_until >= 0),
  held_until INTEGER NOT NULL CHECK(held_until >= 0),
  UNIQUE(workspace_id,position),
  FOREIGN KEY(workspace_id,employee_id) REFERENCES employees(workspace_id,id)
) STRICT;
`
