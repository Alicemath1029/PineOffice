export const roomSql = `CREATE TABLE decor(workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id),room TEXT NOT NULL CHECK(json_valid(room))) STRICT;`
